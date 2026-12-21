import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { googleSheetUrl, readVendorSheets, vendorNotesForSave, visibleVendorNotes } from '../vendor-sheets';
import { supplyLinks } from '../supply';

const base = 'https://docs.google.com/spreadsheets/d/demo_123-a/edit';
const order = base + '#gid=0';
const dispatch = base + '#gid=120&range=A2:H9';
const ordinary = '貨源連結：https://lin.ee/sample\n採購連結：https://shop.example/ref\n先問交期';

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [k,v] of Object.entries(values)) data.set(k, v);
  return data;
}

test('廠商表單只保存 Google 試算表網址及分頁位置', () => {
  assert.equal(googleSheetUrl(' '), null);
  assert.equal(googleSheetUrl(base), base);
  assert.equal(googleSheetUrl(base.replace('/d/', '/u/0/d/') + '?gid=0&authuser=1&usp=sharing#gid=120&range=A2%3AH9&token=fake'), dispatch);
  assert.equal(googleSheetUrl(base.replace('/edit', '') + '?gid=0&foo=abc'), order);
  assert.equal(googleSheetUrl(dispatch), dispatch);
  for (const bad of [base.replace('https:', 'http:'), base.replace('docs.', 'evil.example@docs.'), base.replace('.com', '.com.example'),
    base.replace('docs.google.com', 'other.example'), base.replace('spreadsheets', 'document'),
    base + '/../../s', base + '#gid=3x', base + '#range=E1%0D%0A', base + '\n[HQ訂貨表] ' + order, 'javascript:alert(1)']) {
    assert.throws(() => googleSheetUrl(bad));
  }
});

test('訂貨與寄貨表可獨立修改及清除，保留原始 LINE、網頁和廠商備註', () => {
  const both = vendorNotesForSave(form({ notes: ordinary, orderSheetUrl: order, dispatchSheetUrl: dispatch }), null, true);
  assert.deepEqual(readVendorSheets(both), { order, dispatch });
  assert.equal(visibleVendorNotes(both), ordinary);
  assert.deepEqual(supplyLinks(null, both), supplyLinks(null, ordinary));
  const orderOnly = vendorNotesForSave(form({ orderSheetUrl: order, dispatchSheetUrl: '' }), both, true);
  assert.deepEqual(readVendorSheets(orderOnly), { order, dispatch: null });
  const dispatchOnly = vendorNotesForSave(form({ orderSheetUrl: '', dispatchSheetUrl: dispatch }), orderOnly, true);
  assert.deepEqual(readVendorSheets(dispatchOnly), { order: null, dispatch });
  assert.equal(vendorNotesForSave(form({ orderSheetUrl: '', dispatchSheetUrl: '' }), dispatchOnly, true), ordinary);
  const updated = vendorNotesForSave(form({ notes: '改一般備註' }), both, false);
  assert.deepEqual(readVendorSheets(updated), { order, dispatch });
  assert.equal(visibleVendorNotes(updated), '改一般備註');
});

test('拒絕偽造備註、缺欄、重複欄及未授權變更，不默默清除損壞資料', () => {
  const input = form({ orderSheetUrl: order, dispatchSheetUrl: dispatch });
  assert.throws(() => vendorNotesForSave(input, null, false));
  assert.throws(() => vendorNotesForSave(form({ orderSheetUrl: order }), null, true));
  for (const prefix of ['', '\n', '\r', '\u2028', '\u2029']) {
    assert.throws(() => vendorNotesForSave(form({ notes: prefix + '  [HQ訂貨表] ' + order }), null, false));
  }
  const bad = '[HQ訂貨表] https://wrong.example\n[HQ寄貨明細表] ' + dispatch;
  assert.deepEqual(readVendorSheets(bad), { order: null, dispatch });
  assert.throws(() => vendorNotesForSave(input, bad, true));
  assert.throws(() => vendorNotesForSave(input, '[HQ訂貨表] ' + order + '\n[HQ訂貨表] ' + order, true));
  input.append('dispatchSheetUrl', '');
  assert.throws(() => vendorNotesForSave(input, ordinary, true));
});

test('儲存以資料庫角色及廠商版本為準，衝突時拒絕寫入', async () => {
  const require = createRequire(import.meta.url);
  const internal = Module as typeof Module & { _load: (...args: any[]) => any };
  const load = internal._load;
  let role = 'inventory_reviewer';
  const updatedAt = new Date();
  let writes = 0;
  let conflict = false;
  const prisma = {
    user: { findUnique: async () => ({ role }) },
    product: { count: async () => 0 },
    statusAuditLog: { findFirst: async ({ where }: { where: unknown }) => {
      assert.deepEqual(where, { entityType: 'hq_vendor_batch', entityId: 'vendor-one' });
      return { id: 'existing' };
    } },
    vendor: {
      findUnique: async () => ({ updatedAt, notes: '[HQ訂貨表] ' + order }),
      updateMany: async ({ where, data }: { where: unknown; data: { notes: string } }) => {
        assert.deepEqual(where, { id: 'vendor-one', updatedAt });
        if (conflict) return { count: 0 };
        assert.deepEqual(readVendorSheets(data.notes), { order, dispatch });
        writes++;
        return { count: 1 };
      },
    },
  };
  internal._load = (request, ...rest) => {
    if (request === '@/lib/prisma') return { prisma };
    if (request === '@/lib/auth') return { getCurrentUser: async () => ({ userId: 'u', role: 'admin' }) };
    if (request === 'next/cache') return { revalidatePath: () => {} };
    if (request === '@/lib/vendor-settlement-service') return {};
    return load.call(Module, request, ...rest);
  };
  try {
    const { updateVendor, createVendor, deleteVendor } = require('../../../app/(main)/vendors/actions');
    const data = form({ name: '測試廠商', id: 'vendor-one', vendorVersion: updatedAt.toISOString(), orderSheetUrl: order, dispatchSheetUrl: dispatch });
    await assert.rejects(() => createVendor(data), /倉管/);
    await assert.rejects(() => updateVendor(data), /倉管/);
    role = 'warehouse';
    data.set('vendorVersion', 'stale');
    await assert.rejects(() => updateVendor(data), /重新整理/);
    data.set('vendorVersion', updatedAt.toISOString());
    conflict = true;
    await assert.rejects(() => updateVendor(data), /重新整理/);
    assert.equal(writes, 0);
    conflict = false;
    await updateVendor(data);
    role = 'admin';
    await updateVendor(data);
    assert.equal(writes, 2);
    await assert.rejects(() => deleteVendor(data), /保留歷史單據/);
  } finally {
    internal._load = load;
  }
});
