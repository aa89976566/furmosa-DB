import { isLineIdTokenUsable } from '../../lib/line/id-token-client';
import { clearPath, directReceipt } from '../../lib/line/receipt-launch';
import { refillReturn } from '../../lib/line/refill-return';
import { markEntryClock, stopEntryClock } from '../../lib/line/preview-entry-clock';
import { memberEntries } from '../../app/liff/register/member-return';
import type { serializeOrder } from '../../lib/refill/service';

type Receipt = ReturnType<typeof serializeOrder> & {
  pickupPoints?: 'credited' | 'review' | 'available'; pickupBalance?: number;
};
type Launch = {
  path: string; primary: boolean;
  ready: Promise<{ isLoggedIn(): boolean; getIDToken(): string | null }>;
};

function showOrder(order: Receipt, path: string) {
  const panel = document.getElementById('receipt')!;
  const rows = panel.querySelector('dl')!;
  function row(label: string, value: string) {
    const item = document.createElement('div');
    const key = document.createElement('dt');
    const content = document.createElement('dd');
    key.textContent = label;
    content.textContent = value;
    item.append(key, content);
    rows.append(item);
  }
  panel.querySelector('h2')!.textContent = '已領取';
  panel.querySelector('strong')!.textContent = order.merchantName;
  row('預購品項', order.requestedFlavour?.name ?? '—');
  const flavour = order.deliveredFlavour;
  if (flavour) row('實際領取', flavour.name + (flavour.weightGrams > 0 ? ' ' + flavour.weightGrams + 'g' : '') +
    (order.deliveredQuantity ? ' × ' + order.deliveredQuantity + ' 罐' : ''));
  if (order.petName?.trim()) row('毛孩', order.petName);
  row('已付款', 'NT$' + order.totalAmount);
  row('預購編號', order.id);
  const points = document.getElementById('points')!;
  const profile = document.getElementById('profile') as HTMLAnchorElement;
  profile.href = memberEntries.profile.path;
  profile.textContent = '回會員中心';
  if (order.pickupPoints === 'credited') {
    points.textContent = '這罐曾獲得 1 點。';
    if (typeof order.pickupBalance === 'number' && Number.isSafeInteger(order.pickupBalance) && order.pickupBalance >= 0) {
      points.textContent += '本店目前可用 ' + order.pickupBalance + ' 點。';
      profile.textContent = '查看我的點數';
    }
  } else if (order.pickupPoints === 'available') {
    points.textContent = '領取後輸入新罐的 8 位序號，驗證成功可得 1 點。';
    profile.href = path;
    profile.textContent = '開啟序號登錄';
  } else {
    points.textContent = '這罐的集點紀錄需要確認，請聯絡匠寵。';
  }
  document.getElementById('status')!.hidden = true;
  panel.hidden = points.hidden = profile.hidden = false;
  const clock = document.getElementById('clock')!;
  clock.textContent = '正在確認載入時間…';
  // Count a paint only after the actual order and amount are visible.
  window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
    if (!panel.isConnected || panel.hidden) return;
    markEntryClock('paint', result => {
      clock.textContent = '測試版 ' + clock.dataset.build + ' · ' + (result ?
        (result.total / 1000).toFixed(2) + ' 秒 · ' + (result.status === 204 ? '已記錄' : '未收到確認') : '計時資料不完整');
    });
  }));
}

// No session or order data is persisted. Reuse this document's single SDK init,
// then fetch once with the same member verification as the full application.
export async function openCollectedReceipt(launch: Launch) {
  const current = new URL(window.location.href);
  const { orderId, path } = refillReturn(current.searchParams);
  if (!orderId || !path || path !== launch.path || launch.primary || !directReceipt(current.searchParams)) return;
  const retry = document.getElementById('retry') as HTMLAnchorElement;
  const status = document.getElementById('status')!;
  retry.href = path;
  let reading = false;
  let left = false;
  const slow = window.setTimeout(() => {
    if (!reading) status.textContent = '正在確認 LINE 身分，請稍候，不用再點。';
  }, 2000);
  const request = new AbortController();
  const deadline = window.setTimeout(() => request.abort(), 15000);
  const validPath = () => {
    const now = new URL(window.location.href);
    return now.origin === current.origin && now.pathname === current.pathname &&
      refillReturn(now.searchParams).path === path && !request.signal.aborted;
  };
  window.addEventListener('pagehide', () => {
    left = true;
    stopEntryClock('left');
    request.abort();
    document.getElementById('receipt')!.hidden = true;
    document.getElementById('points')!.hidden = true;
    document.getElementById('profile')!.hidden = true;
    status.hidden = false;
    status.removeAttribute('data-loading');
    status.textContent = '請重新開啟原單。';
    retry.hidden = false;
  }, {once:true});
  try {
    // Wake the same function without a customer, an order ID or a DB read.
    void window.fetch('/api/refill/orders/preview-warm', {
      method:'HEAD', cache:'no-store', mode:'same-origin', redirect:'error', referrerPolicy:'no-referrer',
      signal:request.signal, priority:'low',
    }).catch(() => {});
    // Aborting fetch alone cannot interrupt a hung LINE initialization.
    const interrupted = new Promise<never>((_, reject) => {
      request.signal.addEventListener('abort', () => reject(Error('stopped')), {once:true});
    });
    const sdk = await Promise.race([launch.ready, interrupted]);
    const idToken = sdk.isLoggedIn() && sdk.getIDToken();
    if (!idToken || !isLineIdTokenUsable(idToken) || !validPath()) throw Error();
    clearPath();
    reading = true;
    status.textContent = '正在讀取原單…';
    markEntryClock('read');
    const response = await window.fetch('/api/refill/orders/' + encodeURIComponent(orderId), {
      method:'POST', cache:'no-store', mode:'same-origin', redirect:'error', referrerPolicy:'origin',
      signal:request.signal, priority:'high', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({idToken, view:'collected'}),
    });
    if (!response.ok) throw Error();
    const order: Receipt | undefined = (await response.json())?.order;
    if (!validPath() || order?.id !== orderId || order.status !== 'completed' || !order.paidAt ||
        order.paymentPending || order.paymentReview || !Number.isSafeInteger(order.totalAmount)) throw Error();
    markEntryClock('response');
    retry.hidden = true;
    showOrder(order, path);
  } catch {
    if (left) return;
    status.removeAttribute('data-loading');
    if (request.signal.aborted) {
      stopEntryClock(reading ? 'read-timeout' : 'init-timeout');
      status.textContent = reading ? '讀取原單逾時，請重新開啟原單。' : 'LINE 身分確認逾時，請重新開啟原單。';
    } else {
      stopEntryClock(reading ? 'read-failed' : 'init-failed');
      status.textContent = '暫時無法確認這筆領取紀錄，請重新開啟原單。';
    }
    retry.hidden = false;
  } finally {
    window.clearTimeout(slow);
    window.clearTimeout(deadline);
    request.abort();
  }
}
