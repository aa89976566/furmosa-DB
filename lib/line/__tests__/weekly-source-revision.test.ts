import assert from 'node:assert/strict';
import {it} from 'node:test';
import {
  bindVerifiedWeeklySources,
  type WeeklySourceReceipt,
} from '../weekly-source-revision';
import type {WeeklySources} from '../weekly-sources';

const startsAt=Date.UTC(2026,11,14,1);
const sources={} as WeeklySources;
const expected={
  startsAt,
  scope:'shop:f192:weekly',
  revisions:{shopify:'shopify-r7',hq:'hq-r4',supplier:'supplier-r9'},
};
const receipts:WeeklySourceReceipt[]=[
  {source:'shopify',revision:'shopify-r7',startsAt,scope:expected.scope,readOnly:true,verified:true},
  {source:'hq',revision:'hq-r4',startsAt,scope:expected.scope,readOnly:true,verified:true},
  {source:'supplier',revision:'supplier-r9',startsAt,scope:expected.scope,readOnly:true,verified:true},
];

it('binds one exact read-only receipt for each trusted weekly source',()=>{
  assert.equal(bindVerifiedWeeklySources(sources,receipts,expected),sources);
});

it('rejects missing or duplicate source receipts instead of merging them',()=>{
  assert.equal(bindVerifiedWeeklySources(sources,receipts.slice(0,2),expected),null);
  assert.equal(bindVerifiedWeeklySources(sources,[...receipts,receipts[0]],expected),null);
  assert.equal(bindVerifiedWeeklySources(sources,[receipts[0],receipts[0],receipts[2]],expected),null);
});

it('rejects source revision mixing before the weekly audit',()=>{
  const mixed=receipts.map(receipt=>receipt.source==='hq'
    ? {...receipt,revision:'hq-older'}
    : receipt);
  assert.equal(bindVerifiedWeeklySources(sources,mixed,expected),null);
});

it('rejects a different campaign week or shop scope',()=>{
  assert.equal(bindVerifiedWeeklySources(sources,receipts.map(receipt=>receipt.source==='shopify'
    ? {...receipt,startsAt:startsAt-604800000}
    : receipt),expected),null);
  assert.equal(bindVerifiedWeeklySources(sources,receipts.map(receipt=>receipt.source==='supplier'
    ? {...receipt,scope:'shop:other:weekly'}
    : receipt),expected),null);
});

it('rejects mutable, unverified or malformed receipt metadata',()=>{
  for (const change of [
    {readOnly:false},
    {verified:false},
    {revision:' '},
    {scope:' '},
    {startsAt:Number.NaN},
  ]) {
    const changed=receipts.map(receipt=>receipt.source==='supplier'
      ? {...receipt,...change}
      : receipt);
    assert.equal(bindVerifiedWeeklySources(sources,changed,expected),null);
  }
});

it('rejects malformed server expectations instead of accepting caller-shaped evidence',()=>{
  assert.equal(bindVerifiedWeeklySources(sources,receipts,{...expected,scope:''}),null);
  assert.equal(bindVerifiedWeeklySources(sources,receipts,{...expected,startsAt:1.5}),null);
  assert.equal(bindVerifiedWeeklySources(sources,receipts,{
    ...expected,revisions:{...expected.revisions,hq:''},
  }),null);
});
