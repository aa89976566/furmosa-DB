import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canViewHqPosPreview, readHqPosPreview } from '../hq-preview-access.ts';

test('only the persisted HQ admin role is permitted', () => {
  for (const role of [undefined, null, '', 'merchant', 'staff', 'inventory_reviewer']) {
    assert.equal(canViewHqPosPreview(role), false);
  }
  assert.equal(canViewHqPosPreview('admin'), true);
});

test('missing HQ session neither queries roles nor loads preview data', async () => {
  const result = await readHqPosPreview(null, async () => { throw Error('role read'); }, async () => { throw Error('preview read'); });
  assert.deepEqual(result, { allowed: false });
});

test('deleted or non-admin HQ users cannot load selected merchant data', async () => {
  for (const role of [null, 'staff', 'inventory_reviewer']) {
    const result = await readHqPosPreview({ userId: 'test-user' }, async (id) => {
      assert.equal(id, 'test-user');
      return role;
    }, async () => { throw Error('preview read'); });
    assert.deepEqual(result, { allowed: false });
  }
});

test('persisted admin loads read-only preview exactly once and preserves zero stock', async () => {
  let reads = 0;
  const result = await readHqPosPreview({ userId: 'test-admin' }, async () => 'admin', async () => {
    reads++;
    return { items: [{ quantity: 0 }], restocks: [{ status: 'rejected' }] };
  });
  assert.equal(reads, 1);
  assert.deepEqual(result, { allowed: true, data: { items: [{ quantity: 0 }], restocks: [{ status: 'rejected' }] } });
});
