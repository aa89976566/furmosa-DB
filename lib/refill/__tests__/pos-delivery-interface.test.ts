import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { test } from 'node:test';

const load = createRequire(import.meta.url);
const { JSDOM } = load('jsdom');
const React = load('react');
const { act } = React;
const dom = new JSDOM('<div id="root"></div>', { url: 'https://pos.example.test/pos/refill' });
Object.assign(globalThis, { React, window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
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

function order(id: string, productLabel: string) {
  return { id, productLabel, customerName: '同名會員', paid: true, status: 'paid_waiting_return',
    orderType: 'first', deliveryMode: 'first', totalAmount: 129 };
}
const stock = (name: string, id: string, quantity = 1) =>
  ({ id, name, flavourId: id, quantity, weightGrams: 0, isAvailable: true });

test('切單要重新核對預購口味和序號，交付成功後即使清單尚未更新也不會重送或選到下一筆', async (t) => {
  const page = document.getElementById('root')!;
  const root = createRoot(page);
  t.after(async () => { await act(async () => root.unmount()); dom.window.close(); });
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
  const chicken = order('first-order-full-id', '菜菜雞');
  const beef = order('second-order-full-id', '棒棒牛');
  const duck = order('third-order-full-id', '脆脆鴨');
  const render = (pendingOrders: ReturnType<typeof order>[]) => act(async () => {
    const dashboard = { storeReady: true, summary: {}, plan: {}, transactions: [], pendingOrders,
      inventory: [stock('棒棒牛', 'beef'), stock('菜菜雞', 'chicken'), stock('脆脆鴨', 'duck', 0)] };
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
  await enterSerial();
  assert.ok(button('確認交付')!.disabled);
  await pick(chicken.id);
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
    assert.match(page.querySelector('[role=status]')!.textContent!, /交付完成.*first-order-full-id.*LINE.*1 點/);
    assert.match(page.textContent!, /本店會員/);
    assert.doesNotMatch(page.textContent!, /LINE 已連線|00000001/);
  }
  assert.equal(calls.length, 1);
});
