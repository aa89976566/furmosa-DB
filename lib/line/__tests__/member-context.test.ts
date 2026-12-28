import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLineMemberContext } from '../member-context';

const baseCustomer = {
  id: 'cus_1',
  name: 'Test 99',
  customerId: 'FURMOSA-0099',
  lineDisplay: 'Test',
  signupStore: null,
  storeId: null,
  storeName: null,
  petName: '小白',
};

describe('resolveLineMemberContext', () => {
  it('classifies a missing customer as guest', async () => {
    const result = await resolveLineMemberContext('U-guest', {
      findCustomer: async () => null,
    });
    assert.deepEqual(result, { state: 'guest', customer: null, storeId: null, storeName: null });
  });

  it('classifies an existing member without a store without creating another member', async () => {
    const customer = { ...baseCustomer };
    const result = await resolveLineMemberContext('U-missing-store', {
      findCustomer: async () => customer,
    });
    assert.equal(result.state, 'member_missing_store');
    assert.equal(result.customer, customer);
    assert.equal(result.storeId, null);
  });

  it('uses the existing store binding for a ready member', async () => {
    const customer = { ...baseCustomer, storeId: 'mer_0029', storeName: '好好寵物美容' };
    const result = await resolveLineMemberContext('U-ready', {
      findCustomer: async () => customer,
    });
    assert.equal(result.state, 'member_ready');
    assert.equal(result.storeId, 'mer_0029');
    assert.equal(result.storeName, '好好寵物美容');
  });

  it('treats a legacy signup store as the same member store binding', async () => {
    const customer = { ...baseCustomer, signupStore: 'haohao-pet-grooming' };
    const result = await resolveLineMemberContext('U-legacy-store', {
      findCustomer: async () => customer,
    });
    assert.equal(result.state, 'member_ready');
    assert.equal(result.storeId, 'haohao-pet-grooming');
  });

  it('coalesces concurrent lookups for the same LINE user', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const findCustomer = async () => {
      calls += 1;
      await gate;
      return { ...baseCustomer, storeId: 'mer_0029' };
    };

    const first = resolveLineMemberContext('U-concurrent', { findCustomer });
    const second = resolveLineMemberContext('U-concurrent', { findCustomer });
    release();
    const [a, b] = await Promise.all([first, second]);

    assert.equal(calls, 1);
    assert.deepEqual(a, b);
  });
});
