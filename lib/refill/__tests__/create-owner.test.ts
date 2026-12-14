import test from 'node:test';
import assert from 'node:assert/strict';
import { isRefillKeyRace, reuseRefill } from '../create-owner';

const intent = { customerId:'a', merchantId:'shop', requestedFlavourId:'apple', orderType:'exchange' as const };
const row = { ...intent, id:'existing', appointmentId:null, idempotencyKey:'original' };

test('only the exact order key constraint warrants a recovery lookup', () => {
  for (const column of ['idempotency_key','idempotencyKey']) {
    assert.equal(isRefillKeyRace({code:'P2002',meta:{modelName:'RefillOrder',target:[column]}}), true);
  }
  for (const target of [undefined, [], ['customer_id'], ['idempotency_key','other'], 'idempotencyKey']) {
    assert.equal(isRefillKeyRace({code:'P2002',meta:{target}}), false);
  }
  assert.equal(isRefillKeyRace({code:'P2002',meta:{modelName:'Other',target:['idempotency_key']}}),false);
  assert.equal(isRefillKeyRace({code:'P2034',meta:{target:['idempotency_key']}}),false);
  assert.equal(isRefillKeyRace(null),false);
});

test('same intent permits exact-key retry or a unique active match', () => {
  assert.deepEqual(reuseRefill(row,intent,'original'),{order:row,reused:true});
  assert.equal(reuseRefill({...row,idempotencyKey:null},intent).order.id,'existing');
});

test('incompatible retries reject without disclosing any prior order', () => {
  for (const diff of [{customerId:'b'},{merchantId:'other'},{requestedFlavourId:null},
    {requestedFlavourId:'berry'},{orderType:'first'},{appointmentId:'booking'},{idempotencyKey:'other'}]) {
    assert.throws(()=>reuseRefill({...row,...diff},intent,'original'),{code:'REFILL_REQUEST_CONFLICT',status:409});
  }
});
