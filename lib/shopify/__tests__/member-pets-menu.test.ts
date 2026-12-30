import test from 'node:test';
import assert from 'node:assert/strict';
import { memberPetsUrl, planMemberPetsMenu } from '../member-pets-menu';

const menu = {
  id: 'm', handle: 'customer-account-main-menu', title: 'Customer account main menu',
  items: ['orders','profile'].map(path => ({
    id: path, title: path, type: 'CUSTOMER_ACCOUNT_PAGE', url: 'https://account.furmosa.com/' + path,
    resourceId: 'ref-' + path, tags: [], items: [],
  })),
};

test('preview retains existing Shopify account pages, adds one Shopify-authenticated page, never duplicates it', () => {
  const planned = planMemberPetsMenu(menu)!;
  assert.equal(planned.items.length, 3);
  assert.deepEqual(planned.items.slice(0, 2).map(i => 'resourceId' in i ? i.resourceId : null), ['ref-orders', 'ref-profile']);
  assert.ok(memberPetsUrl.endsWith('/liff/member-pets/login'));
  assert.deepEqual(planned.items[2], { title: '我的毛孩', type: 'HTTP', url: memberPetsUrl });
  const pet = { ...menu.items[0], type: 'HTTP', title: '我的毛孩', url: memberPetsUrl, id: 'pets' };
  assert.equal(planMemberPetsMenu({ ...menu, items: [...menu.items, pet] }), null);
  assert.throws(() => planMemberPetsMenu({ ...menu, items: [...menu.items, { ...pet, url: 'wrong' }] }));
  assert.throws(() => planMemberPetsMenu({ ...menu, handle: 'main-menu' }));
  assert.throws(() => planMemberPetsMenu({ ...menu, items: [{ ...menu.items[0], items: [{ id: 'sub' }] }] }));
});
