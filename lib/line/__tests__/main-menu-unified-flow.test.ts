import assert from 'node:assert/strict';
import test from 'node:test';
import { buildThreeWorldsMenuMessages } from '@/lib/line/flex-hubs';

const CANONICAL_LABELS = [
  '線上購物',
  '換罐計畫',
  '會員中心',
  '輸入序號',
  '點數折價券',
  '申請合作',
] as const;

test('fallback main menu is one canonical Flex card with embedded guidance', () => {
  const guidance = '選一個想處理的功能，我會接著帶你完成。';
  const messages = buildThreeWorldsMenuMessages({ body: guidance });
  const raw = JSON.stringify(messages);

  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.type, 'flex');
  assert.match(raw, new RegExp(guidance));
  for (const label of CANONICAL_LABELS) assert.match(raw, new RegExp(label));
  for (const legacy of ['一起野放', '回家', '預約美容', '漂亮一下']) {
    assert.doesNotMatch(raw, new RegExp(legacy));
  }
});

test('guest and registered fallback menus use the same six visible entries', () => {
  const guest = JSON.stringify(buildThreeWorldsMenuMessages({ body: '第一次使用會自動確認會員。' }));
  const member = JSON.stringify(buildThreeWorldsMenuMessages({ body: '歡迎回來。' }));

  for (const label of CANONICAL_LABELS) {
    assert.match(guest, new RegExp(label));
    assert.match(member, new RegExp(label));
  }
});
