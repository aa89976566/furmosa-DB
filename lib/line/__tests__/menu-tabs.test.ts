import assert from 'node:assert/strict';
import { it } from 'node:test';
import { menuTabReply } from '../menu-tabs';

const start = Date.parse('2026-12-27T06:00:00Z');
it('never offers the withdrawn event before its former date without assuming membership', () => {
  for (const key of ['fm_shop', 'fm_signup']) {
    const raw = JSON.stringify(menuTabReply(key, start - 1));
    assert.doesNotMatch(raw, /jd=fm_signup|docs.google.com|已登記/);
  }
  assert.match(JSON.stringify(menuTabReply('fm_events')), /jd=shop_support/);
  assert.match(JSON.stringify(menuTabReply('fm_signup', start - 1)), /jd=shop_support/);
});
it('removes expired registration and does not intercept existing postbacks', () => {
  for (const key of ['fm_shop', 'fm_signup']) {
    assert.doesNotMatch(JSON.stringify(menuTabReply(key, start)), /docs.google.com|jd=fm_signup/);
  }
  for (const key of [null, 'fm_club', 'fm_card', 'rd', 'jar_rewards', 'jar_history', 'shop_cart', 'shop_add', 'jar_start']) {
    assert.equal(menuTabReply(key), null);
  }
  assert.match(JSON.stringify(menuTabReply('fm_refill')), /jd=jar_start/);
});

it('routes existing web accounts to assistance without collecting credentials', () => {
  assert.match(JSON.stringify(menuTabReply('fm_bind')), /客服/);
});

const support = { items: [{ type: 'action', action: { type: 'postback', label: '聯繫客服', data: 'jd=shop_support' } }] };
const expected = {
  fm_events: [{ type: 'text', text: 'LINE 目前無法直接查詢個人活動紀錄。需要協助，請點下方「聯繫客服」，告訴我們活動名稱或日期。', quickReply: support }],
  fm_signup: [{ type: 'text', text: '目前無法確認有效的活動報名資訊。想了解最新活動，請點下方「聯繫客服」。', quickReply: support }],
  fm_shop: [{ type: 'text', text: '從下方選單挑選商品，或打開購物車繼續結帳。' }],
};
it('keeps all three pure replies equal at every supplied time and with no time', () => {
  for (const [action, messages] of Object.entries(expected)) {
    assert.deepEqual(menuTabReply(action), messages);
    for (const now of [start-1, start, start+1, 0, -1, NaN, Infinity, -Infinity]) {
      assert.deepEqual(menuTabReply(action, now), messages);
    }
    assert.doesNotMatch(JSON.stringify(messages), /12\/27|南瓜旅人|docs\.google|pet-meetups|fm-meet-1227|jd=fm_signup|沒有活動|已報名|報名已結束/);
  }
});
it('does not republish the withdrawn event when the default system clock goes backwards', () => {
  const prior = Date.now;
  try {
    Date.now = () => start - 1;
    for (const [action, messages] of Object.entries(expected)) assert.deepEqual(menuTabReply(action), messages);
  } finally { Date.now = prior; }
});
it('keeps exact original support quick reply and returns new independent objects', () => {
  for (const key of ['fm_events', 'fm_signup']) {
    const first = menuTabReply(key)!;
    assert.deepEqual(first, expected[key as 'fm_events' | 'fm_signup']);
    const second = menuTabReply(key)!;
    assert.notEqual(first, second);
    const firstReply = (first[0] as unknown as { quickReply: { items: { action: { data: string } }[] } }).quickReply;
    firstReply.items[0].action.data = 'synthetic_changed';
    assert.deepEqual(second, expected[key as 'fm_events' | 'fm_signup']);
    assert.deepEqual(menuTabReply(key), expected[key as 'fm_events' | 'fm_signup']);
  }
});
it('does not intercept unexpected action names', () => {
  for (const action of ['constructor', '__proto__', '', 'FM_EVENTS', 'fm_signup ', 'fm_SHOP']) assert.equal(menuTabReply(action), null);
});
