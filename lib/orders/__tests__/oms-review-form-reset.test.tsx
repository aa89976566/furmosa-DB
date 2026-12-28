import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import type { ReviewDraft } from '../review-policy';

// Exercise React 19's real form action/reset lifecycle; a static render misses this bug.
const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost' });
for (const key of ['window', 'document', 'HTMLElement', 'HTMLFormElement', 'HTMLInputElement', 'Event', 'MouseEvent', 'FormData']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
}
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
const React = require('react');
Object.assign(globalThis, { React, IS_REACT_ACT_ENVIRONMENT: true });
const { act, createElement } = React;
const { createRoot } = require('react-dom/client');
const submissions: Record<string, FormDataEntryValue>[] = [];
const navigation: string[] = [];
let refreshes = 0;
let outcome: 'check' | 'blocked' | 'ship' | 'disconnected' | 'stale' | 'payment-reload' = 'check';
const actionStub = {
  requestOmsReview: async (form: FormData) => {
    submissions.push(Object.fromEntries(form.entries()));
    if (outcome === 'stale') throw new Error('Server Action "old-action" was not found on the server.');
    if (outcome === 'disconnected') throw new Error('Failed to fetch');
    if (outcome === 'payment-reload') return {
      ok: false, action: 'check', omsStatus: null, kind: 'error', blockers: [], next: null,
      paymentRecordedNeedsReload: true, confirmedPaymentSourceHash: 'paid-source',
      message: '已確認收款，訂單仍在待審核。請重新載入訂單後繼續。',
    };
    return {
      ok: outcome !== 'blocked', action: outcome === 'ship' ? 'ship' : form.get('action'),
      omsStatus: outcome === 'ship' ? 'FULFILLMENT_PENDING' : 'REVIEW',
      message: outcome === 'blocked' ? '請確認重複訂單' : '檢查通過',
      blockers: outcome === 'blocked' ? ['請確認重複訂單'] : [],
      kind: outcome === 'blocked' ? 'blocked' : 'success',
      next: outcome === 'ship' ? { label: '前往運輸區', href: '/shipments?s=test' } : null,
    };
  },
};
const internal = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
const originalLoad = internal._load.bind(Module);
internal._load = (request: unknown, ...rest: unknown[]) => {
  if (String(request).includes('review-request')) return actionStub;
  if (request === 'next/navigation') return { useRouter: () => router };
  return originalLoad(request, ...rest);
};
const router = { refresh() { refreshes++; }, push(href: string) { navigation.push(href); } };
const { OmsReviewForm } = require('../../../components/orders/oms-review-form');
const draft: ReviewDraft = {
  lines: [], method: '', temperature: 'ambient', recipient: '測試收件人', phone: '0912345678',
  address: '測試門市地址', storeId: '123456', storeName: '測試門市',
  giftsConfirmed: false, duplicateConfirmed: false,
};
const sourceSummary = {
  paymentLabel: '已付款', paymentTone: 'ready', total: '165', currency: 'TWD',
  recipient: draft.recipient, phone: draft.phone, address: draft.address, shippingLabel: '', items: [],
};

test('review retains shipping selection through repeated checks and approval', async () => {
  const container = document.getElementById('root')!;
  const root = createRoot(container);
  const field = (name: string) => container.querySelector(`[name="${name}"]`) as HTMLInputElement;
  const submit = async (value: string) => {
    const button = container.querySelector(`button[value="${value}"]`) as HTMLButtonElement;
    assert.ok(button);
    if (!button.formNoValidate) {
      assert.equal((container.querySelector('form') as HTMLFormElement).checkValidity(), true);
    }
    await act(async () => {
      const form = container.querySelector('form') as HTMLFormElement;
      // JSDOM requestSubmit does not implement the submitter's formNoValidate.
      // Dispatch the browser's submit event for that button, keeping React's real action lifecycle.
      if (button.formNoValidate) {
        form.dispatchEvent(new dom.window.SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button }));
      } else {
        form.requestSubmit(button);
      }
    });
  };
  try {
    // Address corrections must reach the server even while delivery is unresolved.
    await act(async () => root.render(createElement(OmsReviewForm, {
      key: 'address-only', orderId: 'test-order', sourceHash: 'same-source', status: 'REVIEW',
      draft: { ...draft, method: '', storeId: '', storeName: '' }, sourceSummary,
    })));
    const form = container.querySelector('form') as HTMLFormElement;
    const check = container.querySelector('button[value="check"]') as HTMLButtonElement;
    const approve = container.querySelector('button[value="approve"]') as HTMLButtonElement;
    assert.equal(form.checkValidity(), false, 'delivery method is still unresolved');
    assert.equal(check.textContent, '儲存配送並檢查');
    assert.equal(check.formNoValidate, true, 'saving a correction must bypass native required checks');
    assert.equal(approve.formNoValidate, false, 'confirmation must retain native validation');
    field('address').value = 'HQ 更正後地址';
    outcome = 'blocked';
    const refreshesBeforeSave = refreshes;
    await submit('check');
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].address, 'HQ 更正後地址');
    assert.equal(submissions[0].method, '');
    assert.equal(field('address').value, 'HQ 更正後地址');
    assert.ok(refreshes > refreshesBeforeSave, 'a saved check must refresh even when approval has blockers');
    await act(async () => form.requestSubmit(approve));
    assert.equal(submissions.length, 1, 'an incomplete draft cannot be confirmed');
    const refreshesBeforeSecondSave = refreshes;
    field('address').value = 'HQ 再次更正後地址';
    await submit('check');
    assert.equal(submissions[1].address, 'HQ 再次更正後地址');
    assert.ok(refreshes > refreshesBeforeSecondSave, 'each saved check refreshes even with identical blocker status');

    for (const method of ['convenience', 'home']) {
      submissions.length = 0;
      navigation.length = 0;
      await act(async () => root.render(createElement(OmsReviewForm, {
        key: method, orderId: 'test-order', sourceHash: 'same-source', status: 'REVIEW', draft, sourceSummary,
      })));
      assert.equal(field('method').value, 'convenience', 'known pickup details retain 7-11 without reselection');
      await act(async () => {
        field('method').value = method;
        field('method').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
      if (method === 'home') {
        assert.equal(field('address').value, '', 'switching to home delivery must clear the pickup address');
      }
      await act(async () => {
        field('address').value = 'HQ 補正地址';
        if (method === 'convenience') {
          const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
          setter.call(field('storeName'), '新門市');
          field('storeName').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        }
      });
      if (method === 'convenience') {
        assert.equal(field('storeId').value, '', 'changing the store must clear its former ID');
      }
      outcome = 'check';
      await submit('check');
      assert.equal(submissions[0].method, method);
      assert.equal(field('method').value, method, 'React action must not reset method to 請選擇');
      assert.equal(field('address').value, 'HQ 補正地址', 'HQ corrections must survive a completed action');

      outcome = 'blocked';
      await submit('approve');
      assert.equal(field('method').value, method, 'blocked approval must preserve shipping');
      assert.equal(field('address').value, 'HQ 補正地址');
      outcome = 'check';
      await submit('check');
      assert.equal(field('method').value, method, 'checking again must not restart the selection loop');
      outcome = 'stale';
      await submit('approve');
      assert.ok(container.textContent?.includes('系統已更新，這個頁面已過期'));
      assert.equal(container.querySelector('a[href="/orders/test-order"]')?.textContent, '重新載入訂單並核對狀態');
      assert.equal(field('address').value, 'HQ 補正地址');
      outcome = 'disconnected';
      await submit('approve');
      assert.ok(container.textContent?.includes('連線中斷，尚未確認操作結果'));
      assert.equal(field('address').value, 'HQ 補正地址', 'transport errors must keep the entered draft');
      outcome = 'ship';
      await submit('approve');
      assert.equal(submissions.length, 6, 'all actions must reach the JSON review transport');
      assert.ok(submissions.every(row => row.method === method && row.address === 'HQ 補正地址'));
      if (method === 'convenience') {
        assert.ok(submissions.every(row => row.storeName === '新門市' && row.storeId === ''));
      }
      assert.deepEqual(navigation, [], 'committed feedback must remain visible until the shipping link is opened');
      assert.ok(container.textContent?.includes('檢查通過'));
      assert.equal(container.querySelector('a[href="/shipments?s=test"]')?.textContent, '前往運輸區');
    }

    const unpaidSummary = { ...sourceSummary, paymentLabel: '未付款', paymentTone: 'hold' };
    const renderUnpaid = (canManagePayment: boolean) => act(async () => root.render(createElement(OmsReviewForm, {
      key: String(canManagePayment), orderId: 'test-order', sourceHash: 'same-source', status: 'REVIEW',
      draft, sourceSummary: unpaidSummary, canManagePayment,
    })));
    await renderUnpaid(false);
    assert.equal(container.querySelector('button[value="confirm-payment"]'), null);
    await renderUnpaid(true);
    submissions.length = 0;
    outcome = 'payment-reload';
    await submit('confirm-payment');
    assert.equal(submissions[0].action, 'confirm-payment');
    assert.equal(container.querySelector('button[value="confirm-payment"]'), null);
    assert.ok(container.textContent?.includes('已確認收款，訂單仍在待審核'));
    assert.ok(container.querySelector('a[href="/orders/test-order"]'));
    assert.ok((container.querySelector('button[value="check"]') as HTMLButtonElement).disabled);
    assert.ok((container.querySelector('button[value="approve"]') as HTMLButtonElement).disabled);
    await submit('check');
    assert.equal(submissions.length, 1, 'a stale form must not submit again after payment has been recorded');
  } finally {
    await act(async () => root.unmount());
    internal._load = originalLoad;
    dom.window.close();
  }
});
