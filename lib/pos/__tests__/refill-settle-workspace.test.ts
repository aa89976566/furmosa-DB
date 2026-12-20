import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<div id="root"></div>', { url: 'https://pos.example.test/pos/settle' });
const React = require('react');
Object.assign(globalThis, { window: dom.window, document: dom.window.document, React, IS_REACT_ACT_ENVIRONMENT: true });
const { act } = React;
const { createRoot } = require('react-dom/client');
const router = { refresh() {} };
const actions = {
  confirmStoreSettlementAction: async () => assert.fail('Unexpected confirmation'),
  withdrawStoreSettlementAction: async () => assert.fail('Unexpected withdrawal'),
};
const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
const load = loader._load.bind(Module);
loader._load = (request: unknown, ...args: unknown[]) => {
  if (request === 'next/navigation') return { useRouter: () => router };
  if (request === '@/components/pos/page-tools') return { PosPageTools: () => null };
  if (request === '@/components/pos/inventory-nav') return { InventoryBottomNav: () => null, InventorySideNav: () => null };
  if (request === '@/components/pos/restock-cart-provider') return { RestockCartProvider: React.Fragment };
  if (request === '@/app/pos/settle/actions') return actions;
  return load(request, ...args);
};
const { SettleWorkspace } = require('../../../components/pos/settle-workspace');
loader._load = load;

async function workspace(t: TestContext, available: boolean, enabled: boolean) {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const at = '2030-01-03T00:00:00Z';
  const ledger = {
    periodStart: at, periodEnd: at, storeLabel: '合成店家', lockStateAvailable: available,
    entries: [], pending: [], refillRows: [], history: [], historyAvailable: true,
    rewardPolicy: { points: 10, discountAmount: 200 }, amountNotes: [],
    persistAvailable: enabled, persistBlockedReason: enabled ? null : '暫停送出',
    preview: {
      methods: [{ method: 'NONE', label: '核對' }], sourceCount: available ? 1 : 0, lines: [],
      lockedSourceCount: 0, netPayableTwd: 0, grossSales: 0, commissionAmount: 0, rewardPayout: 0, storeCollected: 0,
    },
    overview: { resultLabel: '相抵' },
    summary: { restockCost: 0, storeCollections: 0, storeOwesFurmosa: 0, couponSubsidy: 0, rebates: 0, furmosaOwesStore: 0 },
  };
  const root = createRoot(document.getElementById('root'));
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(React.createElement(SettleWorkspace, {
    ledger, account: {}, initialTab: 'overview', from: '2030-01-03', to: '2030-01-03',
  })));
  return () => document.body.textContent ?? '';
}

test('結算狀態讀取失敗不能顯示相抵、已防重或可送出', async t => {
  const visible = await workspace(t, false, false);
  assert.match(visible(), /本期結算狀態待核對/);
  assert.doesNotMatch(visible(), /相抵|不用匯款|本期沒有可結算項目|已完成防重複檢查|送出待核對/);
  assert.match(visible(), /交易流水.*換罐對帳.*結帳紀錄/);
});

test('有完整金額但未開寫入功能，仍可看到金額和原因', async t => {
  const visible = await workspace(t, true, false);
  assert.match(visible(), /相抵/);
  assert.match(visible(), /暫停送出/);
  assert.doesNotMatch(visible(), /本期結算狀態待核對/);
});
