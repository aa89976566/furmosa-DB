import assert from 'node:assert/strict';
import {it} from 'node:test';
import {
  loadVerifiedWeeklySources,
  type WeeklySourceLoaders,
} from '../weekly-source-loader';
import type {WeeklySourceExpectation,WeeklySourceReceipt} from '../weekly-source-revision';

const startsAt=Date.UTC(2026,11,14,1);
const scope='shop:f192:weekly';
const expected:WeeklySourceExpectation={
  startsAt,
  scope,
  revisions:{shopify:'shopify-r7',hq:'hq-r4',supplier:'supplier-r9'},
};

const receipt=(source:WeeklySourceReceipt['source']):WeeklySourceReceipt=>({
  source,
  revision:expected.revisions[source],
  startsAt,
  scope,
  readOnly:true,
  verified:true,
});

function fixtures() {
  return {
    shopify:{receipt:receipt('shopify'),data:{
      currency:'TWD',variants:[],sales:[],salesComplete:true,previous:null,campaigns:null,
    }},
    hq:{receipt:receipt('hq'),data:{tiers:[]}},
    supplier:{receipt:receipt('supplier'),data:{terms:[]}},
  };
}

function loaders(changes:Partial<WeeklySourceLoaders>={}) {
  const data=fixtures();
  const calls={shopify:0,hq:0,supplier:0};
  const base:WeeklySourceLoaders={
    shopify:async()=>{calls.shopify++;return data.shopify;},
    hq:async()=>{calls.hq++;return data.hq;},
    supplier:async()=>{calls.supplier++;return data.supplier;},
  };
  return {calls,loaders:{...base,...changes}};
}

it('loads each trusted source once and assembles one revision-bound snapshot',async()=>{
  const run=loaders();
  const result=await loadVerifiedWeeklySources(run.loaders,expected);

  assert.deepEqual(run.calls,{shopify:1,hq:1,supplier:1});
  assert.deepEqual(result,{
    currency:'TWD',variants:[],sales:[],salesComplete:true,previous:null,campaigns:null,
    tiers:[],terms:[],
  });
});

it('rejects a loader returning another source identity',async()=>{
  const data=fixtures();
  const run=loaders({shopify:async()=>({
    ...data.shopify,
    receipt:{...data.shopify.receipt,source:'hq',revision:expected.revisions.hq},
  })});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
});

it('fails closed without retry when any source loader throws',async()=>{
  let attempts=0;
  const run=loaders({supplier:async()=>{
    attempts++;
    throw new Error('synthetic unavailable');
  }});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
  assert.equal(attempts,1);
});

it('rejects missing primary snapshot fields before downstream audit',async()=>{
  const data=fixtures();
  const run=loaders({hq:async()=>({
    ...data.hq,
    data:{tiers:null},
  }) as never});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
});

it('rejects stale or mixed receipt revisions instead of combining partial success',async()=>{
  const data=fixtures();
  const run=loaders({supplier:async()=>({
    ...data.supplier,
    receipt:{...data.supplier.receipt,revision:'supplier-older'},
  })});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
});

it('binds loaders to the expectation captured before asynchronous reads',async()=>{
  const data=fixtures();
  const mutableExpected={
    ...expected,
    revisions:{...expected.revisions},
  };
  const run=loaders({supplier:async()=>{
    mutableExpected.revisions.supplier='supplier-older';
    return {
      ...data.supplier,
      receipt:{...data.supplier.receipt,revision:'supplier-older'},
    };
  }});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,mutableExpected),null);
});

it('rejects an own cross-source field instead of allowing a later spread to overwrite it',async()=>{
  const data=fixtures();
  const run=loaders({hq:async()=>({
    ...data.hq,
    data:{tiers:[],currency:'USD'},
  }) as never});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
});

it('rejects symbol fields that cannot be represented by the source contract',async()=>{
  const data=fixtures();
  const hidden=Symbol('unowned');
  const supplierData=Object.assign({terms:[]},{[hidden]:'synthetic'});
  const run=loaders({supplier:async()=>({
    ...data.supplier,
    data:supplierData,
  }) as never});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
});

it('rejects inherited required fields instead of assembling an incomplete snapshot',async()=>{
  const data=fixtures();
  const inherited=Object.create({tiers:[]});
  const run=loaders({hq:async()=>({
    ...data.hq,
    data:inherited,
  }) as never});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
});

it('rejects a non-enumerable required field that object spread would omit',async()=>{
  const data=fixtures();
  const hidden=Object.defineProperty({},'tiers',{value:[],enumerable:false});
  const run=loaders({hq:async()=>({
    ...data.hq,
    data:hidden,
  }) as never});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
});

it('rejects accessor-backed source fields instead of evaluating loader-controlled getters',async()=>{
  const data=fixtures();
  const accessor=Object.defineProperty({},'terms',{get:()=>[],enumerable:true});
  const run=loaders({supplier:async()=>({
    ...data.supplier,
    data:accessor,
  }) as never});

  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
});

function nestedFixture() {
  const data=fixtures();
  const productIds=['101'];
  const previous={startsAt:startsAt-604800000,productIds};
  const campaigns={startsAt,checked:true,excludedProducts:[],excludedVariants:[],fivePackProducts:productIds};
  const shopify={receipt:data.shopify.receipt,data:{...data.shopify.data,previous,campaigns}};
  return {...data,shopify,previous,campaigns,productIds};
}

it('detaches nested shared data without freezing the loader-owned objects',async()=>{
  const f=nestedFixture();
  const run=loaders({shopify:async()=>f.shopify});
  const result=await loadVerifiedWeeklySources(run.loaders,expected);
  assert.ok(result);
  f.productIds.push('102');
  f.previous.startsAt=0;
  assert.deepEqual(result.previous,{startsAt:startsAt-604800000,productIds:['101']});
  assert.deepEqual(result.campaigns?.fivePackProducts,['101']);
  assert.notEqual(result.previous?.productIds,result.campaigns?.fivePackProducts);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.previous));
  assert.ok(Object.isFrozen(result.previous?.productIds));
  assert.equal(Object.isFrozen(f.previous),false);
  assert.equal(Object.isFrozen(f.productIds),false);
});

it('captures an early source data AND receipt before the other loaders resolve',async()=>{
  const f=nestedFixture();
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  const run=loaders({shopify:async()=>f.shopify,hq:async()=>{await pending;return f.hq;}});
  const loading=loadVerifiedWeeklySources(run.loaders,expected);
  await new Promise<void>(resolve=>setImmediate(resolve));
  f.productIds.push('102');
  f.shopify.receipt.revision='later';
  release();
  const result=await loading;
  assert.ok(result);
  assert.deepEqual(result.previous?.productIds,['101']);
});

it('does not allow a stale early receipt to become current while another source is pending',async()=>{
  const f=nestedFixture();
  f.shopify.receipt.revision='stale';
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  const run=loaders({shopify:async()=>f.shopify,hq:async()=>{await pending;return f.hq;}});
  const loading=loadVerifiedWeeklySources(run.loaders,expected);
  await new Promise<void>(resolve=>setImmediate(resolve));
  f.shopify.receipt.revision=expected.revisions.shopify;
  release();
  assert.equal(await loading,null);
});

it('rejects nested accessors and receipt accessors without invoking them',async()=>{
  for(const field of ['nested','receipt','envelope'] as const) {
    const f=nestedFixture();
    let reads=0;
    if(field==='nested') Object.defineProperty(f.previous,'productIds',{get(){reads++;return [];},enumerable:true});
    if(field==='receipt') Object.defineProperty(f.shopify.receipt,'revision',{get(){reads++;return expected.revisions.shopify;},enumerable:true});
    if(field==='envelope') Object.defineProperty(f.shopify,'data',{get(){reads++;return {};},enumerable:true});
    assert.equal(await loadVerifiedWeeklySources(loaders({shopify:async()=>f.shopify}).loaders,expected),null,field);
    assert.equal(reads,0,field);
  }
});

it('rejects malformed nested trees without normalization or invoking proxy traps',async()=>{
  let traps=0;
  const proxy=new Proxy({}, {ownKeys(){traps++;return [];}, getPrototypeOf(){traps++;return Object.prototype;}});
  const cyclic:Record<string,unknown>={}; cyclic.child=cyclic;
  const invalid=[cyclic,[,'101'],Object.assign(['101'],{extra:'x'}),Object.assign({},{[Symbol('x')]:'x'}),Object.defineProperty({},'hidden',{value:1}),proxy,new Date(0)];
  for(const bad of invalid) {
    const f=nestedFixture();
    Object.defineProperty(f.previous,'productIds',{value:bad,enumerable:true});
    assert.equal(await loadVerifiedWeeklySources(loaders({shopify:async()=>f.shopify}).loaders,expected),null);
  }
  assert.equal(traps,0);
});

it('rejects fake promise-like loaders without running their then getter',async()=>{
  let calls=0;
  const thenable=Object.defineProperty({},'then',{get(){calls++;return (resolve:(v:unknown)=>void)=>resolve(null);}});
  const run=loaders({shopify:(()=>thenable) as never});
  assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
  assert.equal(calls,0);
});

it('rejects array fake indices, hidden keys, accessor elements and huge sparse lengths',async()=>{
  let reads=0;
  const accessor=Object.defineProperty(['101'],'0',{get(){reads++;return '101';},enumerable:true});
  const invalid=[Object.assign(['101'],{'01':'101'}),Object.assign(['101'],{'4294967295':'101'}),Object.defineProperty(['101'],'hidden',{value:1}),Object.assign(['101'],{[Symbol('extra')]:1}),accessor,new Array(1000000000)];
  for(const bad of invalid) {
    const f=nestedFixture();
    Object.defineProperty(f.previous,'productIds',{value:bad,enumerable:true});
    assert.equal(await loadVerifiedWeeklySources(loaders({shopify:async()=>f.shopify}).loaders,expected),null);
  }
  assert.equal(reads,0);
});

it('copies a literal __proto__ field as data without changing the new prototype',async()=>{
  const f=nestedFixture();
  Object.defineProperty(f.previous,'__proto__',{value:{unexpected:true},enumerable:true});
  const result=await loadVerifiedWeeklySources(loaders({shopify:async()=>f.shopify}).loaders,expected);
  assert.ok(result?.previous);
  assert.equal(Object.getPrototypeOf(result.previous),Object.prototype);
  assert.ok(Object.hasOwn(result.previous,'__proto__'));
  assert.deepEqual(Object.getOwnPropertyDescriptor(result.previous,'__proto__')?.value,{unexpected:true});
  assert.equal('unexpected' in result.previous,false);
});

it('an unsuccessful read returns no partial snapshot and never freezes the source',async()=>{
  const f=nestedFixture();
  for(const sync of [false,true]) {
    const run=loaders({shopify:async()=>f.shopify,supplier:()=>{
      if(sync) throw new Error('synthetic sync failure');
      return Promise.reject(new Error('synthetic async failure'));
    }});
    assert.equal(await loadVerifiedWeeklySources(run.loaders,expected),null);
    assert.equal(Object.isFrozen(f.shopify),false);
    assert.equal(Object.isFrozen(f.shopify.receipt),false);
    assert.equal(Object.isFrozen(f.shopify.data),false);
    assert.equal(Object.isFrozen(f.previous),false);
    assert.equal(Object.isFrozen(f.productIds),false);
  }
  const result=await loadVerifiedWeeklySources(loaders({shopify:async()=>f.shopify}).loaders,expected);
  assert.ok(result);
  const check=(v:unknown,frozen:boolean)=>{
    if(v===null || typeof v!=='object') return;
    assert.equal(Object.isFrozen(v),frozen);
    Object.values(v).forEach(child=>check(child,frozen));
  };
  check(result,true);
  check(f,false);
});

it('does not normalize finite negative zero or accept non-JSON scalar payloads',async()=>{
  const f=nestedFixture();
  f.previous.startsAt=-0;
  const valid=await loadVerifiedWeeklySources(loaders({shopify:async()=>f.shopify}).loaders,expected);
  assert.ok(valid?.previous && Object.is(valid.previous.startsAt,-0));
  for(const bad of [NaN,Infinity,-Infinity,1n,undefined,Symbol('x'),()=>0]) {
    Object.defineProperty(f.previous,'startsAt',{value:bad,enumerable:true});
    assert.equal(await loadVerifiedWeeklySources(loaders({shopify:async()=>f.shopify}).loaders,expected),null);
  }
});
