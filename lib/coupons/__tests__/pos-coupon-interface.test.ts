import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';

async function renderWorkspace(t: TestContext) {
  const load = createRequire(import.meta.url);
  const { JSDOM } = load('jsdom');
  const React = load('react');
  const { act } = React;
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://pos.example.test/pos/coupons' });
  Object.assign(globalThis, { React, window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = load('react-dom/client');
  const { CouponRedemptionWorkspace } = load('@/components/pos/coupon-redemption-workspace');
  const page = document.getElementById('root')!;
  const root = createRoot(page);
  t.after(async () => { await act(async () => root.unmount()); dom.window.close(); });
  const calls: { action: string; couponCode: string; expectedDiscountAmount?: number }[] = [];
  const reads: ((response: Response) => void)[] = [];
  let reject!: () => void;
  let respond!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) => {
    assert.equal(url, '/api/merchant/coupons');
    if (options.method !== 'POST') return new Promise<Response>(resolve => reads.push(resolve));
    calls.push(JSON.parse(String(options.body)));
    return new Promise<Response>((resolve, fail) => { respond = resolve; reject = () => fail(Error('timeout')); });
  });
  await act(async () => root.render(React.createElement(CouponRedemptionWorkspace, { storeName: '好好寵物美容' })));
  const input = page.querySelector('input')!;
  const button = (text: string) => Array.from(page.querySelectorAll('button')).find(b => b.textContent?.includes(text));
  const coupon = { couponCode: 'FURMOSA-1234', discountAmount: 200, customerName: '測試會員', expiresAt: '2027-01-01' };
  const submit = async () => act(async () => button('核對折價券')!.click());
  const reply = async (status: string) => act(async () => respond(Response.json({ ok: true, coupon: { ...coupon, status, redeemedAt: status === 'redeemed' ? '2026-12-19T13:00:00Z' : null } })));
  const history = page.querySelector('section:last-of-type')!;
  const read = async (index: number, response: Response) => act(async () => reads[index](response));
  return { act, page, input, button, coupon, submit, reply, calls, history, read, reject: () => reject(), respond: (res: Response) => respond(res) };
}

test('POS shows an empty history only after a successful read, and retries without redeeming', async t => {
  const { act, history, read, button, calls } = await renderWorkspace(t);
  assert.match(history.querySelector('[role="status"]')?.textContent ?? '', /正在載入核銷紀錄/);
  assert.doesNotMatch(history.textContent!, /沒有核銷紀錄/);
  await read(0, Response.json({ ok: false }, { status: 503 }));
  assert.ok(history.querySelector('[role="alert"]'));
  assert.doesNotMatch(history.textContent!, /沒有核銷紀錄/);
  await act(async () => button('重新讀取')!.click());
  assert.match(history.textContent!, /正在載入核銷紀錄/);
  assert.equal(button('重新讀取'), undefined);
  await read(1, Response.json({ ok: true }));
  assert.ok(history.querySelector('[role="alert"]'));
  assert.doesNotMatch(history.textContent!, /沒有核銷紀錄/);
  await act(async () => button('重新讀取')!.click());
  await read(2, Response.json({ ok: true, rows: [] }));
  assert.match(history.textContent!, /目前沒有核銷紀錄/);
  assert.doesNotMatch(history.textContent!, /正在載入|重新讀取/);
  assert.deepEqual(calls, []);
});

test('POS only redeems the verified coupon once and recovers after an interrupted request', async t => {
  const { act, page, input, submit, respond, reply, button, calls, coupon, history, read } = await renderWorkspace(t);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'furmosa-1234');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await submit();
  assert.ok(input.disabled);
  await act(async () => respond(new Response('unavailable', { status: 503 })));
  assert.match(page.textContent!, /暫時無法核對/);
  assert.ok(!input.disabled);
  await submit();
  await reply('available');
  assert.match(page.textContent!, /尚未核銷/);
  const confirm = button('確認核銷 NT$200')!;
  await act(async () => { confirm.click(); confirm.click(); });
  assert.ok(input.disabled);
  assert.equal(button('核對中'), undefined);
  assert.deepEqual(calls.map(c => c.action), ['verify', 'verify', 'redeem']);
  assert.equal(calls.at(-1)?.couponCode, coupon.couponCode);
  await reply('redeemed');
  assert.equal(input.value, '');
  assert.equal(button('確認核銷'), undefined);
  assert.match(page.textContent!, /核銷完成/);
  assert.match(page.textContent!, /測試會員/);
  assert.match(history.querySelector('[role="status"]')?.textContent ?? '', /正在更新核銷紀錄/);
  assert.doesNotMatch(history.textContent!, /沒有核銷紀錄/);
  await read(1, Response.json({ ok: true, rows: [{ ...coupon, redeemedAt: '2026-12-19T13:00:00Z', redeemedBy: '測試店員' }] }));
  assert.match(history.textContent!, /測試店員/);
  // The initial read returns late and must not overwrite the post-redemption history.
  await read(0, Response.json({ ok: true, rows: [] }));
  assert.match(history.textContent!, /測試店員/);
  assert.doesNotMatch(history.textContent!, /沒有核銷紀錄|正在更新/);
});

for (const failure of ['json503', 'wrong-state', 'wrong-code', 'wrong-value', 'bad-date', 'timeout'] as const) {
  test('核銷結果不明只讀取紀錄，保留原券號與票面 ' + failure, async t => {
    const { act, page, input, submit, respond, reject, button, calls, coupon, history, read } = await renderWorkspace(t);
    await read(0, Response.json({ ok: true, rows: [] }));
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'furmosa-1234');
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    const ticket = { ...coupon, discountAmount: 250, redeemedAt: null };
    await submit();
    await act(async () => respond(Response.json({ ok: true, coupon: { ...ticket, status: 'available' } })));
    const confirm = button('確認核銷 NT$250')!;
    await act(async () => { confirm.click(); confirm.click(); });
    const result = {
      ...ticket, status: failure === 'wrong-state' ? 'expired' : 'redeemed',
      discountAmount: failure === 'wrong-value' ? 200 : 250,
      couponCode: failure === 'wrong-code' ? 'FURMOSA-9999' : ticket.couponCode,
      redeemedAt: failure === 'bad-date' ? 'invalid' : '2026-12-19T13:00:00Z',
    };
    await act(async () => {
      if (failure === 'timeout') reject();
      else if (failure === 'json503') respond(Response.json({ ok: false, error: 'unavailable' }, { status: 503 }));
      else respond(Response.json({ ok: true, coupon: result }));
    });
    assert.match(page.textContent!, /尚未確認核銷結果/);
    assert.doesNotMatch(page.textContent!, /核銷完成|確認核銷 NT|已完成核銷/);
    assert.equal(input.value, coupon.couponCode);
    assert.equal(calls.at(-1)?.expectedDiscountAmount, 250);
    assert.match(history.textContent!, /正在更新/);
    await read(1, Response.json({ ok: false }, { status: 503 }));
    await act(async () => button('重新讀取')!.click());
    await read(2, Response.json({ ok: true, rows: [{ ...ticket, redeemedAt: '2026-12-19T13:00:00Z' }] }));
    assert.match(history.textContent!, /FURMOSA-1234.*NT\$250/);
    assert.deepEqual(calls.map(c => c.action), ['verify', 'redeem']);
  });
}

test('核對券號時即使意外回傳成功，也不能將已用券當作本次核銷成功', async t => {
  const { act, page, input, submit, reply, calls, button } = await renderWorkspace(t);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'furmosa-1234');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await submit();
  await reply('redeemed');
  assert.match(page.textContent!, /暫時無法核對/);
  assert.doesNotMatch(page.textContent!, /已完成核銷|核銷完成/);
  assert.equal(button('確認核銷'), undefined);
  assert.deepEqual(calls.map(c => c.action), ['verify']);
});

test('另一個店員先完成時，保留明確的錯誤提示並重新查詢一次紀錄', async t => {
  const { act, page, input, submit, reply, calls, button, respond, read, history, coupon } = await renderWorkspace(t);
  await read(0, Response.json({ ok: true, rows: [] }));
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'furmosa-1234');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await submit();
  await reply('available');
  await act(async () => button('確認核銷 NT$200')!.click());
  await act(async () => respond(Response.json({ ok: false, error: '此優惠券已使用' }, { status: 409 })));
  assert.match(page.textContent!, /此優惠券已使用/);
  assert.doesNotMatch(page.textContent!, /核銷完成|已完成核銷/);
  assert.equal(button('確認核銷'), undefined);
  await read(1, Response.json({ ok: true, rows: [{ ...coupon, redeemedAt: '2026-12-31T16:00:00Z', redeemedBy: '另一位店員' }] }));
  assert.match(history.textContent!, /2027\/01\/01 00:00.*另一位店員.*NT\$200/);
  assert.deepEqual(calls.map(c => c.action), ['verify', 'redeem']);
});
