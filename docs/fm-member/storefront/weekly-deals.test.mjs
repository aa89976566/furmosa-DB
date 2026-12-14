import {test} from 'node:test';
import assert from 'node:assert/strict';
import {weeklyPublicFeed,auditWeeklyCampaign} from '../../../lib/line/weekly-public.ts';
import {previewWeeklyLine} from '../../../lib/line/weekly-native.ts';
import {approved,start,week} from '../../../lib/line/__tests__/weekly-fixture.ts';
import {storefrontCards} from './weekly-deals.mjs';

const snapshot=approved();
const feed=weeklyPublicFeed(...snapshot,start);
const {saleMinor,...item}=feed.products[0];
const catalog=[{...item,currency:'TWD',available:true,handle:'測試-1'}];
const render=(x=feed,c=catalog,t=start)=>storefrontCards(x,c,t);
test('same server output as all three LINE entrances, without rounding or private fields',async()=>{
  const [card]=await render();
  assert.equal(card.href,'/products/%E6%B8%AC%E8%A9%A6-1?variant=51');
  assert.equal(card.sale,'優惠價 NT$112.50');
  assert.doesNotMatch(JSON.stringify(card),/unitCost|reference|discountId|internal-only|hidden/);
  for(const value of ['本週優惠','jd=shop_weekly','jd=shop_category&category=weekly']){
    const reply=previewWeeklyLine({type:value==='本週優惠'?'text':'postback',value},snapshot,start);
    const bubble=reply.message.contents.contents[0];
    assert.equal(bubble.hero.url,card.imageUrl);
    const lines=bubble.body.contents.map(x=>x.text);
    for(const text of [card.title,'規格 '+card.variantTitle,card.regular,card.sale,card.deadline])
      assert.ok(lines.includes(text));
  }
});
test('Taipei Monday 09:00 inclusive until next cutover exclusive',async()=>{
  for(const [offset,n] of [[-1,0],[0,1],[week-1,1],[week,0]]) assert.equal((await render(feed,catalog,start+offset)).length,n);
});
test('never substitute the legacy five-pack feed or revoked approvals',async()=>{
  const revoked=approved();revoked[2].status='revoked';
  for(const x of [null,weeklyPublicFeed(...revoked,start),{...feed,version:1,label:'任選 5 包 9 折',rate:10},
    {...feed,products:[]},{...feed,currency:'USD'},{...feed,cost:1},{...feed,revision:'a'.repeat(64)}])
    assert.deepEqual(await render(x),[]);
});
test('reject mixed revisions, altered amounts, malformed photos and extra fields',async()=>{
  for(const patch of [{saleMinor:11251},{saleMinor:0},{saleMinor:123.4},{priceMinor:12000},
    {imageUrl:'https://example.test/a.jpg'},{imageUrl:item.imageUrl+'&private=1'},{cost:50},{variantId:51}]){
    const products=[{...feed.products[0],...patch}];
    assert.deepEqual(await render({...feed,products},[{...catalog[0],...patch}]),[]);
  }
});
test('missing, ambiguous, unavailable, repriced or changed catalog rows hide the entire selection',async()=>{
  for(const rows of [[],[...catalog,...catalog],...[{available:false},{priceMinor:12000},{handle:'../cart'},
    {productId:'3'},{variantId:'50'},{variantTitle:'不同規格'},{currency:'USD'}].map(p=>[{...catalog[0],...p}])])
    assert.deepEqual(await render(feed,rows),[]);
});
test('preserves server ranking and rejects a partial cart catalog, repeated IDs and over four products',async()=>{
  const snap=approved();
  const [s,,a,d,photos]=snap;
  for(let n=6;n<=8;n++){
    const productId=String(n),variantId=productId+'1';
    s.variants.push({...s.variants[0],legacyResourceId:variantId,product:{...s.variants[0].product,legacyResourceId:productId}});
    s.tiers.push({...s.tiers[0],variantId});
    s.terms.push({...s.terms[0],productId,variantId});
    d.prices.push({...d.prices[0],productId,variantId});
    photos.push({...photos[0],productId,variantId});
  }
  a.revision=auditWeeklyCampaign(s,[],start,start).revision;
  const full=weeklyPublicFeed(...snap,start);
  const rows=full.products.map(p=>({...catalog[0],variantId:p.variantId,productId:p.productId}));
  assert.deepEqual((await render(full,[...rows].reverse())).map(c=>c.productId),['5','6','7','8']);
  assert.deepEqual(await render(full,rows.slice(1)),[]);
  for(const products of [[feed.products[0],feed.products[0]],[...full.products,full.products[0]],full.products.toReversed()])
    assert.deepEqual(await render({...full,products},rows),[]);
});

// Minimal DOM double. Does not assert actual browser layout or image loading.
import {weeklyStorefront} from './weekly-deals.mjs';
function root(weekly) {
  const doc = {createElement:tag=>({
    tag,children:[],append(...items){this.children.push(...items)},
    set innerHTML(_) {throw Error('must not interpret markup')},
  })};
  return {ownerDocument:doc,dataset:{weekly},replaceChildren(...nodes){this.nodes=nodes}};
}
async function mounted(t,fn) {
  globalThis.window=new EventTarget();
  globalThis.document=new EventTarget();
  const roots=['home','rail','page'].map(root);
  const state={read:async()=>({feed,catalog}),now:start};
  const ui=weeklyStorefront(roots,()=>state.read(),()=>state.now);
  try {await fn(ui,state,roots)} finally {ui.stop();delete globalThis.window;delete globalThis.document}
}
function checkEmpty(roots) {
  for(const root of roots) {
    assert.equal(root.nodes.length,2);
    assert.equal(root.nodes[1].href,'/collections/all');
    assert.doesNotMatch(JSON.stringify(root.nodes),/任選|NT\$|weekly_add|\/products\//);
  }
}
test('all storefront modes share price, detail link, photo and deadline, treating markup as text',async t=>{
  await mounted(t,async(ui,state,roots)=>{
    const title='模擬商品 <b>測試</b>';
    state.read=async()=>({feed:{...feed,products:[{...feed.products[0],title}]},catalog:[{...catalog[0],title}]});
    await ui.refresh();
    assert.equal(roots[1].nodes[0].className,'fm-browse-menu-card');
    assert.equal(roots[2].nodes[0].id,'deal-5');
    const links=roots.map((x,i)=>i===0?x.nodes[0]:x.nodes[0].children[0]);
    assert.equal(new Set(links.map(x=>JSON.stringify(x))).size,1);
    const link=links[0];
    assert.equal(link.href,'/products/%E6%B8%AC%E8%A9%A6-1?variant=51');
    assert.equal(link.children[0].src,item.imageUrl);
    assert.equal(link.children[1].textContent,title);
    assert.equal(link.children[2].textContent,'規格 '+item.variantTitle);
    assert.equal(link.children[3].children[1].textContent,'優惠價 NT$112.50');
    assert.equal(link.children[4].textContent,'台灣時間 2026-12-21 09:00 前有效');
  });
});
test('late response cannot revive an earlier promotion after network failure or unmount',async t=>{
  await mounted(t,async(ui,state,roots)=>{
    await ui.refresh();
    let release;
    state.read=()=>new Promise(resolve=>{release=resolve});
    const old=ui.refresh();
    state.read=async()=>{throw Error('offline')};
    await ui.refresh();
    release({feed,catalog});await old;
    checkEmpty(roots);
    state.read=async()=>({feed,catalog});
    await ui.refresh();assert.equal(roots[0].nodes.length,1);
    ui.stop();await ui.refresh();checkEmpty(roots);
  });
});
test('timer clears an open page at cutoff, including after a refresh',async t=>{
  await mounted(t,async(ui,state,roots)=>{
    t.mock.timers.enable({apis:['setTimeout']});
    state.now=feed.endsAt-1000;
    await ui.refresh();await ui.refresh();
    t.mock.timers.tick(999);
    assert.equal(roots[0].nodes.length,1);
    t.mock.timers.tick(1);
    checkEmpty(roots);
  });
});
test('page restore and tab visibility clear cached promotions immediately',async t=>{
  await mounted(t,async(ui,state,roots)=>{
    for (const [target,event] of [[window,'pageshow'],[document,'visibilitychange']]) {
      state.now=start;
      await ui.refresh();
      assert.equal(roots[0].nodes.length,1);
      state.now=feed.endsAt;
      target.dispatchEvent(new Event(event));
      checkEmpty(roots);
    }
  });
});
