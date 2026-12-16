import assert from 'node:assert/strict';
import { it } from 'node:test';
import { isMenuTabNavigation, isSilentMenuTab, menuTabReply } from '../menu-tabs';

const start = Date.parse('2026-12-27T06:00:00Z');
it('uses the public signup form before the event without assuming membership', () => {
  for (const key of ['fm_shop']) {
    const raw = JSON.stringify(menuTabReply(key, start - 1));
    assert.match(raw, /jd=fm_signup/);
    assert.doesNotMatch(raw, /已登記/);
  }
  assert.match(JSON.stringify(menuTabReply('fm_signup', start - 1)), /docs.google.com\/forms/);
  assert.match(JSON.stringify(menuTabReply('fm_events')), /jd=shop_support/);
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

it('does not send a new card on tab switches or repeat taps, but keeps failure navigation', () => {
  for (const action of ['fm_shop', 'fm_refill']) {
    assert.ok(isMenuTabNavigation(action));
    assert.ok(isSilentMenuTab(action, 'SUCCESS'));
    assert.ok(isSilentMenuTab(action));
    assert.equal(isSilentMenuTab(action, 'RICHMENU_NOT_FOUND'), false);
    assert.ok(menuTabReply(action));
  }
  assert.ok(isSilentMenuTab('fm_tab_idle'));
  for (const action of ['fm_card', 'cp_list', 'jar_rewards', 'cp_groom_ok', 'cp_gift_ok']) {
    assert.equal(isMenuTabNavigation(action), false);
    assert.equal(isSilentMenuTab(action, 'SUCCESS'), false);
  }
});
