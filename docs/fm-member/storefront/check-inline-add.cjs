// Run with a trusted, read-only theme export. All browser requests are mocked.
const {test,before,after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {chromium} = require('playwright');

const asset = 'assets/fm-commerce.js';
const patch = path.join(__dirname, 'weekly-inline-add.patch');
const root = process.argv[2];
if (!root) throw new Error('Pass the trusted Shopify theme export directory');
const original = fs.readFileSync(path.join(root,asset),'utf8');
const styles = fs.readFileSync(path.join(root,'assets/fm-commerce.css'),'utf8');
const events = fs.readFileSync(path.join(root,'assets/events.js'),'utf8');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(),'fm-weekly-'));
let browser, updated;

before(async () => {
  fs.mkdirSync(path.join(sandbox,'assets'));
  fs.writeFileSync(path.join(sandbox,asset),original);
  const apply = (...args) => execFileSync('git',['apply',...args,patch],{cwd:sandbox});
  apply('--check');
  apply();
  updated = fs.readFileSync(path.join(sandbox,asset),'utf8');
  apply('--reverse');
  assert.equal(fs.readFileSync(path.join(sandbox,asset),'utf8'),original);
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
});
after(async () => {
  await browser?.close();
  fs.rmSync(sandbox,{recursive:true,force:true});
});

const html = `<!doctype html><meta charset="utf-8">
  <script type="importmap">{"imports":{"@theme/events":"/assets/events.js"}}</script>
  <div id="fm-commerce" data-root="/zh-TW/">
    <script type="application/json" data-fm-config>{"text":{"added":"已放進購物袋","unknownAdded":"請先查看購物袋","failed":"失敗"}}</script>
    <form data-fm-quick-form><select name="id"></select></form>
    <div class="fm-toast" hidden role="status"><span data-fm-toast-text></span><a href="/zh-TW/cart">查看購物袋</a></div>
  </div>
  <div style="height:1000px"></div>
  <form class="fmw-buy" action="/zh-TW/cart/add" method="post">
    <input type="hidden" name="form_type" value="product"><input type="hidden" name="utf8" value="✓">
    <input type="hidden" name="id" value="51"><input type="hidden" name="product-id" value="33">
    <button type="submit">加入購物車</button></form>
  <form class="fm-browse-quick" action="/zh-TW/cart/add" method="post">
    <input type="hidden" name="id" value="52"><input type="hidden" name="quantity" value="1">
    <button type="submit">+</button></form><div style="height:1100px"></div>`;

async function scenario(t,options={}) {
  const page = await browser.newPage({viewport:{width:options.width||390,height:700},serviceWorkers:'block'});
  t.after(()=>page.close());
  const url='https://shop.invalid/zh-TW/pages/offers';
  const posts=[],errors=[],unexpected=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.route('**/*',async route=>{
    const req=route.request(), u=req.url();
    if (u===url && req.method()==='GET') return route.fulfill({contentType:'text/html',body:html});
    if (u==='https://shop.invalid/assets/events.js' && req.method()==='GET') {
      return route.fulfill({contentType:'text/javascript',body:events});
    }
    if (u==='https://shop.invalid/zh-TW/cart/add.js' && req.method()==='POST') {
      const body=req.postDataJSON();
      posts.push(body);
      if (options.offline) return route.abort();
      if (options.invalid) return route.fulfill({body:'not JSON'});
      return route.fulfill({status:options.status||200,json:options.reply||body});
    }
    if (u==='https://shop.invalid/zh-TW/cart.js' && req.method()==='GET') {
      if (options.noRefresh) return route.abort();
      return route.fulfill({json:{item_count:posts.length}});
    }
    unexpected.push(u);
    return route.abort();
  });
  await page.goto(url);
  await page.addStyleTag({content:styles});
  await page.addScriptTag({content:options.baseline?original:updated});
  // Record whether the theme claims the submit first. Always cancel the native
  // fallback in this harness, so even the baseline cannot leave the fixture.
  await page.evaluate(()=>{
    document.addEventListener('submit',e=>{window.claims.push(e.defaultPrevented);e.preventDefault()});
    document.addEventListener('fm:cart-updated',e=>window.counts.push(e.detail.item_count));
    document.addEventListener('cart:update',e=>window.themeCounts.push(e.detail.data.itemCount));
    window.claims=[]; window.counts=[]; window.themeCounts=[]; scrollTo(0,800);
  });
  const clean=async()=>{
    assert.equal(page.url(),url);
    assert.deepEqual(errors,[]);
    assert.deepEqual(unexpected,[]);
    assert.equal(await page.evaluate(()=>scrollY),800);
    assert.equal(await page.locator('[aria-busy],button:disabled').count(),0);
  };
  return {page,posts,clean};
}

test('two unenhanced forms previously used native submission',async t=>{
  const {page,posts,clean}=await scenario(t,{baseline:true});
  await page.click('.fmw-buy button');await page.click('.fm-browse-quick button');
  assert.deepEqual(await page.evaluate(()=>window.claims),[false,false]);
  assert.equal(posts.length,0);
  await clean();
});

for (const width of [320,390,430,1160]) test('weekly and rail stay in place at '+width,async t=>{
  const {page,posts,clean}=await scenario(t,{width});
  for (const [i,selector] of ['.fmw-buy','.fm-browse-quick'].entries()){
    await page.click(selector+' button');
    await page.waitForFunction(n=>window.counts.length===n&&!document.querySelector('[aria-busy]'),i+1,{timeout:2500});
    assert.equal(await page.innerText('[data-fm-toast-text]'),'已放進購物袋');
    assert.equal(await page.locator('.fm-toast').evaluate(n=>getComputedStyle(n).position),'fixed');
    assert.ok(await page.locator('.fm-toast a').isVisible());
    assert.equal(await page.getAttribute('.fm-toast a','href'),'/zh-TW/cart');
    assert.deepEqual(posts[i],{items:[{id:String(i+51),quantity:1}]});
  }
  assert.deepEqual(await page.evaluate(()=>[window.claims,window.counts]),[[true,true],[1,2]]);
  assert.deepEqual(await page.evaluate(()=>window.themeCounts),[1,2]);
  assert.equal(posts.length,2);
  await clean();
});

test('second submit during disabled inputs cannot trigger a fallback POST',async t=>{
  const {page,posts,clean}=await scenario(t);
  await page.evaluate(()=>{const form=document.querySelector('.fmw-buy');form.requestSubmit();form.requestSubmit()});
  await page.waitForSelector('.fm-toast:not([hidden])',{timeout:2500});
  assert.deepEqual(await page.evaluate(()=>window.claims),[true,true]);
  assert.equal(posts.length,1);
  await clean();
});

for (const [label,opts] of [
  ['out of stock',{status:422,reply:{description:'庫存不足'}}],
  ['offline',{offline:true}],['unparseable',{invalid:true}],
  ['server failure',{status:503,reply:{description:'重新送出'}}],
  ['wrong item',{reply:{items:[{id:52}]}}],['missing cart refresh',{noRefresh:true}]
]) test(label+' reports problem and does not replay',async t=>{
  const {page,posts,clean}=await scenario(t,opts);
  await page.click('.fmw-buy button');
  await page.waitForSelector('.fm-toast:not([hidden])',{timeout:2500});
  assert.equal(await page.innerText('[data-fm-toast-text]'),opts.status===422?'庫存不足':'請先查看購物袋');
  assert.deepEqual(await page.evaluate(()=>[window.claims,window.counts]),[[true],[]]);
  assert.equal(posts.length,1);
  await clean();
});

test('unrelated submit and special product forms keep their handlers',async t=>{
  const {page,posts,clean}=await scenario(t);
  const claims=await page.evaluate(()=>{
    const source=document.querySelector('.fmw-buy');
    for (const change of [
      form=>form.className='product-form',
      form=>form.action='/zh-TW/checkout',
      form=>form.action='https://other.invalid/zh-TW/cart/add',
      form=>form.method='get',
      form=>form.querySelector('button').name='checkout',
      form=>form.querySelector('button').formAction='/zh-TW/checkout',
      form=>form.querySelector('input[name=id]').value='',
      ...['return_to','selling_plan','properties[刻字]','id','quantity'].map(name=>form=>{
        const extra=document.createElement('input');extra.name=name;extra.value='2';form.append(extra);
      })
    ]){
      const form=source.cloneNode(true);change(form);document.body.append(form);
      form.requestSubmit(form.querySelector('button'));form.remove();
    }
    source.addEventListener('submit',e=>e.preventDefault(),{once:true});
    source.requestSubmit();
    return window.claims;
  });
  assert.deepEqual(claims,[...Array(12).fill(false),true]);
  assert.equal(posts.length,0);
  await clean();
});
