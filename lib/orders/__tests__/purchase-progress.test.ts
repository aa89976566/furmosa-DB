import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { lineKey, nextStage, progress, purchaseAccess, purchaseInfo, purchaseInquiry, stage } from '../purchase-progress';
import { describePurchaseRule, withPurchaseRule } from '../../inventory/purchase-rule';

const vendor = { name: '供應商', status: 'active', notes: '貨源：https://example.org/catalog' };
const tier = { id: 'A', variantName: '十支', shopifySku: 'DUCK-10', status: 'active', cost: 250, unit: '隻', unitQty: 10, weightGrams: null };
const product = { notes: '貨源連結：https://example.org/item', vendor, priceTiers: [tier] };
it('uses the exact tier cost and direct URL', () => {
  const info = purchaseInfo(product, 'A');
  assert.equal(info.cost, 250);
  assert.equal(info.url, 'https://example.org/item');
  assert.match(info.spec, /10隻/);
});
it('does not silently treat vendor contacts as product links', () => {
  const info = purchaseInfo({ ...product, notes: '貨源：javascript:bad' }, 'A');
  assert.equal(info.url, null);
  assert.equal(info.contact, 'https://example.org/catalog');
  assert.equal(info.missingSource, true);
});
it('legacy lines without tier and archived tiers never inherit costs', () => {
  assert.equal(purchaseInfo(product, null).cost, null);
  assert.equal(purchaseInfo(product, 'B').cost, null);
  for (const patch of [{status:'archived'}, {cost:0}, {cost:null}]) {
    assert.equal(purchaseInfo({...product, priceTiers:[{...tier,...patch}]}, 'A').cost, null);
  }
});
it('keeps missing supplier visible without hiding a direct link', () => {
  const info = purchaseInfo({...product, vendor:null}, 'A');
  assert.equal(info.vendor, '供應商待確認');
  assert.ok(info.url);
});
it('rejects stale duplicate clicks and invalid jumps', () => {
  assert.equal(nextStage(null, '', 'received'), undefined);
  assert.equal(nextStage(null, '', 'needed'), 'needed');
  assert.equal(nextStage({id:'1',newStatus:'needed'}, '', 'bought'), undefined);
  assert.equal(nextStage({id:'1',newStatus:'needed'}, '1', 'bought'), 'bought');
  assert.equal(nextStage({id:'2',newStatus:'bought'}, '2', 'received'), 'received');
  assert.equal(nextStage(null, '', 'skip'), 'skip');
});
it('does not reuse progress after quantity or tier changes', () => {
  const item = {id:'line',productId:'p',variantKey:'a',quantity:1};
  assert.equal(lineKey(item), lineKey({...item}));
  assert.notEqual(lineKey(item), lineKey({...item,quantity:2}));
  assert.notEqual(lineKey(item), lineKey({...item,variantKey:'b'}));
});
it('restricts progress to HQ roles and keeps the manager distinction', () => {
  assert.equal(purchaseAccess('admin'), 'manager');
  for (const role of ['warehouse', 'inventory_reviewer']) assert.equal(purchaseAccess(role), 'operator');
  for (const role of [undefined, null, '', 'sales', 'Admin']) assert.equal(purchaseAccess(role), null);
});
it('keeps LINE as a contact only and separates it from an item URL', () => {
  const notes = '貨源連結：https://lin.ee/sample';
  const line = purchaseInfo({ ...product, notes }, 'A');
  assert.equal(line.isLine, true);
  assert.equal(line.url, null);
  assert.equal(line.contact, 'https://lin.ee/sample');
  const both = purchaseInfo({ ...product, vendor: { ...vendor, notes } }, 'A');
  assert.equal(both.isLine, true);
  assert.equal(both.url, 'https://example.org/item');
  assert.equal(both.contact, 'https://lin.ee/sample');
  assert.equal(purchaseInfo({ ...product, vendor: { ...vendor, status: 'archived' } }, 'A').contact, null);
  assert.equal(purchaseInfo({ ...product, priceTiers: [{ ...tier, cost: undefined }] }, 'A').cost, null);
});
it('keeps the existing order flow and allows stock replenishment or skipping', () => {
  for (const mode of ['unknown', 'stock', 'order'] as const) {
    assert.equal(nextStage(null, '', 'needed', mode), 'needed');
    assert.equal(nextStage(null, '', 'skip', mode), 'skip');
    assert.equal(nextStage(null, '', 'notified', mode), undefined);
    assert.equal(nextStage(null, '', 'making', mode), undefined);
    assert.equal(progress(mode, 'received').closed, true);
    assert.equal(progress(mode, 'skip').closed, true);
  }
  assert.equal(progress('stock', 'check').actions[0].value, 'skip');
  assert.equal(stage('constructor'), 'check');
});
it('gives direct shipping and production separate reversible sequences with no skipped steps', () => {
  for (const [mode, first, last] of [['direct', 'notified', 'dispatched'], ['make', 'making', 'made']] as const) {
    assert.equal(nextStage(null, '', first, mode), first);
    for (const bad of [last, 'received', 'needed', 'skip', 'shipped']) {
      assert.equal(nextStage(null, '', bad, mode), undefined);
    }
    const active = { id: '1', newStatus: first };
    assert.equal(nextStage(active, '1', last, mode), last);
    assert.equal(nextStage(active, '0', last, mode), undefined);
    assert.equal(nextStage(active, '1', 'check', mode), 'check');
    assert.equal(nextStage({ id: '2', newStatus: last }, '2', first, mode), first);
    assert.equal(progress(mode, first).closed, false);
    assert.equal(progress(mode, last).closed, true);
  }
});
it('reopens incompatible history for review without silently moving to a new workflow', () => {
  const old = { id: '1', newStatus: 'received' };
  assert.equal(progress('direct', 'received').changed, true);
  assert.equal(progress('direct', 'received').closed, false);
  assert.equal(nextStage(old, '1', 'notified', 'direct'), undefined);
  assert.equal(nextStage(old, '1', 'check', 'direct'), 'check');
  assert.equal(nextStage({ id: '2', newStatus: 'notified' }, '2', 'made', 'make'), undefined);
});

const inquiryItem = {
  productName: '柳葉魚凍乾', quantity: 2, unit: '包', notes: '內部資料',
  orderId: 'private-id', orderNumber: '#987654', customerName: '範例顧客',
};

it('keeps product-specific incoming units distinct from sales packs and private notes', () => {
  const supplier = { ...vendor, name: 'Nibo' };
  const fishTier = { ...tier, variantName: '小包裝', shopifySku: 'FISH-40', weightGrams: 40 };
  const gram = { unit: 'g', minimum: 1000, step: null, packGrams: null };
  const pack = { unit: '包', minimum: 5, step: 2, packGrams: 60 };
  const carton = { unit: '箱', minimum: 1, step: 1, packGrams: null, contents: { unit: '袋', quantity: 12 } };
  for (const rule of [gram, pack, carton]) {
    const notes = withPurchaseRule('[HQ訂貨提醒] 主倉餘量 123 克', rule);
    const info = purchaseInfo({ notes, vendor: supplier, priceTiers: [fishTier] }, 'A');
    assert.match(info.spec, /40 g/);
    assert.equal(info.purchaseSpec, describePurchaseRule(rule));
    const message = purchaseInquiry('order', inquiryItem, info);
    assert.ok(message);
    assert.ok(message.includes(describePurchaseRule(rule)));
    assert.match(message, /僅詢貨/);
    assert.match(message, /最低訂購量和最快出貨日/);
    assert.doesNotMatch(message, /2 份|小包裝|FISH-40|40 g|內部資料|範例顧客|private-id|#987654|250|123|主倉/);
    assert.equal(purchaseInquiry('stock', { ...inquiryItem, quantity: 9 }, info), message);
  }
  const legacy = purchaseInfo({ ...product, vendor: supplier }, 'A');
  assert.equal(legacy.purchaseSpec, null);
  const malformed = purchaseInfo({ ...product, vendor: supplier, notes: '[HQ進貨] g invalid' }, 'A');
  assert.equal(malformed.invalidRule, true);
  assert.equal(purchaseInquiry('order', inquiryItem, malformed), null);
});

it('permits inquiries only while checking or preparing an unplaced purchase', () => {
  for (const mode of ['stock', 'order', 'unknown'] as const) {
    for (const state of ['check', 'needed'] as const) assert.equal(progress(mode, state).canInquire, true);
    for (const state of ['bought', 'received', 'skip', 'notified'] as const) assert.equal(progress(mode, state).canInquire, false);
  }
  assert.equal(progress('direct', 'check').canInquire, true);
  for (const state of ['notified', 'dispatched', 'needed'] as const) assert.equal(progress('direct', state).canInquire, false);
  assert.equal(progress('make', 'check').canInquire, false);
});

it('allows named LINE suppliers without a link and copies only item, exact spec and quantity', () => {
  const fishTier = { ...tier, variantName: '小包裝', shopifySku: 'FISH-40', weightGrams: 40 };
  const info = purchaseInfo({ ...product, notes: '貨源：LINE\n[HQ訂貨提醒] 機密備註', priceTiers: [fishTier] }, 'A');
  assert.equal(info.byLine, true);
  assert.equal(info.lineReady, true);
  assert.equal(info.isLine, false, 'a vendor webpage is not a LINE contact');
  assert.equal(info.url, null);
  assert.equal(purchaseInquiry('order', inquiryItem, info), [
    '您好，想詢問以下商品：',
    '品名：柳葉魚凍乾',
    '規格：小包裝 · FISH-40 · 40 g',
    '數量：2 份（按上述規格）',
    '請問目前有貨嗎？最快何時可以出貨？謝謝！',
  ].join('\n'));
});

it('requires a confirmed LINE channel and destination, excludes made-to-order goods and never guesses a tier', () => {
  const textOnly = { ...product, notes: '貨源：LINE' };
  for (const inactive of [null, { ...vendor, status: 'inactive' }]) {
    const info = purchaseInfo({ ...textOnly, vendor: inactive }, 'A');
    assert.equal(info.byLine, true);
    assert.equal(info.lineReady, false);
    assert.equal(purchaseInquiry('direct', inquiryItem, info), null);
  }
  assert.equal(purchaseInquiry('order', inquiryItem, purchaseInfo(product, 'A')), null);
  const line = purchaseInfo({ ...product, notes: '貨源：https://lin.ee/sample', vendor: null }, null);
  assert.equal(purchaseInquiry('make', inquiryItem, line), null);
  assert.equal(purchaseInquiry('stock', { ...inquiryItem, quantity: 0 }, line), null);
  const inquiry = purchaseInquiry('direct', { ...inquiryItem, unit: null }, line);
  assert.ok(inquiry);
  assert.match(inquiry, /規格待核對/);
  assert.match(inquiry, /數量：2 份（按上述規格）\n/);
  assert.doesNotMatch(inquiry, /DUCK-10|十支|lin\.ee/);
});

it('respects a LINE supplier even with an item page and honors a product web override', () => {
  const source = { ...product, vendor: { ...vendor, name: 'Nibo' } };
  const info = purchaseInfo(source, 'A');
  assert.equal(info.url, 'https://example.org/item');
  assert.equal(info.isLine, false);
  assert.ok(purchaseInquiry('stock', inquiryItem, info));
  const web = purchaseInfo({ ...source, notes: '[HQ叫貨] web\n' + source.notes }, 'A');
  assert.equal(purchaseInquiry('order', inquiryItem, web), null);
});

it('copies only on demand and shows a selectable fallback if clipboard access is denied', async () => {
  const load = createRequire(import.meta.url);
  const { JSDOM } = load('jsdom');
  const dom = new JSDOM('<div id="root"></div>');
  const React = load('react');
  const globals = { React, IS_REACT_ACT_ENVIRONMENT: true, window: dom.window,
    document: dom.window.document, navigator: dom.window.navigator };
  const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const copied: string[] = [];
  let denied = true;
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (value: string) => {
    if (denied) throw new Error('denied');
    copied.push(value);
  } } });
  const { CopyPurchase } = load('../../../components/orders/copy-purchase');
  const root = load('react-dom/client').createRoot(document.getElementById('root'));
  const text = '品名：測試商品\n數量：2包';
  try {
    await React.act(async () => root.render(React.createElement(CopyPurchase, { text })));
    const button = document.querySelector('button')!;
    assert.equal(button.textContent, '複製叫貨內容');
    assert.equal(button.type, 'button');
    assert.deepEqual(copied, []);
    await React.act(async () => button.click());
    const field = document.querySelector('textarea')!;
    assert.equal(field.readOnly, true);
    assert.equal(field.value, text);
    field.focus();
    assert.equal(field.selectionEnd - field.selectionStart, text.length);
    denied = false;
    await React.act(async () => button.click());
    assert.deepEqual(copied, [text]);
    assert.equal(document.querySelector('textarea'), null);
    assert.match(document.querySelector('[role="status"]')!.textContent!, /已複製/);

    // Hide the copy action as soon as the server confirms the change, even while
    // the surrounding page still carries its old props.
    const { PurchaseButtons } = load('../../../components/orders/purchase-buttons');
    const action = (name: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent === name);
    for (const [mode, before, after, label] of [
      ['order', 'needed', 'bought', '標記已採購'],
      ['direct', 'check', 'notified', '標記已通知廠商'],
    ] as const) {
      await React.act(async () => root.render(React.createElement(PurchaseButtons, {
        key: mode, initial: { ...progress(mode, before), revision: '' }, orderId: 'order',
        inquiry: text, saveAction: async () => ({ ...progress(mode, after), revision: 'new' }),
      })));
      assert.ok(action('複製叫貨內容'));
      await React.act(async () => action(label)!.click());
      assert.equal(action('複製叫貨內容'), undefined);
      assert.deepEqual(copied, [text]);
    }
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

it('accepts LINE ordering without inventing a URL or overriding product links', () => {
  const supplier = { ...vendor, notes: '備註\n貨源：LINE' };
  const item = { ...product, vendor: supplier, notes: null };
  const info = purchaseInfo(item, 'A');
  assert.equal(info.isLine, true);
  assert.equal(info.missingSource, false);
  assert.equal(info.contact, null);
  assert.equal(info.url, null);
  assert.equal(purchaseInfo({ ...product, vendor: supplier }, 'A').isLine, false);
  assert.equal(purchaseInfo({ ...item, vendor: { ...supplier, status: 'inactive' } }, 'A').missingSource, true);
});

it('keeps a supplier LINE contact when a product specifies LINE', () => {
  const info = purchaseInfo({ ...product, notes: '貨源：LINE',
    vendor: { ...vendor, notes: '貨源：https://lin.ee/example' } }, 'A');
  assert.equal(info.contact, 'https://lin.ee/example');
  assert.equal(info.missingSource, false);
});

it('counts ordered packs separately from grams or pieces inside each variant', () => {
  const ask = (unit: string, quantity: number, unitQty: number, weightGrams: number | null) =>
    purchaseInquiry('order', { productName: '凍乾', unit, quantity }, purchaseInfo({
      ...product, notes: '貨源：LINE', priceTiers: [{ ...tier, variantName: null, shopifySku: null, unit, unitQty, weightGrams }],
    }, 'A')) ?? '';
  assert.match(ask('g', 2, 1, 50), /規格：50 g\n數量：2 份/);
  assert.match(ask('支', 1, 5, null), /規格：5支\n數量：1 份/);
});

it('廠商訂貨表能補足叫貨管道，僅有寄貨明細不能當作訂貨表', () => {
  const url = 'https://docs.google.com/spreadsheets/d/demoVendor/edit';
  const vendorSheet = (notes: string, status = 'active') => purchaseInfo({
    ...product, notes: null, vendor: { id: 'v1', name: '測試廠商', notes, status },
  }, 'A');
  const notes = '[HQ訂貨表] ' + url + '#gid=1\n[HQ寄貨明細表] ' + url + '#gid=2';
  const info = vendorSheet(notes);
  assert.equal(info.vendorId, 'v1');
  assert.equal(info.url, null);
  assert.equal(info.missingSource, false);
  assert.deepEqual(info.sheets, { order: url + '#gid=1', dispatch: url + '#gid=2' });
  assert.equal(vendorSheet('[HQ寄貨明細表] ' + url).missingSource, true);
  assert.equal(vendorSheet(notes, 'inactive').vendorId, undefined);
  assert.deepEqual(vendorSheet(notes, 'inactive').sheets, { order: null, dispatch: null });
});
