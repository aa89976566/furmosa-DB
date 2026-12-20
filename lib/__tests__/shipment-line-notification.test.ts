import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import {
  buildMerchantShipmentSentLineText,
  buildShipmentSentLineText,
  shouldNotifyShipmentSent,
} from '../shipment-line-notification';
import { claimShopShipmentNotice, sendClaimedShopShipmentNotice, shopShipmentNoticeLabel } from '../line/shop-shipment-notification';

test('只有首次從待出貨或已備貨進入已寄出才通知', () => {
  assert.equal(shouldNotifyShipmentSent('pending', 'shipped'), true);
  assert.equal(shouldNotifyShipmentSent('packed', 'shipped'), true);
  assert.equal(shouldNotifyShipmentSent('delivered', 'shipped'), false);
  assert.equal(shouldNotifyShipmentSent('shipped', 'delivered'), false);
  assert.equal(shouldNotifyShipmentSent('shipped', 'shipped'), false);
});

test('出貨通知優先顯示訂單編號並包含物流資料', () => {
  const text = buildShipmentSentLineText({
    shipmentNumber: 'SHP-202609-001',
    orderNumber: 'ORD-202609-017',
    customerName: '翻肚肚',
    carrier: '7-11',
    trackingNumber: '1234-5678-9012',
  });

  assert.match(text, /翻肚肚您好/);
  assert.match(text, /訂單編號：ORD-202609-017/);
  assert.match(text, /物流方式：7-11/);
  assert.match(text, /追蹤碼：1234-5678-9012/);
  assert.doesNotMatch(text, /SHP-202609-001/);
});

test('缺少選填資料時仍產生可讀通知', () => {
  const text = buildShipmentSentLineText({ shipmentNumber: 'SHP-202609-002' });

  assert.equal(
    text,
    ['您的訂單已寄出。', '訂單編號：SHP-202609-002', '實際到貨時間依物流配送為準。'].join('\n'),
  );
});

test('店家補貨通知包含 POS 查詢提示與物流資料', () => {
  const text = buildMerchantShipmentSentLineText({
    shipmentNumber: 'SHP-202609-0088',
    merchantName: '洗室',
    carrier: '7-11',
    trackingNumber: 'TW123456789',
  });

  assert.match(text, /洗室您好，您的補貨已寄出/);
  assert.match(text, /出貨單號：SHP-202609-0088/);
  assert.match(text, /物流方式：7-11/);
  assert.match(text, /追蹤碼：TW123456789/);
  assert.match(text, /登入 POS「補貨單」查看最新進度/);
});

function fakeDispatch(lineUserId: string | null, paymentStatus = 'paid') {
  type Entry = { id: string; entityId: string; newStatus: string; metadataJson: string };
  const entries = new Map<string, Entry>();
  const db = {
    statusAuditLog: {
      createMany: async ({ data: [entry], skipDuplicates }: { data: Entry[]; skipDuplicates: boolean }) => {
        assert.ok(skipDuplicates);
        if (entries.has(entry.id)) return { count: 0 };
        entries.set(entry.id, entry);
        return { count: 1 };
      },
      create: async ({ data }: { data: Entry }) => entries.set(data.id, data),
      findFirst: async () => [...entries.values()].at(-1),
    },
    shipment: { findUnique: async () => ({
      shipmentNumber: 'SHP-0001', trackingNumber: 'TRACK01', carrier: '宅配',
      customer: { lineUserId: 'Ucurrent' },
      order: { orderNumber: 'LINE-123', status: 'shipped', source: 'line', externalStore: 'line-chat',
        paymentStatus, lineShopPayment: lineUserId ? { lineUserId } : null },
    }) },
  } as unknown as Parameters<typeof sendClaimedShopShipmentNotice>[0];
  return { db, entries, label: () => shopShipmentNoticeLabel(db, 'order') };
}

test('同一訂單即使重設配送狀態或重建出貨單，也只向原下單者發一次', async () => {
  const { db, label, entries } = fakeDispatch('Uoriginal');
  const winners = await Promise.all(['one', 'two'].map(id => claimShopShipmentNotice(db, 'order', id)));
  assert.equal(winners.filter(Boolean).length, 1);
  assert.match(await label(), /待確認/);
  let recipient;
  await sendClaimedShopShipmentNotice(db, 'order', 'one', async input => {
    recipient = input;
    return { status: 'sent' };
  });
  assert.deepEqual(recipient, {
    lineShop: true,
    lineUserId: 'Uoriginal', shipmentNumber: 'SHP-0001', orderNumber: 'LINE-123', carrier: '宅配', trackingNumber: 'TRACK01',
  });
  assert.equal(await claimShopShipmentNotice(db, 'order', 'again'), false);
  assert.match(await label(), /已接受/);
  assert.doesNotMatch(JSON.stringify([...entries.values()]), /Uoriginal|Ucurrent|TRACK01/);
});

test('LINE 購物通知只推一個完整泡泡，其他出貨仍走原文字推送', async t => {
  const load = createRequire(import.meta.url);
  const target = load.resolve('../shipment-line-notification');
  const push = load.resolve('@/lib/line/push');
  const original = load.cache[target];
  const originalPush = load.cache[push];
  const compact = t.mock.fn(async () => ({ ok: true }));
  const ordinary = t.mock.fn(async () => ({ ok: true }));
  const fake = new Module(push);
  fake.exports = { pushLineMessages: compact, pushLineText: ordinary };
  fake.loaded = true;
  load.cache[push] = fake;
  delete load.cache[target];
  t.after(() => {
    if (originalPush) load.cache[push] = originalPush; else delete load.cache[push];
    if (original) load.cache[target] = original; else delete load.cache[target];
  });
  const { notifyShipmentSentLine } = load(target) as typeof import('../shipment-line-notification');
  const input = {
    shipmentNumber: 'SHP-01', orderNumber: 'LINE-123', lineUserId: 'Uoriginal',
    trackingNumber: 'CODE123', carrier: '7-ELEVEN',
  };
  await notifyShipmentSentLine({ ...input, lineShop: true });
  await notifyShipmentSentLine(input);
  assert.equal(compact.mock.callCount(), 1);
  assert.deepEqual(compact.mock.calls[0].arguments, [
    input.lineUserId, [{ type: 'text', text: buildShipmentSentLineText(input) + '\n查詢進度或聯繫客服，請輸入「LINE 購物訂單」。' }],
    { expand: false },
  ]);
  assert.equal(ordinary.mock.callCount(), 1);
  assert.deepEqual(ordinary.mock.calls[0].arguments, [input.lineUserId, buildShipmentSentLineText(input)]);
});

test('無原始 LINE 關聯或已退款不推送，失敗與停用可供客服查詢且無原始回應', async () => {
  for (const [owner, paymentStatus, label] of [
    [null, 'paid', /無法確認原下單/], ['Uoriginal', 'refunded', /狀態已變更/],
  ] as const) {
    const audit = fakeDispatch(owner, paymentStatus);
    await claimShopShipmentNotice(audit.db, 'order', 'one');
    let attempts = 0;
    await sendClaimedShopShipmentNotice(audit.db, 'order', 'one', async () => {
      attempts++;
      return { status: 'sent' };
    });
    assert.equal(attempts, 0);
    assert.match(await audit.label(), label);
  }
  for (const [result, label] of [
    [{ status: 'skipped', reason: '外部副作用已停用' }, /未啟用對外通知/],
    [{ status: 'skipped', reason: 'LINE Messaging API 未設定' }, /未設定/],
    [{ status: 'failed', error: 'LINE Push API 失敗 (429): private-data' }, /HTTP 429/],
    [null, /人工核對/],
  ] as const) {
    const audit = fakeDispatch('Uoriginal');
    await claimShopShipmentNotice(audit.db, 'order', 'one');
    await sendClaimedShopShipmentNotice(audit.db, 'order', 'one', async () => {
      if (!result) throw new Error('private-data');
      return result;
    });
    assert.match(await audit.label(), label);
    assert.doesNotMatch(JSON.stringify([...audit.entries.values()]), /private-data/);
    assert.equal(await claimShopShipmentNotice(audit.db, 'order', 'one'), false);
  }
});
