import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { previewReceiptLanding } from '../preview-receipt-landing';
import { prepareReceipt, testRefillId } from '../receipt-launch';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const env = { VERCEL_ENV:'preview', APP_ENV:'preview', VERCEL_GIT_COMMIT_REF:'codex/rf1216',
  LINE_LIFF_ID_REFILL:testRefillId, VERCEL_GIT_COMMIT_SHA:'129abba987' };
const url = 'https://test.invalid/liff/refill?orderId=order4so6&previewRun=12345678';
const get = (href=url, headers={}) => new Request(href,{headers});

test('direct Preview document is independent of React and never includes order data or personal login parameters', async t => {
  assert.equal(previewReceiptLanding(get(),env),null);
  Object.assign(globalThis, { __RF_EDGE_STARTER__: '/*public stub*/' });
  t.after(() => { Reflect.deleteProperty(globalThis,'__RF_EDGE_STARTER__'); });
  const result = previewReceiptLanding(get(),env);
  assert.ok(result);
  assert.equal(result.headers.get('cache-control'),'private, no-store');
  assert.equal(result.headers.get('referrer-policy'),'no-referrer');
  const html = await result.text();
  assert.match(html,/public stub/);
  assert.doesNotMatch(html,/_next|order4so6|已領取|NT\$129|12345678/);
  for (const k of Object.keys(env).slice(0,4)) assert.equal(previewReceiptLanding(get(),{...env,[k]:'other'}),null);
  for (const q of ['&paid=1','&returnType=result','&code=cb','&orderId=x','&liff.state=','&view=profile','&next=x']) {
    assert.equal(previewReceiptLanding(get(url+q),env),null);
  }
  assert.equal(previewReceiptLanding(get(url,{RSC:'1'}),env),null);
  assert.equal(previewReceiptLanding(get(url,{'Sec-Purpose':'prefetch'}),env),null);
  assert.equal(previewReceiptLanding(get(url.split('&')[0]),env),null);
});

test('only warm up the anonymous service while waiting, then verify the exact collected receipt before counting a paint', async t => {
  Object.assign(globalThis, { __RF_EDGE_STARTER__: '/*public stub*/' });
  t.after(() => { Reflect.deleteProperty(globalThis,'__RF_EDGE_STARTER__'); });
  const result = previewReceiptLanding(get(),env);
  assert.ok(result);
  const html = await result.text();
  const { openCollectedReceipt } = await import('../../../components/liff/receipt-document');
  const data = {
    id:'order4so6', merchantName:'店名<em>', requestedFlavour:{name:'主餐'}, deliveredFlavour:{name:'雞',weightGrams:0},
    totalAmount:129, status:'completed', paidAt:'2026-01-30T00:00:00Z', pickupPoints:'credited', pickupBalance:0,
  };
  const idToken='stub.'+btoa(JSON.stringify({exp:Date.now()/1000+1200}))+'.stub';
  for (const mode of ['ok','changed','guest','denied','missing','other','unpaid','cancelled','review','expired','failure']) {
    const dom = new JSDOM(html,{url});
    const {window:w}=dom;
    Object.assign(globalThis,{window:w,document:w.document});
    const calls: string[]=[];
    const frames: FrameRequestCallback[]=[];
    const stops: string[]=[];
    w.requestAnimationFrame = (cb:FrameRequestCallback)=>frames.push(cb);
    w.fetch = async (target:string, opts:RequestInit) => {
      const stop=new Headers(opts.headers).get('x-receipt-stop');
      if(stop){
        assert.equal(target,'/api/line/liff/entry-timing');
        stops.push(stop);
        return new Response(null,{status:204});
      }
      calls.push(opts.method+' '+target);
      if (opts.method==='HEAD') {
        assert.equal(opts.body,undefined);
        return new Promise(()=>{});
      }
      if (target==='/api/line/liff/entry-timing') {
        assert.equal(frames.length,0);
        assert.equal(JSON.parse(String(opts.body)).length,8);
        return new Response(null,{status:204});
      }
      assert.equal(target,'/api/refill/orders/order4so6');
      assert.deepEqual(JSON.parse(String(opts.body)),{idToken,view:'collected'});
      if(mode==='failure') throw Error('private');
      const order={...data,id:mode==='other'?'other':data.id,status:mode==='cancelled'?'cancelled':data.status,
        paidAt:mode==='unpaid'?null:data.paidAt,paymentReview:mode==='review'};
      return Response.json(mode==='missing'?{}:{order},{status:mode==='denied'?403:200});
    };
    let ready!:()=>void;
    const init = t.mock.fn(()=>new Promise<void>(resolve=>{ready=resolve;}));
    const launch=prepareReceipt({init, isLoggedIn:()=>mode!=='guest',getIDToken:()=>mode==='expired'?'expired':idToken})!;
    const pending=openCollectedReceipt(launch);
    assert.deepEqual(calls,['HEAD /api/refill/orders/preview-warm']);
    assert.equal(init.mock.callCount(),1);
    if (mode==='changed') w.history.replaceState(null,'','?orderId=different');
    ready();
    await pending;
    const receipt=w.document.querySelector('#receipt');
    if(mode==='ok'){
      assert.deepEqual(stops,[]);
      assert.equal(receipt.hidden,false);
      assert.match(receipt.textContent,/已領取.*店名<em>.*主餐.*雞.*NT\$129.*order4so6/s);
      assert.equal(receipt.querySelector('em'),null);
      assert.match(w.document.body.textContent,/本店目前可用 0 點/);
      assert.equal(w.document.querySelector('#profile').getAttribute('href'),'/liff/refill?view=profile');
      assert.equal(calls.length,2);
      frames.shift()!(0);
      assert.equal(calls.length,2);
      frames.shift()!(0);
      assert.equal(calls.length,3);
      assert.equal(calls[2],'POST /api/line/liff/entry-timing');
    } else {
      assert.doesNotMatch(w.document.body.textContent,/已領取|店名|主餐|NT\$129|private/);
      assert.equal(frames.length,0);
      if(['guest','changed','expired'].includes(mode)) assert.equal(calls.length,1);
      assert.equal(w.document.querySelector('#retry').hidden,false);
    }
    dom.window.close();
  }
  Reflect.deleteProperty(globalThis,'window');
  Reflect.deleteProperty(globalThis,'document');
});

test('waiting for LINE or the receipt gives progress, never an early retry or a late read after timeout', async t => {
  Object.assign(globalThis, { __RF_EDGE_STARTER__: '/*public stub*/' });
  t.after(() => {
    for (const key of ['__RF_EDGE_STARTER__','window','document']) Reflect.deleteProperty(globalThis,key);
  });
  const html = await previewReceiptLanding(get(),env)!.text();
  const { openCollectedReceipt } = await import('../../../components/liff/receipt-document');
  const idToken='stub.'+btoa(JSON.stringify({exp:Date.now()/1000+1200}))+'.stub';
  for (const mode of ['line','order','exit']) {
    const dom = new JSDOM(html,{url});
    const w=dom.window;
    t.after(() => w.close());
    Object.assign(globalThis,{window:w,document:w.document});
    const timers = new Map<number,()=>void>();
    w.setTimeout = (fn:()=>void,ms:number) => { timers.set(ms,fn); return ms; };
    w.clearTimeout = (ms:number) => { timers.delete(ms); };
    const calls: string[]=[];
    const reports: string[]=[];
    let ms=100;
    Object.defineProperty(w.performance,'now',{value:()=>ms});
    w.fetch = (path:string,opts:RequestInit) => {
      if(path==='/api/line/liff/entry-timing'){
        const spans=JSON.parse(String(opts.body));
        reports.push([new Headers(opts.headers).get('x-receipt-stop'),spans.length,spans[mode==='order'?6:4]].join(':'));
        return Promise.resolve(new Response(null,{status:204}));
      }
      calls.push(opts.method+' '+path);
      return new Promise((_resolve,reject) => opts.signal!.addEventListener('abort',()=>reject(Error('aborted'))));
    };
    let ready!:()=>void;
    const launch=prepareReceipt({
      init:()=>new Promise<void>(resolve=>{ready=resolve;}),isLoggedIn:()=>true,getIDToken:()=>idToken,
    })!;
    const pending=openCollectedReceipt(launch);
    const status=w.document.getElementById('status');
    const retry=w.document.getElementById('retry');
    assert.match(status.textContent,/確認 LINE 身分/);
    for (const [ms,tick] of timers) if (ms<=6500) tick();
    assert.match(status.textContent,/不用再點/);
    assert.equal(retry.hidden,true);
    if(mode==='order'){
      ready();
      await new Promise(resolve=>setImmediate(resolve));
      assert.match(status.textContent,/讀取原單/);
      assert.equal(retry.hidden,true);
    }
    ms+=15000;
    if(mode==='exit') w.dispatchEvent(new w.Event('pagehide'));
    else timers.get(15000)!();
    await pending;
    if(mode!=='exit') assert.match(status.textContent,mode==='line'?/LINE 身分確認逾時/:/讀取原單逾時/);
    assert.equal(retry.hidden,false);
    assert.equal(retry.getAttribute('href'),'/liff/refill?orderId=order4so6');
    ready();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(calls.length,mode==='order'?2:1);
    w.dispatchEvent(new w.Event('pagehide'));
    const reason=mode==='exit'?'left':mode==='order'?'read-timeout':'init-timeout';
    assert.deepEqual(reports,[reason+':8:15000']);
    assert.equal(w.document.getElementById('receipt').hidden,true);
    assert.equal(timers.size,0);
    dom.window.close();
  }
});
