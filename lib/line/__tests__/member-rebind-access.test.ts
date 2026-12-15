import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveLineMemberContext } from '../member-context';

const member = {
  id: 'cus_rebind_1',
  name: '合成會員',
  customerId: 'FURMOSA-SYNTHETIC',
  lineDisplay: '合成帳號',
  signupStore: null,
  storeId: 'store_synthetic',
  storeName: '合成合作店',
  petName: '合成毛孩',
};

test('合法換綁後舊 LINE 下一次請求失去存取，新 LINE 保留同一會員權益', async () => {
  const owners = new Map<string, typeof member | null>([
    ['U-old-synthetic', member],
    ['U-new-synthetic', null],
  ]);
  const findCustomer = async (lineUserId: string) => owners.get(lineUserId) ?? null;

  const before = await resolveLineMemberContext('U-old-synthetic', { findCustomer });
  assert.equal(before.state, 'member_ready');
  assert.equal(before.customer?.id, member.id);
  assert.equal(before.storeId, member.storeId);

  owners.set('U-old-synthetic', null);
  owners.set('U-new-synthetic', member);

  const oldAccount = await resolveLineMemberContext('U-old-synthetic', { findCustomer });
  assert.deepEqual(oldAccount, {
    state: 'guest',
    customer: null,
    storeId: null,
    storeName: null,
  });

  const newAccount = await resolveLineMemberContext('U-new-synthetic', { findCustomer });
  assert.equal(newAccount.state, 'member_ready');
  assert.equal(newAccount.customer?.id, member.id);
  assert.equal(newAccount.storeId, member.storeId);
  assert.equal(newAccount.storeName, member.storeName);
});

test('舊 LINE 重試不會復活已撤銷的會員結果', async () => {
  let lookups = 0;
  const findCustomer = async () => {
    lookups += 1;
    return null;
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await resolveLineMemberContext('U-revoked-synthetic', { findCustomer });
    assert.equal(result.state, 'guest');
    assert.equal(result.customer, null);
  }

  assert.equal(lookups, 2, '已完成的訪客結果不得跨請求快取');
});
