import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { parseLineUserText } from '../parse-message';

it('routes identifier messages to the refusal branch and preserves membership status', () => {
  for (const text of ['綁定 0900000000', '绑定：furmosa-0000', 'bind 00000000']) {
    assert.equal(parseLineUserText(text).kind, 'bind');
  }
  for (const text of ['綁定狀態', '绑定状态', '會員中心']) {
    assert.equal(parseLineUserText(text).kind, 'status');
  }
  assert.equal(parseLineUserText('加入會員').kind, 'bind_help');
});

it('rejects before checkout or registration and removes the identifier-based writer', () => {
  const handler = readFileSync('lib/line/handle-event.ts', 'utf8');
  const writer = readFileSync('lib/line/bind-customer.ts', 'utf8');
  assert.doesNotMatch(handler + writer, /bindLineUserToCustomer/);
  const guard = handler.indexOf("if (parsed.kind === 'bind')");
  assert.ok(guard > 0 && guard < handler.indexOf('await handleLineShopMessage('));
  assert.ok(guard < handler.indexOf('await handleRegisterFlowMessage('));
  assert.match(handler.slice(guard), /^if [^{]+\{\s*await replyLineText\(replyToken, '[^']+'\);\s*return;\s*\}/);
});
