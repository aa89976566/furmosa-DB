import assert from 'node:assert/strict';
import { it } from 'node:test';
import { menuTabReply } from '../menu-tabs';

const start = Date.parse('2026-12-27T06:00:00Z');
it('uses the public signup form before the event without assuming membership', () => {
  for (const key of ['fm_events']) {
    const raw = JSON.stringify(menuTabReply(key, start - 1));
    assert.match(raw, /jd=fm_signup/);
    assert.doesNotMatch(raw, /已登記/);
  }
  assert.match(JSON.stringify(menuTabReply('fm_signup', start - 1)), /docs.google.com\/forms/);
  assert.match(JSON.stringify(menuTabReply('fm_events')), /jd=shop_support/);
});
it('removes expired registration and does not intercept existing postbacks', () => {
  for (const key of ['fm_shop', 'fm_events', 'fm_signup', 'fm_signup_note']) {
    assert.doesNotMatch(JSON.stringify(menuTabReply(key, start)), /docs.google.com|jd=fm_signup/);
  }
  for (const key of [null, 'fm_club', 'fm_card', 'rd', 'jar_rewards', 'jar_history', 'shop_cart', 'shop_add', 'jar_start']) {
    assert.equal(menuTabReply(key), null);
  }
  for (const now of [start - 1, start, start + 1]) {
    // Both destinations are handled by the normal shop/refill routes, never by event tabs.
    assert.equal(menuTabReply('fm_shop', now), null);
    assert.equal(menuTabReply('fm_refill', now), null);
    assert.match(JSON.stringify(menuTabReply('fm_events', now)), /jd=shop_support/);
  }
  assert.match(JSON.stringify(menuTabReply('fm_signup', start)), /已結束/);
  assert.match(JSON.stringify(menuTabReply('fm_signup_note', start)), /已結束/);
});

it('routes existing web accounts to assistance without collecting credentials', () => {
  assert.match(JSON.stringify(menuTabReply('fm_bind')), /客服/);
});
