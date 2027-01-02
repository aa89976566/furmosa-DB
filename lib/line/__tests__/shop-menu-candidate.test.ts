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
  // v6c approved order: the large chicken hero, then the five footer destinations.
  assert.deepEqual(menu.areas.slice(3).map(a => a.action), [
    { type: 'postback', data: 'jd=shop_category&category=chicken', displayText: '雞霸專區' },
    { type: 'postback', data: 'jd=shop_weekly', displayText: '本週優惠' },
    { type: 'postback', data: 'jd=shop_category&category=budget', displayText: '百元商品' },
    { type: 'postback', data: 'jd=shop_category&category=group_buy', displayText: '團購專區' },
    { type: 'postback', data: 'jd=shop_home', displayText: '找商品' },
    { type: 'postback', data: 'jd=shop_cart', displayText: '購物車' },
  ]);
});

test('each menu pixel belongs to exactly one hit region, including corners and seams', () => {
  assertMenuCoverage(menu, [
    [0, 0, 833, 342], [833, 0, 834, 342], [1667, 0, 833, 342],
    [0, 342, 2500, 803],
    [0, 1145, 500, 541], [500, 1145, 500, 541], [1000, 1145, 500, 541],
    [1500, 1145, 500, 541], [2000, 1145, 500, 541],
  ]);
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

// v10b: retain every v6c action/geometry and add matching service tabs.
// This extra import is appended to preserve the original header bytes.
import { createHash } from 'node:crypto';

function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

function assertMenuCoverage(value: Menu, expected: number[][], inertMemberTab = false) {
  const { width, height } = value.size;
  assert.deepEqual(value.size, { width: 2500, height: 1686 });
  assert.deepEqual(value.areas.map(({ bounds: b }) => [b.x, b.y, b.width, b.height]), expected);
  // Half-open integer bounds; the exact full-pixel mask proves no gaps or overlaps.
  const mask = new Uint8Array(width * height);
  for (const [i, { bounds: b }] of value.areas.entries()) {
    assert.ok([b.x, b.y, b.width, b.height].every(Number.isInteger));
    assert.ok(b.x >= 0 && b.y >= 0 && b.width > 0 && b.height > 0);
    assert.ok(b.x + b.width <= width && b.y + b.height <= height);
    for (let y = b.y; y < b.y + b.height; y++) {
      for (let x = b.x; x < b.x + b.width; x++) {
        assert.equal(mask[y * width + x], 0);
        mask[y * width + x] = i + 1;
      }
    }
  }
  const inert = (x: number, y: number) => inertMemberTab && x >= 833 && x < 1667 && y >= 0 && y < 342;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) assert.equal(mask[y * width + x] > 0, !inert(x,y));
  const hit = (x: number, y: number) => x < 0 || y < 0 || x >= width || y >= height ? 0 : mask[y * width + x];
  for (const [i, { bounds: b }] of value.areas.entries()) {
    const region = i + 1;
    for (const [x, y] of [
      [b.x, b.y], [b.x + b.width - 1, b.y], [b.x, b.y + b.height - 1],
      [b.x + b.width - 1, b.y + b.height - 1], [b.x + Math.floor(b.width / 2), b.y + Math.floor(b.height / 2)],
    ]) assert.equal(hit(x, y), region);
    // Every pixel on both sides of every boundary, including the outer canvas.
    for (let x = b.x; x < b.x + b.width; x++) {
      assert.equal(hit(x, b.y), region);
      assert.equal(hit(x, b.y + b.height - 1), region);
      for (const y of [b.y - 1, b.y + b.height]) {
        assert.notEqual(hit(x, y), region);
        assert.equal(hit(x, y) > 0, y >= 0 && y < height && !inert(x,y));
      }
    }
    for (let y = b.y; y < b.y + b.height; y++) {
      assert.equal(hit(b.x, y), region);
      assert.equal(hit(b.x + b.width - 1, y), region);
      for (const x of [b.x - 1, b.x + b.width]) {
        assert.notEqual(hit(x, y), region);
        assert.equal(hit(x, y) > 0, x >= 0 && x < width && !inert(x,y));
      }
    }
  }
}

test('find-products home retains an actual in-card gifts and custom products action', () => {
  function collectActions(value: unknown): unknown[] {
    if (Array.isArray(value)) return value.flatMap(collectActions);
    if (!value || typeof value !== 'object') return [];
    const record = value as Record<string, unknown>;
    return [ ...(record.action ? [record.action] : []), ...Object.entries(record).filter(([key]) => key !== 'action').flatMap(([, v]) => collectActions(v)) ];
  }
  for (const availableGroups of [true, false]) {
    const flex = buildShopHomeMessages(availableGroups).find(message => message.type === 'flex');
    assert.ok(flex);
    const actions = collectActions(flex.contents);
    const gift = actions.find(action => {
      const a = action as Record<string, unknown>;
      return a.type === 'postback' && a.data === 'jd=shop_category&category=gifts_custom';
    });
    assert.deepEqual(gift, { type: 'postback', label: '送禮與訂製', data: 'jd=shop_category&category=gifts_custom', displayText: '送禮與訂製' });
  }
});

const v10Digests = [
  { name: 'shop', json: '9ace2b105e9888849f70892128a0de78b30a7a5b1bfdee894e34c76e0bbf1e10', jpg: 'b17741501a02187f430a55a89a7cfd5fd46d9c133883dd8f4e4e1ea58ece8a09', oldJson: '59e11b8f19ec39c965cb4e1892bb8aaa7b7c3f100c0c2edcb6cdaa4db329e299', oldJpg: '3498fd28baca8fac0aa6fc7091b4f8f8b8a2cb03f85069a1fba6c36b20bafe21' },
  { name: 'club', json: '3ca5261a05a85406c2770de452797f52ffbd26c13877d7fe273e8875aa56b678', jpg: 'f223c3cba9d53cb8eafd37c134aba27d8462677c80c8d64d62ae051c3e9f6e57', oldJson: '91b4709bec250dc27835455554062c5fede3c4eccfc56ce49d6b2081340a5cea', oldJpg: '65f18220901548575dfea770d8534aa33c717722217318dc3eab74946ab515a8' },
  { name: 'member', json: '96a9326b1a6969cdbb51e1b35e06955347fbf4d8e6289f233a897e1c461848a3', jpg: 'f223c3cba9d53cb8eafd37c134aba27d8462677c80c8d64d62ae051c3e9f6e57', oldJson: 'c7682d70756e63adf499ba644b4c1c0c33ac8648723ba906ed9c69c489034d8a', oldJpg: '3766a31e72ca47be90410cbf43be9fbbd440e45325d4250a2e37df871285d513' },
  { name: 'refill', json: '81e6dcb406ac4d74b4c265196237ebec3282e806b929c17c82a3074217ab91ed', jpg: '72d6a6c30fc875dbe2109053909ded3fa09bc0e8ab3f493a3273dae64a54e810', oldJson: '81e6dcb406ac4d74b4c265196237ebec3282e806b929c17c82a3074217ab91ed', oldJpg: '74bde1335eefd5244b922b00f72633e062e9591441978797e2dae4b8ab50b436' },
];

test('four dated candidate JSON/JPEG files have exact v11-C8 digests; eight original official files unchanged', () => {
  for (const v of v10Digests) {
    assert.equal(sha256(read('line-menu-20261226-candidate/' + v.name + '.json')), v.json);
    assert.equal(sha256(read('line-menu-20261226-candidate/' + v.name + '.jpg')), v.jpg);
    assert.equal(sha256(read('line-menu-20261214/' + v.name + '.json')), v.oldJson);
    assert.equal(sha256(read('line-menu-20261214/' + v.name + '.jpg')), v.oldJpg);
  }
  assert.equal(sha256(read('line-menu-20261226-candidate/hit-bounds.png')), 'a0555052dc09dfa1af73b44269c1822bdb1482feda68b3e9bf5e8ac890a58ad8');
});

test('club/member remove only duplicate active tab, keep exact other actions; refill original bytes', () => {
  for (const item of [
    { name: 'club', bounds: [[0,0,833,342],[1667,0,833,342],[0,342,2500,389],[0,731,1250,359],[1250,731,1250,359],[0,1090,1250,359],[1250,1090,1250,359],[0,1449,2500,237]] },
    { name: 'member', bounds: [[0,0,833,342],[1667,0,833,342],[0,342,2500,389],[0,731,1250,359],[1250,731,1250,359],[0,1090,1250,359],[1250,1090,1250,359],[0,1449,2500,237]] },
    { name: 'refill', bounds: [[0,0,833,342],[833,0,834,342],[1667,0,833,342],[0,342,833,660],[833,342,834,660],[1667,342,833,660],[0,1002,1250,684],[1250,1002,1250,684]] },
  ]) {
    const candidateBytes = read('line-menu-20261226-candidate/' + item.name + '.json');
    const officialBytes = read('line-menu-20261214/' + item.name + '.json');
    const memberTab = item.name !== 'refill';
    if (!memberTab) assert.deepEqual(candidateBytes, officialBytes);
    const value = JSON.parse(candidateBytes.toString('utf8')) as Menu;
    const official = JSON.parse(officialBytes.toString('utf8')) as Menu;
    if (memberTab) {
      assert.deepEqual(official.areas[1].bounds, {x:833,y:0,width:834,height:342});
      assert.equal(official.areas[1].action.data, 'jd=fm_card');
      const expected = JSON.parse(JSON.stringify(official)) as Menu;
      expected.areas.splice(1, 1);
      assert.equal(expected.areas[2].action.data, 'jd=fm_card');
      Object.assign(expected.areas[2].action, {displayText: '會員資料'});
      assert.deepEqual(value, expected);
      assert.equal(value.areas.filter(a => a.action.data === 'jd=fm_card').length, 1);
    } else assert.deepEqual(value, official);
    assertMenuCoverage(value, item.bounds, memberTab);
  }
});

test('all four candidate JPEGs have approved dimensions and size, no private APP1/APP13 metadata', () => {
  for (const { name } of v10Digests) {
    const bytes = read('line-menu-20261226-candidate/' + name + '.jpg');
    assert.ok(bytes.length > 0 && bytes.length <= 1_000_000);
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    let dimensions: number[] | undefined;
    let sawScan = false;
    for (let i = 2; i + 4 < bytes.length;) {
      assert.equal(bytes[i], 255);
      const marker = bytes[i + 1];
      // EXIF/GPS/XMP are APP1; IPTC is APP13. Neither may be in the header.
      assert.notEqual(marker, 0xe1);
      assert.notEqual(marker, 0xed);
      assert.notEqual(marker, 0xfe); // no JPEG comment
      const length = bytes.readUInt16BE(i + 2);
      assert.ok(length >= 2 && i + 2 + length <= bytes.length);
      if ([0xc0, 0xc1, 0xc2].includes(marker)) dimensions = [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5), bytes[i + 9]];
      if (marker === 0xda) { sawScan = true; break; }
      i += length + 2;
    }
    assert.deepEqual(dimensions, [2500, 1686, 3]);
    assert.ok(sawScan, 'JPEG has scan data');
  }
});

test('same membership picture independent of LINE link state; remaining 33 regions + exact two inert tabs', () => {
  assert.deepEqual(read('line-menu-20261226-candidate/club.jpg'), read('line-menu-20261226-candidate/member.jpg'));
  const counts = ['shop','club','member','refill'].map(name => (JSON.parse(read('line-menu-20261226-candidate/' + name + '.json').toString('utf8')) as Menu).areas.length);
  assert.deepEqual(counts, [9,8,8,8]);
  assert.equal(counts.reduce((a,b)=>a+b,0),33);
});
