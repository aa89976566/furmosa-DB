import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPosMemberFilter } from '../pos-member-scope';

test('POS member search requires a LINE account and current store attribution', () => {
  assert.deepEqual(buildPosMemberFilter('mer_0029', 'furmosa-9903'), {
    lineUserId: { not: null },
    AND: [
      { OR: [
        { storeId: 'mer_0029' },
        { storeId: null, signupStore: 'mer_0029' },
      ] },
      { OR: [
        { customerId: { contains: 'furmosa-9903', mode: 'insensitive' } },
        { name: { contains: 'furmosa-9903', mode: 'insensitive' } },
      ] },
    ],
  });
});
