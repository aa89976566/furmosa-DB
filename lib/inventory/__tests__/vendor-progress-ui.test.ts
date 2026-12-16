import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BatchProgress } from '../../../app/(main)/inventory/supply/vendor-desk';
import type { VendorBatch } from '../vendor-batches';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
Object.assign(globalThis, { React });

// Render the actual desk and its batch cards without loading server actions.
function loadDesk(): typeof import('../../../app/(main)/inventory/supply/vendor-desk') {
  const internal = Module as typeof Module & { _load: (...args: any[]) => any };
  const original = internal._load;
  internal._load = (request, ...rest) => {
    if (request === './batch-actions' || request === '@/app/(main)/inventory/supply/actions') return {};
    return original.call(Module, request, ...rest);
  };
  try { return require('../../../app/(main)/inventory/supply/vendor-desk'); }
  finally { internal._load = original; }
}

const { VendorDesk } = loadDesk();
const vendor = { id: 'vendor1', code: 'V1', name: '測試廠商', active: true, sheets: { order: null, dispatch: null } };
const batch: VendorBatch = {
  vendorId: vendor.id, id: 'b1', number: 'BH-1', revision: 'r1', created: '2026-12-16T01:00:00Z',
  orderUrl: null, dispatchUrl: null, direct: false, events: [],
  items: [
    { productId: 'meat', name: '肉乾', unit: 'g', quantity: 1000, shipped: 1000, received: 1000 },
    { productId: 'can', name: '罐頭', unit: '罐', quantity: 12, shipped: 12, received: 10 },
  ],
};
const partial = { status: 'pending_receipt', posted: { meat: 800, can: 10 } };

function renderCard(source: VendorBatch, progress?: BatchProgress, editable = true, warning = '') {
  const html = renderToStaticMarkup(React.createElement(VendorDesk, {
    vendor, editable, products: [], initial: [source], prefill: { [source.id]: warning },
    progress: progress ? { [source.id]: progress } : {},
  }));
  const root: DocumentFragment = JSDOM.fragment(html);
  const card = root.querySelector('[aria-label="叫貨批次 BH-1"]');
  assert.ok(card);
  return card;
}

test('先看到逐品待入庫、未收及核對入口，克和罐不混加', () => {
  const card = renderCard(batch, partial);
  const firstItem = card.querySelector('h4');
  assert.ok(firstItem);
  const before = card.ownerDocument.createRange();
  before.setStart(card, 0);
  before.setEndBefore(firstItem);
  const summary = before.cloneContents();
  const text = summary.textContent ?? '';
  assert.match(text, /肉乾.*待入庫\s*200\s*克/s);
  assert.match(text, /罐頭.*未收\s*2\s*罐/s);
  assert.doesNotMatch(text, /\b202\b/);
  const link = [...summary.querySelectorAll('a')].find(a => a.textContent?.trim() === '核對採購入庫');
  assert.ok(link);
  const url = new URL(link.getAttribute('href')!, 'https://hq.invalid');
  assert.equal(url.pathname, '/inventory/purchase-orders/new');
  assert.equal(url.searchParams.get('vendor'), vendor.id);
  assert.equal(url.searchParams.get('batch'), batch.id);
});

test('廠商直寄及唯讀帳號都沒有入庫操作', () => {
  const direct = { ...batch, direct: true, items: batch.items.map(i => ({ ...i, received: 0 })) };
  for (const card of [renderCard(direct, partial), renderCard(batch, partial, false)]) {
    assert.equal(card.querySelector('a[href*="/inventory/purchase-orders"]'), null);
    assert.doesNotMatch(card.textContent ?? '', /待入庫|已入庫/);
    for (const control of card.querySelectorAll('a,button')) assert.doesNotMatch(control.textContent ?? '', /入庫/);
  }
});

test('收齊且全數入庫後只能查看採購單', () => {
  const full = { ...batch, items: batch.items.map(i => ({ ...i, received: i.quantity })) };
  const card = renderCard(full, { status: 'received', posted: { meat: 1000, can: 12 } });
  const links = [...card.querySelectorAll('a[href*="/inventory/purchase-orders"]')];
  assert.deepEqual(links.map(a => a.textContent?.trim()), ['查看採購單']);
  assert.doesNotMatch(card.textContent ?? '', /核對採購入庫|待入庫/);
});

test('缺少採購進度時不臆測已入庫量為零', () => {
  const card = renderCard(batch);
  assert.match(card.textContent ?? '', /實收\s*1,000\s*克/);
  assert.match(card.textContent ?? '', /請先核對採購單/);
  assert.doesNotMatch(card.textContent ?? '', /已入庫\s*0\s*(克|罐)|待入庫\s*\d/);
});

test('已作廢、單據衝突或換算條件不符時，不引導直接入庫', () => {
  for (const status of ['cancelled', 'conflict']) {
    const card = renderCard(batch, { status, posted: {} });
    assert.match(card.textContent ?? '', /查看採購單/);
    if (status === 'cancelled') assert.match(card.textContent ?? '', /已作廢但有實收，請核對/);
    assert.doesNotMatch(card.textContent ?? '', /核對採購入庫|待入庫/);
  }
  const blocked = renderCard(batch, undefined, true, '庫存單位尚未確認');
  assert.match(blocked.textContent ?? '', /庫存單位尚未確認/);
  assert.equal(blocked.querySelector('a[href*="/inventory/purchase-orders"]'), null);
});
