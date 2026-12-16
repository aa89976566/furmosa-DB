import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCheckMacValue, verifyCheckMacValue } from '../check-mac';
import { isLineShopTradeClosedUnpaid, queryVerifiedRefillTrade } from '../query-line-shop-trade';

test('accepts a signed matching query only for the authenticated original order and approved gateway', async t => {
  const values = {
    APP_ENV: 'production', EXTERNAL_EFFECTS_MODE: 'enabled', VERCEL_ENV: '',
    ECPAY_MERCHANT_ID: 'test-merchant', ECPAY_HASH_KEY: 'test-key', ECPAY_HASH_IV: 'test-iv',
    NEXT_PUBLIC_APP_URL: 'https://app.example.test',
    ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
  };
  const old = { ...process.env };
  Object.assign(process.env, values);
  t.after(() => {
    for (const key of Object.keys(values)) {
      if (old[key] == null) delete process.env[key];
      else process.env[key] = old[key];
    }
  });
  const input = { merchantTradeNo: 'RF123', orderId: 'refill-a', amount: 129 };
  const original = {
    MerchantID: 'test-merchant', MerchantTradeNo: 'RF123', TradeAmt: '129',
    TradeStatus: '1', CustomField1: 'refill-a', TradeNo: 'test-trade',
  };
  let fields: Record<string, string> = original;
  let mode = '';
  let calls = 0;
  let validRequest = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls++;
    const req = Object.fromEntries(new URLSearchParams(String(init.body)));
    validRequest = url === 'https://payment.ecpay.com.tw/Cashier/QueryTradeInfo/V5'
      && init.method === 'POST' && init.redirect === 'error'
      && req.MerchantTradeNo === 'RF123' && req.MerchantID === 'test-merchant'
      && verifyCheckMacValue(req, 'test-key', 'test-iv');
    if (mode === 'timeout') throw new Error('test timeout');
    const body = new URLSearchParams({ ...fields,
      CheckMacValue: mode === 'invalid' ? 'bad' : generateCheckMacValue(fields, 'test-key', 'test-iv') });
    if (mode === 'duplicate') body.append('TradeStatus', fields.TradeStatus);
    return new Response(body, { status: mode === 'limit' ? 403 : 200 });
  });
  const read = () => queryVerifiedRefillTrade(input);
  assert.equal((await read())?.TradeStatus, '1');
  assert.equal(validRequest, true);
  for (const [key, value] of Object.entries({
    MerchantID: 'other', MerchantTradeNo: 'RF0', TradeAmt: '99', SimulatePaid: '1',
    CustomField1: 'refill-b',
  })) {
    fields = { ...original, [key]: value };
    assert.equal(await read(), null, key);
  }
  fields = original;
  for (mode of ['invalid', 'duplicate', 'timeout', 'limit']) assert.equal(await read(), null, mode);
  mode = '';
  fields = { ...original, TradeStatus: '0' };
  assert.equal(await isLineShopTradeClosedUnpaid('RF123', 129), false);
  fields = { ...original, TradeStatus: '10200095' };
  assert.equal(await isLineShopTradeClosedUnpaid('RF123', 129), true);
  const previous = calls;
  process.env.EXTERNAL_EFFECTS_MODE = 'disabled';
  assert.equal(await read(), null);
  process.env.EXTERNAL_EFFECTS_MODE = 'enabled';
  process.env.ECPAY_PAYMENT_URL = 'https://example.test/checkout';
  assert.equal(await read(), null);
  assert.equal(calls, previous);
});
