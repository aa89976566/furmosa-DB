import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { isLineShopEcpaySandbox, isLineShopEcpaySandboxRequested, isLineShopSandboxOrder, isEcpayCheckoutAllowed } from '@/lib/payments/ecpay/config';
import { buildEcpayAioCheckout } from '@/lib/payments/ecpay/create';
import { isLineShopTradeClosedUnpaid } from '@/lib/payments/ecpay/query-line-shop-trade';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { pushSandboxPaymentReceipt } from '@/lib/line/shop-payment-sandbox-notify';

const origin = 'https://furmosa-hq-payment-qa-staging.up.railway.app';
const stageUrl = 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5';
const fixtureRecipient = 'U' + '1'.repeat(32);
const config: Record<string, string | undefined> = {
  APP_ENV: 'test', EXTERNAL_EFFECTS_MODE: 'disabled', LINE_SHOP_ECPAY_SANDBOX: 'true',
  RAILWAY_PROJECT_NAME: 'furmosa-line-payment-staging', RAILWAY_ENVIRONMENT_NAME: 'staging',
  RAILWAY_SERVICE_NAME: 'furmosa-hq-payment-qa', RAILWAY_PUBLIC_DOMAIN: new URL(origin).hostname,
  VERCEL_ENV: undefined,
  ECPAY_PAYMENT_URL: stageUrl, ECPAY_MERCHANT_ID: '3002607',
  ECPAY_HASH_KEY: 'synthetic-stage-key', ECPAY_HASH_IV: 'synthetic-stage-iv',
  ECPAY_RETURN_URL: undefined, ECPAY_ORDER_RESULT_URL: undefined,
  DATABASE_URL: 'postgresql://test:test@postgres.railway.internal:5432/fixturedb',
  DIRECT_URL: 'postgresql://test:test@postgres.railway.internal:5432/fixturedb',
  NEXT_PUBLIC_APP_URL: origin,
  LINE_SANDBOX_CHANNEL_ACCESS_TOKEN: 'synthetic-test-channel-token',
  LINE_SANDBOX_TEST_RECIPIENT_ID: fixtureRecipient,
};
const input = { merchantTradeNo: 'LS' + 'A'.repeat(18), amount: 99, itemName: 'Fixture' };
const fixture = { orderNumber: 'LINE-SANDBOX-AABBCCDD', externalStore: 'line-chat' };
function assign(values: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
function setup(t: TestContext) {
  const prior = Object.fromEntries(Object.keys(config).map(k => [k, process.env[k]]));
  assign(config);
  t.after(() => assign(prior));
}

test('sandbox permits only the known test project, service, DB, domain, merchant, and callback origin', t => {
  setup(t);
  assert.equal(isLineShopEcpaySandbox(), true);
  assert.equal(isEcpayCheckoutAllowed(), false);
  assert.equal(isLineShopSandboxOrder(fixture, fixtureRecipient), true);
  assert.equal(isLineShopSandboxOrder({ ...fixture, orderNumber: 'LINE-REAL-123' }, fixtureRecipient), false);
  assert.equal(isLineShopSandboxOrder({ ...fixture, externalStore: 'shopify' }, fixtureRecipient), false);
  assert.equal(isLineShopSandboxOrder(fixture, 'U' + '2'.repeat(32)), false);
  const deny: Array<[string, string | undefined]> = [
    ['APP_ENV', 'production'], ['EXTERNAL_EFFECTS_MODE', 'enabled'], ['LINE_SHOP_ECPAY_SANDBOX', undefined],
    ['RAILWAY_PROJECT_NAME', 'other'], ['RAILWAY_ENVIRONMENT_NAME', 'production'], ['RAILWAY_SERVICE_NAME', 'other'],
    ['RAILWAY_PUBLIC_DOMAIN', 'other.up.railway.app'], ['VERCEL_ENV', 'preview'],
    ['ECPAY_PAYMENT_URL', 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5'], ['ECPAY_MERCHANT_ID', 'other'],
    ['ECPAY_HASH_KEY', undefined], ['NEXT_PUBLIC_APP_URL', origin + '/wrong'],
    ['ECPAY_RETURN_URL', origin + '/unexpected'], ['ECPAY_ORDER_RESULT_URL', 'https://other.example/api/payments/ecpay/callback'],
    ['DATABASE_URL', 'postgresql://test:test@production.example/fixturedb'],
    ['DATABASE_URL', 'postgresql://test:test@postgres.railway.internal:5432/fixturedb?host=production.example'],
    ['DIRECT_URL', undefined], ['DIRECT_URL', 'postgresql://test:test@postgres.railway.internal/otherdb'],
  ];
  for (const [key, value] of deny) {
    assign({ [key]: value });
    assert.equal(isLineShopEcpaySandbox(), false, key);
    assert.equal(isLineShopSandboxOrder(fixture, fixtureRecipient), false, key);
    assign({ [key]: config[key] });
  }
});
test('misconfigured QA cannot fall through to production even with live environment flags', async t => {
  setup(t);
  assign({ APP_ENV: 'production', EXTERNAL_EFFECTS_MODE: 'enabled', ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5' });
  assert.equal(isLineShopEcpaySandboxRequested(), true);
  assert.equal(isLineShopEcpaySandbox(), false);
  assert.equal(isEcpayCheckoutAllowed(), false);
  assert.throws(() => buildEcpayAioCheckout({ ...input, channel: 'line-shop' }), /外部副作用已停用/);
  assert.throws(() => buildEcpayAioCheckout(input), /外部副作用已停用/);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('unexpected network request'); });
  assert.equal(await isLineShopTradeClosedUnpaid(input.merchantTradeNo, 99), false);
  await assert.rejects(() => pushSandboxPaymentReceipt(fixture.orderNumber, 'Fixture'));
  assert.equal(calls, 0);
});

test('checkout only opens Stage credit without a cross-origin back URL; refill remains disabled', t => {
  setup(t);
  const form = buildEcpayAioCheckout({ ...input, channel: 'line-shop', clientBackUrl: 'https://unrelated.example/' });
  assert.equal(form.paymentUrl, stageUrl);
  assert.equal(form.fields.ChoosePayment, 'Credit');
  assert.equal(form.fields.TotalAmount, '99');
  assert.equal(form.fields.ReturnURL, origin + '/api/payments/ecpay/line-shop/callback');
  assert.equal(form.fields.OrderResultURL, origin + '/api/payments/ecpay/line-shop/return');
  assert.equal(form.fields.ClientBackURL, origin + '/api/payments/ecpay/line-shop/return');
  assert.throws(() => buildEcpayAioCheckout(input), /外部副作用已停用/);
  assign({ ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5' });
  assert.throws(() => buildEcpayAioCheckout({ ...input, channel: 'line-shop' }), /外部副作用已停用/);
});
test('test retry queries only Stage and cannot query a live gateway with a wrong environment', async t => {
  setup(t);
  let calls = 0;
  let amount = '99';
  let status = '10200095';
  t.mock.method(globalThis, 'fetch', async (inputUrl: unknown, init?: RequestInit) => {
    const url = String(inputUrl);
    calls++;
    assert.equal(url, 'https://payment-stage.ecpay.com.tw/Cashier/QueryTradeInfo/V5');
    assert.equal(init?.redirect, 'error');
    const req = new URLSearchParams(String(init?.body));
    assert.equal(req.get('MerchantID'), '3002607');
    assert.equal(req.get('MerchantTradeNo'), input.merchantTradeNo);
    const data = { MerchantID: '3002607', MerchantTradeNo: input.merchantTradeNo, TradeAmt: amount, TradeStatus: status };
    return new Response(new URLSearchParams({ ...data, CheckMacValue: generateCheckMacValue(data, config.ECPAY_HASH_KEY!, config.ECPAY_HASH_IV!) }));
  });
  assert.equal(await isLineShopTradeClosedUnpaid(input.merchantTradeNo, 99), true);
  status = '0';
  assert.equal(await isLineShopTradeClosedUnpaid(input.merchantTradeNo, 99), false);
  status = '10200095';
  amount = '100';
  assert.equal(await isLineShopTradeClosedUnpaid(input.merchantTradeNo, 99), false);
  assign({ ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5' });
  assert.equal(await isLineShopTradeClosedUnpaid(input.merchantTradeNo, 99), false);
  assert.equal(calls, 3);
});
test('receipt verifies the dedicated OA first, sends only fixed fixture recipient, reuses retry key', async t => {
  setup(t);
  let basicId = '@unrelated';
  const seen: Array<{ url: string; to?: string; retry?: string | null }> = [];
  t.mock.method(globalThis, 'fetch', async (inputUrl: unknown, init?: RequestInit) => {
    const url = String(inputUrl);
    assert.equal(init?.redirect, 'error');
    if (url.endsWith('/info')) {
      seen.push({ url });
      return Response.json({ basicId });
    }
    assert.equal(url, 'https://api.line.me/v2/bot/message/push');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.messages[0].text, '【付款測試】Fixture receipt');
    seen.push({ url, to: body.to, retry: new Headers(init?.headers).get('X-Line-Retry-Key') });
    return new Response('{}', { status: 200 });
  });
  await assert.rejects(() => pushSandboxPaymentReceipt('LINE-REAL-123', 'Fixture receipt'));
  assert.equal(seen.length, 0);
  await assert.rejects(() => pushSandboxPaymentReceipt(fixture.orderNumber, 'Fixture receipt'));
  assert.equal(seen.length, 1);
  basicId = '@333huqke';
  await pushSandboxPaymentReceipt(fixture.orderNumber, 'Fixture receipt');
  await pushSandboxPaymentReceipt(fixture.orderNumber, 'Fixture receipt');
  const pushes = seen.filter(x => x.to);
  assert.equal(pushes.length, 2);
  assert.equal(pushes[0].to, fixtureRecipient);
  assert.ok(pushes[0].retry);
  assert.equal(pushes[0].retry, pushes[1].retry);
  assign({ LINE_SHOP_ECPAY_SANDBOX: 'false' });
  await assert.rejects(() => pushSandboxPaymentReceipt(fixture.orderNumber, 'Fixture receipt'));
  assert.equal(seen.length, 5);
});

test('ordinary production checkout still uses its live origin; sandbox notification is denied', async t => {
  setup(t);
  assign({
    APP_ENV: 'production', EXTERNAL_EFFECTS_MODE: 'enabled', LINE_SHOP_ECPAY_SANDBOX: undefined,
    RAILWAY_PROJECT_NAME: 'normal-project', RAILWAY_SERVICE_NAME: 'normal-service', RAILWAY_PUBLIC_DOMAIN: 'normal.up.railway.app',
    ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5', ECPAY_MERCHANT_ID: 'synthetic-live-merchant',
    NEXT_PUBLIC_APP_URL: 'https://production.example',
  });
  assert.equal(isLineShopEcpaySandboxRequested(), false);
  assert.equal(isLineShopEcpaySandbox(), false);
  assert.equal(isEcpayCheckoutAllowed(), true);
  assert.equal(buildEcpayAioCheckout({ ...input, channel: 'line-shop' }).paymentUrl, 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('unexpected network request'); });
  await assert.rejects(() => pushSandboxPaymentReceipt(fixture.orderNumber, 'Fixture'));
  assert.equal(calls, 0);
});
