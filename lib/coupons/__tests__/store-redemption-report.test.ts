import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import { parseStoreRedemptionReportParams } from '@/lib/store-redemption-report-query';
import type { StoreRedemptionReportFilter } from '@/lib/coupons/service';

const stores = ['a', 'b'].map(slug => ({ slug, name: 'CI 同名門市' }));
const period = { from: '2032-02-01', to: '2032-02-29' };
const bad = [
  { store: 'not-listed' }, { store: ' ' }, { store: ['a', 'b'] },
  { from: '2032-02-30', to: '2032-03-05' }, { from: '2032-02-02', to: '2032-02-01' },
  { from: ['2032-02-01', '2032-02-02'] }, { to: ['2032-02-01'] }, { to: '' },
];

test('店家或日期異常不改查全店或本月，保留店家目錄直達與台北閏月', () => {
  for (const input of bad) assert.equal(parseStoreRedemptionReportParams({ ...period, ...input }, stores).filter, null);
  for (const input of [{}, { store: '' }]) {
    const all = parseStoreRedemptionReportParams(input, stores);
    assert.ok(all.filter && !all.filter.storeId);
  }
  assert.equal(parseStoreRedemptionReportParams({ store: 'a' }, stores).filter?.storeId, 'a');
  assert.deepEqual(parseStoreRedemptionReportParams({ ...period, store: 'b' }, stores).filter, {
    storeId: 'b', redeemedFrom: new Date('2032-01-31T16:00:00Z'), redeemedTo: new Date('2032-02-29T15:59:59.999Z'),
  });
});

test('核銷報表不寫券，錯誤篩選不呼叫資料查詢、不顯示空白統計', async t => {
  const load = createRequire(import.meta.url);
  Object.assign(globalThis, { React: load('react') });
  const { renderToStaticMarkup } = load('react-dom/server');
  const { JSDOM } = load('jsdom');
  const calls: StoreRedemptionReportFilter[] = [];
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/stores/partner-stores') return { listPartnerStoresFromDb: async () => stores };
    if (request === '@/lib/coupons/service') return {
      expireCoupons: () => assert.fail('Read-only report must not update coupons'),
      getStoreRedemptionReport: async (filter: StoreRedemptionReportFilter) => { calls.push(filter); return []; },
      listStoreRedemptionDetails: async (filter: StoreRedemptionReportFilter) => { calls.push(filter); return []; },
    };
    return original(request, ...args);
  });
  const { default: Page } = load('../../../app/(main)/admin/store-report/page') as
    typeof import('../../../app/(main)/admin/store-report/page');
  mock.mock.restore();
  const render = async (input: Record<string, string | string[] | undefined>) => {
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve(input) }));
    return new JSDOM(html).window.document as Document;
  };
  for (const input of bad) {
    const page = await render({ ...period, ...input });
    assert.ok(page.querySelector('[role=alert]'));
    assert.doesNotMatch(page.body.textContent!, /尚無核銷|無需結帳|核銷張數/);
    assert.equal(page.querySelector('table'), null);
    if (input.store) {
      assert.equal(page.querySelector('select')?.selectedOptions[0].disabled, true);
      assert.doesNotMatch(page.body.textContent!, /快速期間/);
    }
  }
  assert.equal(calls.length, 0);
  const page = await render({ ...period, store: 'b' });
  assert.deepEqual(calls.map(c => c.storeId), ['b', 'b']);
  assert.equal(page.querySelector('select')?.value, 'b');
  assert.equal(page.querySelectorAll('a[href*="store=b"]').length, 2);
});
