import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseLineUserText } from '../parse-message';
import { buildRegisterGateMessages, buildClubInvitation } from '../flex-hubs';
import { clubInviteUrl } from '../brand-links';
import { isMenuTabNavigation, isSilentMenuTab, memberMenuAction } from '../menu-tabs';
import { friendOfferMessages, OFFER_REQUEST } from '../friend-offer';
import { buildGuestWelcomeText, LINE_WELCOME_TEXT } from '../messages';

const invitation = 'https://line.me/ti/g2/test_only-abcdefgh?utm_source=invitation&utm_medium=link_copy&utm_campaign=default';

function readMenu(name: string) {
  const menu = JSON.parse(readFileSync(new URL(
    '../../../scripts/line-menu-20261214/' + name + '.json', import.meta.url,
  ), 'utf8')) as {
    name: string;
    areas: Array<{
      bounds: { x: number; y: number; width: number; height: number };
      action: { data?: string; uri?: string; displayText?: string };
    }>;
  };
  const at = (x: number, y: number) => menu.areas.filter(({ bounds: b }) =>
    x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height);
  return { menu, at };
}

it('keeps every menu fully covered without overlapping buttons', () => {
  for (const name of ['shop', 'club', 'member', 'refill']) {
    const { menu, at } = readMenu(name);
    const xs = new Set([0, 2499]);
    const ys = new Set([0, 1685]);
    for (const { bounds: b } of menu.areas) {
      assert.ok(b.x >= 0 && b.y >= 0 && b.width > 0 && b.height > 0);
      assert.ok(b.x + b.width <= 2500 && b.y + b.height <= 1686);
      xs.add(b.x).add(b.x + b.width - 1);
      ys.add(b.y).add(b.y + b.height - 1);
    }
    for (const x of xs) for (const y of ys) assert.equal(at(x, y).length, 1, name);
    assert.doesNotMatch(JSON.stringify(menu), /line\.me\/ti\/g2|jd=fm_card|jd=fm_club|jd=fm_overview/);
  }
});

it('has only one community entry, below the six shopping actions', () => {
  const { menu, at } = readMenu('shop');
  assert.equal(menu.areas.filter(a => a.action.data === 'jd=fm_join').length, 1);
  assert.equal(at(1250, 165)[0].action.data, 'jd=fm_member_tab');
  assert.equal(at(410, 550)[0].action.data, 'jd=shop_weekly');
  assert.equal(at(1250, 550)[0].action.uri, 'https://furmosa.com/collections/charity-selection');
  assert.equal(at(2080, 550)[0].action.data, 'jd=shop_category&category=budget');
  assert.equal(at(410, 1100)[0].action.data, 'jd=shop_category&category=group_buy');
  assert.equal(at(1250, 1100)[0].action.data, 'jd=shop_home');
  assert.equal(at(2080, 1370)[0].action.data, 'jd=shop_cart');
  for (const x of [0, 1250, 2499]) assert.equal(at(x, 1371)[0].action.data, 'jd=fm_join');
  const refill = readMenu('refill');
  assert.equal(refill.at(1250, 165)[0].action.data, 'jd=fm_member_tab');
  assert.doesNotMatch(JSON.stringify(refill.menu), /fm_join/);
});

it('keeps the membership banner and separates the sharing shortcut from personal coupons', () => {
  for (const name of ['club', 'member']) {
    const { menu, at } = readMenu(name);
    assert.equal(menu.name, 'fm-20261214-' + name);
    assert.equal(menu.areas.length, 9);
    assert.doesNotMatch(JSON.stringify(menu), /fm_join|社群|俱樂部/);
    assert.equal(at(1250, 160)[0].action.data, 'jd=fm_tab_idle');
    for (const x of [0, 625, 1250, 1875, 2499]) {
      const action = at(x, 530)[0].action;
      assert.equal(action.data, 'jd=fm_member');
      assert.equal(action.displayText, name === 'club' ? '啟用會員卡' : '我的會員卡');
    }
    assert.equal(at(625, 900)[0].action.uri, 'https://furmosa.com/account/orders');
    assert.equal(at(1875, 900)[0].action.data, 'jd=fm_share');
    assert.doesNotMatch(JSON.stringify(menu), /jd=cp_list/);
    assert.equal(at(625, 1200)[0].action.data, 'jd=fm_events');
    assert.equal(at(1875, 1200)[0].action.data, 'jd=fm_signup');
    assert.equal(at(1200, 1600)[0].action.data, 'jd=shop_support');
  }
  const { at, menu } = readMenu('refill');
  assert.equal(at(412, 1289)[0].action.data, 'jd=jar_history');
  assert.equal(at(1250, 1289)[0].action.data, 'jd=jar_rewards');
  assert.equal(at(2087, 1289)[0].action.data, 'jd=cp_list');
  assert.doesNotMatch(JSON.stringify(menu), /jd=fm_share/);
});

it('does not echo page changes, retains error and membership handlers', () => {
  for (const name of ['shop', 'club', 'member', 'refill']) {
    const { menu } = readMenu(name);
    for (const { action } of menu.areas.slice(0, 3)) {
      assert.equal(action.displayText, undefined);
      const jd = new URLSearchParams(action.data).get('jd');
      assert.ok(isMenuTabNavigation(jd));
      if (jd === 'fm_member_tab') assert.equal(isSilentMenuTab(jd), false);
      else assert.ok(isSilentMenuTab(jd, 'SUCCESS'));
    }
  }
  for (const jd of ['fm_shop', 'fm_refill']) assert.equal(isSilentMenuTab(jd, 'FAILED'), false);
  assert.ok(isSilentMenuTab('fm_tab_idle'));
  assert.equal(isSilentMenuTab('cp_list', 'SUCCESS'), false);
  for (const jd of ['cp_list', 'cp_groom_ok', 'fm_share', 'fm_member', 'rd', 'jar_rewards', 'shop_cart']) {
    assert.equal(isMenuTabNavigation(jd), false);
  }
});

it('only a deliberate member message requests a code, and no card promises an issued code', () => {
  const route = (text: string) => memberMenuAction(parseLineUserText(text).kind);
  assert.equal(route('我的專屬優惠碼'), 'fm_share');
  assert.equal(route('專屬優惠碼'), 'fm_share');
  assert.equal(route('我的優惠卷'), 'cp_list');
  assert.equal(route('我的優惠券'), 'cp_list');
  assert.equal(parseLineUserText('兌換優惠券').kind, 'redeem_coupon');
  assert.equal(parseLineUserText(OFFER_REQUEST).kind, 'friend_request');
  assert.equal(route('我想問專屬優惠碼怎麼用'), null);
  const show = (state: Parameters<typeof friendOfferMessages>[0]) => JSON.stringify(friendOfferMessages(state));
  assert.match(show('guest'), /jd=fm_member/);
  assert.ok(!show('guest').includes(OFFER_REQUEST));
  assert.ok(show('member').includes(OFFER_REQUEST));
  assert.match(show('requested'), /確認參加資格/);
  assert.doesNotMatch(show('unavailable'), /jd=fm_member|收到你的申請/);
  for (const body of [show('guest'), show('member'), show('requested'), show('unavailable')]) {
    assert.doesNotMatch(body, /cp_groom|jd=rd|FURMOSA-|NT\$|已核准|分潤比例|折扣碼已生效/);
  }
});

it('limits invite actions to approved LINE OpenChat URLs', () => {
  assert.equal(clubInviteUrl(invitation), invitation);
  for (const invalid of ['', 'https://line.me.evil.test/ti/g2/code', 'https://line.me@evil.test/ti/g2/code',
    'https://line.me/R/ti/p/%40furmosa', 'http://line.me/ti/g2/code', 'https://line.me/ti/g2/code?redirect=evil',
    'https://line.me/ti/g2/', 'https://line.me/ti/g2/../x']) {
    assert.equal(clubInviteUrl(invalid), null);
  }
});

it('inviting never registers, binds, or fetches a member card, including a missing invite', () => {
  const invite = JSON.stringify(buildClubInvitation(invitation));
  assert.ok(invite.includes(invitation));
  assert.match(invite, /匠子星探社/);
  assert.doesNotMatch(invite, /fm_member|fm_bind|註冊|開戶/);
  const missing = JSON.stringify(buildClubInvitation(null));
  assert.match(missing, /shop_support/);
  assert.doesNotMatch(missing, /https:|fm_bind|註冊|開戶/);
  const legacy = JSON.stringify(buildClubInvitation(invitation, true));
  assert.match(legacy, /fm_member/);
  assert.ok(legacy.includes(invitation));
});

it('resolves typed shortcuts before checkout, registration or free text', () => {
  const route = (text: string) => memberMenuAction(parseLineUserText(text).kind);
  for (const text of ['加入匠子俱樂部', '加入匠子群', '匠子星探社', '加入 LINE 社群', '加入LINE社群', '匠子俱樂部']) assert.equal(route(text), 'fm_join');
  for (const text of ['會員中心', '啟用會員卡', '我的會員卡', '會員綁定狀態', '綁定狀態']) assert.equal(route(text), 'fm_member');
  for (const text of ['我要綁定', '申請綁定', '綁定會員', '會員綁定', '綁定方式', '綁定 0912345678']) {
    assert.equal(route(text), 'fm_bind');
  }
  assert.equal(route('協助綁定官網會員'), 'fm_bind_request');
  for (const text of ['加入會員', '購物車', '換罐計畫', '點數折價券', '加入', '匠子星探社的零食']) {
    assert.equal(route(text), null);
  }
});

it('gives existing web accounts a separate assisted path and keeps new registration on its profile return', () => {
  const options = { returnIntent: 'profile', reason: 'profile' } as const;
  const gate = JSON.stringify(buildRegisterGateMessages(undefined, {
    ...options, registerLiffUrl: 'https://liff.line.me/register-id',
  }));
  assert.match(gate, /你在匠寵官網註冊過嗎？/);
  assert.match(gate, /有或不確定，請客服協助/);
  assert.match(gate, /沒有，免費註冊/);
  assert.ok(gate.indexOf('協助綁定官網會員') < gate.indexOf('免費註冊'));
  assert.doesNotMatch(gate, /社群|俱樂部/);
  assert.match(gate, /協助綁定官網會員/);
  assert.match(gate, /return=%2Fliff%2Frefill%3Fview%3Dprofile/);
  assert.doesNotMatch(gate, /fm_join/);
  const fallback = JSON.stringify(buildRegisterGateMessages(undefined, { ...options, registerLiffUrl: null }));
  assert.match(fallback, /加入會員/);
  assert.doesNotMatch(fallback, /jar_reg/);
  const store = JSON.stringify(buildRegisterGateMessages(undefined, {
    ...options, mode: 'complete_store', registerLiffUrl: 'https://liff.line.me/register-id',
  }));
  assert.match(store, /補上合作店家/);
  assert.doesNotMatch(store, /免費註冊|協助綁定官網會員/);
});

it('points the welcome message to the membership button without prompting another registration', () => {
  for (const welcome of [
    LINE_WELCOME_TEXT,
    buildGuestWelcomeText({ showJar: false, showRegister: true }),
    buildGuestWelcomeText({ showJar: true, showRegister: true }),
  ]) {
    assert.match(welcome, /查看會員卡或綁定帳號，請點「會員中心」/);
    assert.doesNotMatch(welcome, /開戶|加入會員|免費註冊|俱樂部/);
  }
  assert.doesNotMatch(buildGuestWelcomeText({ showJar: true, showRegister: false }), /綁定帳號/);
});
