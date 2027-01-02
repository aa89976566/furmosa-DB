import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLineShopReturnForm, renderLineShopPaymentReturn } from '../shop-payment-return';

const endpoint='https://example.test/api/payments/ecpay/line-shop/return';
const request=(data:BodyInit, headers?:HeadersInit)=>new Request(endpoint,{method:'POST',body:data,headers});
test('result form accepts bounded URL encoded data and rejects wrong content type, duplicate fields and oversized bodies', async () => {
  assert.deepEqual(await parseLineShopReturnForm(request(new URLSearchParams({MerchantTradeNo:'LSDEMO',RtnCode:'1'}))),{MerchantTradeNo:'LSDEMO',RtnCode:'1'});
  assert.equal(await parseLineShopReturnForm(request('{"RtnCode":"1"}',{'content-type':'application/json'})),null);
  for(const raw of ['RtnCode=1&RtnCode=0','RtnCode=1&rtncode=0','']) {
    assert.equal(await parseLineShopReturnForm(request(raw,{'content-type':'application/x-www-form-urlencoded'})),null);
  }
  assert.equal(await parseLineShopReturnForm(request(new URLSearchParams({X:'a'.repeat(17000)}))),null);
  assert.equal(await parseLineShopReturnForm(request(new URLSearchParams({X:'ok'}),{'content-length':'17000'})),null);
});
test('mobile payment result gives fixed official chat link without personal data, tokens, auto-payment or script',async()=>{
  for(const [state,title] of [['pending','付款結果確認中'],['confirmed','付款已確認'],['review','付款需人工確認']] as const) {
    const response=renderLineShopPaymentReturn(state,true);
    const html=await response.text();
    assert.ok(html.includes(title));
    assert.match(html,/name="viewport"/);
    assert.match(html,/href="https:\/\/line\.me\/R\/oaMessage\/%40furmosa"/);
    assert.match(html,/回到 LINE 查看訂單/);
    assert.doesNotMatch(html,/<script|<form|token=|MerchantTradeNo/);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('referrer-policy'),'no-referrer');
    assert.match(response.headers.get('content-security-policy')!,/form-action 'none'/);
    if(state!=='confirmed') assert.match(html,/請勿(再次|重複)付款/);
  }
  const sandbox=await renderLineShopPaymentReturn('pending',false).text();
  assert.doesNotMatch(sandbox,/line\.me|%40furmosa/);
  assert.match(sandbox,/返回原測試 LINE 對話/);
});
