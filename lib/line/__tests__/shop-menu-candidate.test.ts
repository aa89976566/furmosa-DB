import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildShopHomeMessages } from '../shop-flex';

type Area = {
  bounds: { x: number; y: number; width: number; height: number };
  action: { type: string; data?: string };
};
type Menu = { size: { width: number; height: number }; areas: Area[] };
const read = (file: string) => readFileSync(new URL('../../../scripts/' + file, import.meta.url));
const menu = JSON.parse(read('line-menu-20261226-candidate/shop.json').toString('utf8')) as Menu;
const original = JSON.parse(read('line-menu-20261214/shop.json').toString('utf8')) as Menu;

test('dated candidate preserves the original three tabs and exact six menu destinations', () => {
  assert.deepEqual(menu.size, { width: 2500, height: 1686 });
  assert.equal(menu.areas.length, 9);
  assert.deepEqual(menu.areas.slice(0, 3), original.areas.slice(0, 3));
  assert.deepEqual(menu.areas.slice(3).map(a => [a.action.type, a.action.data]), [
    ['postback', 'jd=shop_category&category=chicken'],
    ['postback', 'jd=shop_weekly'],
    ['postback', 'jd=shop_category&category=group_buy'],
    ['postback', 'jd=shop_home'],
    ['postback', 'jd=shop_category&category=gifts_custom'],
    ['postback', 'jd=shop_cart'],
  ]);
});

test('each menu pixel belongs to exactly one hit region, including corners and seams', () => {
  const edgesX = [0, 833, 1667, 2500];
  const edgesY = [0, 342, 1002, 1686];
  const hit = (x: number, y: number) => menu.areas.map((a, i) => ({ a, i })).filter(({ a: { bounds: b } }) =>
    x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height).map(({ i }) => i);
  for (let i = 0; i < menu.areas.length; i++) {
    const row = Math.floor(i / 3), col = i % 3;
    const b = menu.areas[i].bounds;
    assert.deepEqual(b, { x: edgesX[col], y: edgesY[row], width: edgesX[col + 1] - edgesX[col], height: edgesY[row + 1] - edgesY[row] });
    for (const [x, y] of [[b.x, b.y], [b.x + b.width - 1, b.y], [b.x, b.y + b.height - 1],
      [b.x + b.width - 1, b.y + b.height - 1], [b.x + Math.floor(b.width / 2), b.y + Math.floor(b.height / 2)]]) {
      assert.deepEqual(hit(x, y), [i]);
    }
  }
  for (const y of [0, 341, 342, 1001, 1002, 1685]) {
    for (const x of [0, 832, 833, 1666, 1667, 2499]) assert.equal(hit(x, y).length, 1);
  }
  assert.equal(menu.areas.reduce((sum, a) => sum + a.bounds.width * a.bounds.height, 0), 2500 * 1686);
});

test('actual candidate is a JPEG within the rich menu image dimensions and size', () => {
  const bytes = read('line-menu-20261226-candidate/shop.jpg');
  assert.ok(bytes.length > 0 && bytes.length <= 1_000_000);
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  let dimensions: number[] | undefined;
  for (let i = 2; i + 8 < bytes.length;) {
    assert.equal(bytes[i], 255);
    const marker = bytes[i + 1];
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      dimensions = [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)];
      break;
    }
    const length = bytes.readUInt16BE(i + 2);
    assert.ok(length >= 2 && i + length + 2 <= bytes.length);
    i += length + 2;
  }
  assert.deepEqual(dimensions, [menu.size.width, menu.size.height]);
});

test('find-products home renders search, all items, budget, and charity in the main Flex body', () => {
  for (const availableGroups of [true, false]) {
    const messages = buildShopHomeMessages(availableGroups);
    const flex = messages.find(message => message.type === 'flex');
    assert.ok(flex);
    // Inspect the actual in-card contents rather than only transient quick replies.
    const raw = JSON.stringify(flex.contents);
    for (const target of ['jd=shop_search', 'jd=shop_category&category=all', 'jd=shop_category&category=budget', '/collections/charity-selection']) {
      assert.ok(raw.includes(target), target);
    }
  }
});
