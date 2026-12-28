import assert from 'node:assert/strict';
import test from 'node:test';
import { buildThreeWorldsMenuMessages } from '@/lib/line/flex-hubs';

const CANONICAL_LABELS = [
  '買零食',
  '換罐／買第一罐',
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

test('fallback menu copy changes do not alter its six visible entries', () => {
  for (const body of ['第一次使用會自動確認會員。', '歡迎回來。']) {
    const raw = JSON.stringify(buildThreeWorldsMenuMessages({ body }));
    for (const label of CANONICAL_LABELS) assert.match(raw, new RegExp(label));
  }
});
