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
