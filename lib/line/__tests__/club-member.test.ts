import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseLineUserText } from '../parse-message';
import { buildRegisterGateMessages, buildClubInvitation } from '../flex-hubs';
import { clubInviteUrl } from '../brand-links';
import { memberMenuAction } from '../menu-tabs';

const invitation = 'https://line.me/ti/g2/test_only-abcdefgh?utm_source=invitation&utm_medium=link_copy&utm_campaign=default';

it('keeps the club and member card visible and separate in both menu states', () => {
  for (const name of ['club', 'member']) {
    const menu = JSON.parse(readFileSync(new URL(
      '../../../scripts/line-menu-20261214/' + name + '.json', import.meta.url,
    ), 'utf8'));
    const at = (x: number, y: number) => menu.areas.filter(({ bounds: b }: {
      bounds: { x: number; y: number; width: number; height: number };
    }) => x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height);
    assert.equal(menu.name, 'fm-20261214-' + name);
    assert.equal(menu.areas.length, 10);
    for (const x of [0, 625, 1249, 1250, 1875, 2499]) {
      for (const y of [0, 341, 342, 730, 731, 1089, 1090, 1448, 1449, 1685]) {
        assert.equal(at(x, y).length, 1);
      }
    }
    assert.equal(at(625, 530)[0].action.data, 'jd=fm_join');
    assert.equal(at(1875, 530)[0].action.data, 'jd=fm_member');
    assert.equal(at(625, 900)[0].action.uri, 'https://furmosa.com/account/orders');
    assert.equal(at(1875, 900)[0].action.data, 'jd=cp_list');
    assert.equal(at(625, 1200)[0].action.data, 'jd=fm_events');
    assert.equal(at(1875, 1200)[0].action.data, 'jd=fm_signup');
    assert.equal(at(1200, 1600)[0].action.data, 'jd=shop_support');
    assert.doesNotMatch(JSON.stringify(menu), /line\.me\/ti\/g2|jd=fm_card/);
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
  for (const text of ['加入匠子俱樂部', '加入匠子群', '匠子星探社']) assert.equal(route(text), 'fm_join');
  for (const text of ['會員中心', '我的會員卡', '會員綁定狀態', '綁定狀態']) assert.equal(route(text), 'fm_member');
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
  assert.match(gate, /免費註冊/);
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
