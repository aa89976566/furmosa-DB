import assert from 'node:assert/strict';
import { it } from 'node:test';
import { previewWeeklyLine, type WeeklySnapshot, type WeeklyCartCheck } from '../weekly-native';
import { approved, start, week, photo } from './weekly-fixture';

const cart = { variantId: '51', quantityInCart: 0, existingLine: null, sellableUnits: 3, compatible: true, alreadyProcessed: false };
const snapshot = approved();
const home = 'jd=shop_weekly';
function send(value: string, data: WeeklySnapshot | null = snapshot, now = start, check: WeeklyCartCheck = cart) {
  return previewWeeklyLine({ type: 'postback', value }, data, now, check);
}
function native(out: ReturnType<typeof send>) {
  assert.equal(out.kind, 'reply');
  assert.equal(out.message.type, 'flex');
  const json = JSON.stringify(out.message);
  assert.doesNotMatch(json, /"uri"|internal-only|hidden|unitCost|floor|discountId|cost|原價加入/);
  assert.match(json, /jd=shop_browse/);
  assert.match(json, /jd=shop_cart/);
  return json;
}
function action(json: string, name: string) {
  const data = [...json.matchAll(/"data":"([^"]+)"/g)].map(m => m[1]).find(s => s.startsWith('jd=' + name + '&'));
  assert.ok(data && data.length <= 300);
  return data;
}
const list = native(send(home));
const add = action(list, 'weekly_add');
it('rich menu, exact text and category quick reply render the same native carousel', () => {
  assert.equal(native(send('jd=shop_category&category=weekly')), list);
  assert.equal(native(previewWeeklyLine({ type:'text', value:' 本週優惠 ' }, snapshot, start)), list);
  assert.match(list, /carousel/);
  assert.match(list, /#FFD54A/);
});
it('photo opens native details with exact image, pack, minor units and Taipei exclusive end', () => {
  const detail = native(send(action(list, 'weekly_detail')));
  for (const value of [photo, '商品詳情', '模擬商品', '1 包', 'NT$125', 'NT$112.50', '2026-12-21 09:00 前有效']) {
    assert.ok(detail.includes(value));
  }
  assert.equal(action(detail, 'weekly_add'), add);
});
it('returns only a fresh server quote with exact minor units and no side effects', () => {
  assert.deepEqual(send(add), { kind:'quote', revision:snapshot[2]!.revision, variantId:'51', productId:'5',
    expiresAt:start+week, currency:'TWD', unitMinor:11250, quantityAfter:1 });
  assert.equal(cart.quantityInCart, 0);
});
it('legacy original-price add and changed price require a new action before a quote', () => {
  const next = approved(130);
  for (const value of [add, 'jd=shop_add&variant=51&category=weekly']) {
    const changed = native(send(value, next));
    assert.match(changed, /確認新優惠並加入/);
    assert.ok(changed.includes('NT$117'));
    const fresh = send(action(changed, 'weekly_add'), next);
    assert.equal(fresh.kind, 'quote');
    assert.equal(fresh.unitMinor, 11700);
  }
});
it('rejects stale approvals, unknown snapshots, expired and withdrawn discounts without a fallback add', () => {
  const revoked = approved();
  revoked[2]!.status = 'revoked';
  const inactive = approved();
  inactive[3]!.status = 'inactive';
  const blocked = approved();
  blocked[1] = ['5'];
  const missing = approved();
  missing[2] = null;
  for (const out of [send(home, null), send(add, revoked), send(add, inactive), send(add, blocked),
    send(add, missing), send(add, snapshot, start+week), send(add, snapshot, start-1)]) {
    assert.doesNotMatch(native(out), /weekly_add|模擬商品/);
  }
});
it('the same IDs and price in a later week still require confirmation', () => {
  assert.equal(send(add, snapshot, start+week-1).kind, 'quote');
  assert.match(native(send(add, approved(125, start+week), start+week)), /確認新優惠/);
});
it('typed action data, duplicated keys, forged prices or wrong IDs cannot quote', () => {
  native(previewWeeklyLine({type:'text',value:add}, snapshot, start, cart));
  for (const value of [add+'&price=1',add+'&variant=51',add.replace('product=5','product=7'),
    add.replace('variant=51','variant=52'),add.replace('rev=', 'rev=0')]) native(send(value));
});
it('a missing cart, replay, unconfirmed stacking or insufficient shared or Shopify stock stops the quote', () => {
  native(previewWeeklyLine({type:'postback',value:add}, snapshot, start));
  for (const patch of [{alreadyProcessed:true},{compatible:false},{variantId:'52'},{quantityInCart:-1},
    {quantityInCart:1.5},{sellableUnits:0},{quantityInCart:3,sellableUnits:100,existingLine:{revision:snapshot[2]!.revision,unitMinor:11250}}]) {
    native(send(add, snapshot, start, {...cart,...patch}));
  }
});

it('only combines existing units when the price and campaign revision both match', () => {
  const valid = { revision: snapshot[2]!.revision, unitMinor: 11250 };
  for (const existingLine of [null, {...valid,revision:'old'}, {...valid,unitMinor:12500}]) {
    native(send(add, snapshot, start, {...cart,quantityInCart:1,existingLine}));
  }
  const next = send(add, snapshot, start, {...cart,quantityInCart:1,existingLine:valid});
  assert.equal(next.kind, 'quote');
  assert.equal(next.quantityAfter, 2);
});
