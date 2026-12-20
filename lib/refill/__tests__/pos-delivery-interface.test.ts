import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { after, test } from 'node:test';

const load = createRequire(import.meta.url);
const { JSDOM } = load('jsdom');
const React = load('react');
const { act } = React;
const dom = new JSDOM('<div id="root"></div>', { url: 'https://pos.example.test/pos/refill' });
Object.assign(globalThis, { React, window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
after(() => dom.window.close());
const { createRoot } = load('react-dom/client');
const { AppRouterContext } = load('next/dist/shared/lib/app-router-context.shared-runtime');

// Keep the workspace real, without loading notification actions or the rest of the POS.
const modules = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
const original = modules._load;
modules._load = (request, ...rest) => {
  if (request === '@/components/pos/page-tools') return { PosPageTools: () => null };
  if (request === '@/components/pos/inventory-nav') return { InventorySideNav: () => null, InventoryBottomNav: () => null };
  return original.call(Module, request, ...rest);
};
const { RefillWorkspace } = load('@/components/pos/refill-workspace');
modules._load = original;

function order(id: string, productLabel: string, requestedFlavourId: string) {
  return { id, productLabel, requestedFlavourId, date: '預購', time: '待通知', customerName: '同名會員', paid: true, status: 'paid_waiting_return',
    orderType: 'first', deliveryMode: 'first', totalAmount: 129 };
}
const stock = (name: string, id: string, quantity = 1) =>
  ({ id, name, flavourId: id, quantity, weightGrams: 0, isAvailable: true });

test('切單要重新核對預購口味和序號，交付成功後即使清單尚未更新也不會重送或選到下一筆', async (t) => {
  const page = document.getElementById('root')!;
  const root = createRoot(page);
  t.after(async () => { await act(async () => root.unmount()); });
  const calls: string[] = [];
  let respond!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) => {
    calls.push(url);
    assert.deepEqual(JSON.parse(String(options.body)), {
      flavourId: 'chicken', newSerial: '00000001', quantity: 1, emptyJarConfirmed: false,
    });
    return new Promise<Response>((resolve) => { respond = resolve; });
  });
  let refreshed = 0;
  const router = { refresh: () => { refreshed++; } };
  const chicken = order('first-order-full-id', '菜菜雞', 'chicken');
  const beef = order('second-order-full-id', '棒棒牛', 'beef');
  const duck = order('third-order-full-id', '脆脆鴨', 'duck');
  const render = (pendingOrders: ReturnType<typeof order>[]) => act(async () => {
    const dashboard = { storeReady: true, summary: {}, plan: {}, transactions: [], pendingOrders,
      inventory: [stock('棒棒牛', 'beef', 20), stock('菜菜雞', 'chicken'), stock('脆脆鴨', 'duck', 0)] };
    root.render(React.createElement(AppRouterContext.Provider, { value: router },
      React.createElement(RefillWorkspace, { account: {}, dashboard, memberList: '本店會員' })));
  });
  const button = (text: string) => Array.from(page.querySelectorAll('button')).find(b => b.textContent?.includes(text));
  const select = () => page.querySelector('select')!;
  const serial = () => page.querySelector<HTMLInputElement>('input[maxlength="8"]')!;
  const enterSerial = () => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(serial(), '00000001');
    serial().dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const pick = (id: string) => act(async () => button(id)!.click());
  const rows = [chicken, beef, duck];
  await render(rows);
  await pick(chicken.id);
  assert.equal(select().value, 'chicken');
  assert.match(page.querySelector('h3')!.parentElement!.textContent!, /first-order-full-id/);
  assert.match(page.querySelector('h3')!.parentElement!.textContent!, /菜菜雞/);
  await enterSerial();
  await pick(beef.id);
  assert.equal(select().value, 'beef');
  assert.equal(serial().value, '');
  await pick(duck.id);
  assert.equal(select().value, '');
  assert.match(page.textContent!, /請先與會員確認.*口味/);
  assert.match(page.textContent!, /請選擇實際交付品項/);
  assert.ok(serial().disabled);
  await act(async () => {
    select().value = 'beef';
    select().dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.equal(page.querySelector('input[type=number]'), null);
  assert.match(page.textContent!, /預購品項 脆脆鴨 × 1 罐/);
  assert.match(page.textContent!, /請確認會員同意更換口味/);
  await enterSerial();
  assert.ok(button('確認交付')!.disabled);
  const consent = () => page.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  await act(async () => consent().click());
  assert.ok(!button('確認交付')!.disabled);
  await act(async () => {
    select().value = 'chicken';
    select().dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.equal(consent().checked, false);
  assert.equal(serial().value, '');
  assert.ok(button('確認交付')!.disabled);
  await act(async () => consent().click());
  assert.match(page.textContent!, /請輸入新罐的 8 位序號/);
  await pick(chicken.id);
  assert.equal(consent(), null);
  await enterSerial();
  const confirm = button('確認交付')!;
  await act(async () => { confirm.click(); confirm.click(); });
  assert.deepEqual(calls, ['/api/merchant/refill-orders/first-order-full-id/complete']);
  assert.ok(button(beef.id)!.disabled);
  await act(async () => respond(Response.json({ ok: true })));
  assert.equal(refreshed, 1);
  for (const pending of [rows, [beef, duck], []]) {
    await render(pending);
    assert.equal(button(chicken.id), undefined);
    assert.equal(button('確認交付'), undefined);
    assert.equal(page.querySelector('input[maxlength="8"]'), null);
    assert.match(page.querySelector('[role=status]')!.textContent!, /交付完成.*first-order-full-id.*菜菜雞.*× 1 罐.*LINE.*1 點/);
    assert.match(page.textContent!, /本店會員/);
    assert.doesNotMatch(page.textContent!, /LINE 已連線|00000001/);
  }
  assert.equal(calls.length, 1);
});

test('同名不同規格仍須重選並取得同意，送出一罐並在收據顯示實際交付規格', async (t) => {
  const page = document.getElementById('root')!;
  const root = createRoot(page);
  t.after(async () => { await act(async () => root.unmount()); });
  const requests: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)));
    return Response.json({ ok: true });
  });
  const dashboard = { storeReady: true, summary: {}, plan: {}, transactions: [],
    pendingOrders: [order('only', '菜菜雞', 'original')],
    inventory: [{ ...stock('菜菜雞', 'alternate', 20), weightGrams: 25 }] };
  await act(async () => root.render(React.createElement(AppRouterContext.Provider, { value: { refresh() {} } },
    React.createElement(RefillWorkspace, { account: {}, dashboard }))));
  const select = page.querySelector('select')!;
  assert.equal(select.value, '');
  await act(async () => {
    select.value = 'alternate';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  const submit = Array.from(page.querySelectorAll('button')).find(b => b.textContent?.includes('確認交付'))!;
  await act(async () => {
    const serial = page.querySelector<HTMLInputElement>('input[maxlength="8"]')!;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(serial, '00000012');
    serial.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  assert.ok(submit.disabled);
  await act(async () => page.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async () => submit.click());
  assert.deepEqual(requests, [{ flavourId: 'alternate', quantity: 1, newSerial: '00000012',
    substitutionConfirmed: true, emptyJarConfirmed: false }]);
  assert.match(page.querySelector('[role=status]')!.textContent!, /實際交付 菜菜雞｜25g × 1 罐/);
});

test('單筆待領訂單的缺貨提示、補款限制與已入點交易明細', async (t) => {
  const page = document.getElementById('root')!;
  const root = createRoot(page);
  t.after(async () => { await act(async () => root.unmount()); });
  t.mock.method(globalThis, 'fetch', () => { throw Error('不應送出交付或補款'); });
  const first = order('only-order', '菜菜雞', 'chicken');
  const exchange = { ...first, orderType: 'exchange', deliveryMode: 'exchange', totalAmount: 99 };
  const transaction = { id: 'log', customerName: '同名會員', codeMasked: '****1234', points: 1 };
  const render = (row: typeof first & { collectionNotice?: string }, quantity = 0, productName = '換罐序號') => act(async () => {
    const dashboard = { storeReady: true, summary: {}, plan: {}, pendingOrders: [row],
      transactions: [{ ...transaction, productName, refillOrderId: productName === '菜菜雞' ? 'full-order-number' : undefined }],
      inventory: [stock('菜菜雞', 'chicken', quantity)] };
    root.render(React.createElement(AppRouterContext.Provider, { value: { refresh() {} } },
      React.createElement(RefillWorkspace, { account: {}, dashboard })));
  });
  await render(first);
  assert.match(page.textContent!, /已付款，待交付/);
  assert.doesNotMatch(page.textContent!, /待通知|請先選擇訂單|店家不需要代為輸入|換罐序號/);
  assert.doesNotMatch(page.querySelector('dl')!.textContent!, /商品|預購編號/);
  for (const row of [first, exchange, { ...exchange, status: 'awaiting_extra_payment' }]) {
    await render(row);
    assert.match(page.textContent!, /暫無可交付庫存，請先補貨/);
    assert.equal(page.querySelector('select, input:not(:disabled)'), null);
    assert.doesNotMatch(page.textContent!, /確認交付並扣除庫存|客人沒有帶空罐/);
  }
  assert.match(page.textContent!, /尚待補付 NT\$30/);
  await render({ ...exchange, status: 'awaiting_extra_payment' }, 1);
  assert.match(page.textContent!, /回官方 LINE 補付 NT\$30/);
  assert.equal(page.querySelector('select, input'), null);
  for (const [collectionNotice, title] of [
    ['review', '付款待核對'], ['confirming', '補款確認中'], ['restricted', '未開放補款'],
  ]) {
    await render({ ...exchange, status: 'awaiting_extra_payment', collectionNotice }, 1);
    assert.ok(page.textContent!.includes(title));
    assert.doesNotMatch(page.textContent!, /補付 NT|尚待補款|等待補差額|確認交付並扣除庫存/);
    assert.equal(page.querySelector('select, input'), null);
  }
  await render({ ...exchange, collectionNotice: 'review' }, 1);
  assert.match(page.textContent!, /付款待核對.*請勿再收款/);
  assert.doesNotMatch(page.textContent!, /補付 NT|或補 NT/);
  assert.ok(page.querySelector('input[type=checkbox]'), '原本有效的帶罐領取仍保留');
  assert.match(page.textContent!, /保留下次領取/);
  await render(exchange, 1, '菜菜雞');
  assert.match(page.textContent!, /客人沒有帶空罐/);
  assert.match(page.querySelector('dl')!.textContent!, /商品菜菜雞/);
  assert.match(page.querySelector('dl')!.textContent!, /預購編號full-order-number/);
});
