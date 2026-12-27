'use client';

import { MemberPreorderList } from './member-preorder-list';
import type { MemberPreorder } from '@/lib/refill/member-preorders';
import Image from 'next/image';
import { useCallback, useEffect, useRef, useState, type MouseEventHandler } from 'react';
import { ProfileBody } from '../profile/profile-client';
import { markEntryClock, type EntryReport } from '@/lib/line/preview-entry-clock';
import { LiffShell } from '@/components/liff/liff-shell';
import { LiffStatus } from '@/components/liff/liff-status';
import { Button } from '@/components/ui/button';
import { REFILL_COPY } from '@/lib/refill/copy';
import { MemberLinkHelp } from '../register/member-link-help';
import { isExpiredLogin, MemberRetry } from '../register/member-query';
import { memberEntries } from '../register/member-return';

type Props = {
  liffId: string; reconnectPath: string; orderId: string | null;
  inlineReceipt?: boolean;
  previewBuild?: string;
  missingOrder: boolean; paymentAvailable: boolean;
};
type Flavour = { id: string; available: boolean; code: string; name: string; imageUrl: string | null; size: string; description: string; fulfillmentNote: string };
type Eligibility = {
  hasAvailableJar?: boolean;
  recoveredOrderId?: string | null;
  cardTrial?: { member: string; allowed: boolean; priorOrderId?: string; trialOrderId?: string };
  registered: boolean; customerName: string; petName: string | null; hasIssuedJar: boolean;
  orderType: 'first' | 'exchange'; amount: number; message: string | null;
  store: { merchantId: string; merchantCode: string; name: string };
  flavours: Flavour[]; openOrders: MemberPreorder[]; moreOpenOrders?: boolean;
};
type OrderView = {
  previewPhoneDraft?: boolean;
  extraPaymentRestricted?: boolean;
  merchantId: string;
  canSelectAnotherFlavour: boolean;
  pickupPoints?: 'available' | 'credited' | 'review';
  pickupBalance?: number;
  canCheckPickup?: boolean;
  extraAmount: number;
  id: string; status: string; orderType: string; deliveryMode: string; totalAmount: number; petName: string | null;
  canPay: boolean; canCancel: boolean; paymentPending: boolean; paymentReview?: boolean; extraDueAmount: number;
  deliveredFlavour?: { id: string; name: string; weightGrams: number } | null;
  deliveredQuantity?: number | null;
  merchantName: string; requestedFlavour: { id: string; name: string; weightGrams: number } | null;
};
type Step = 'load' | 'eligibility-error' | 'orders' | 'reconnect' | 'register' | 'store' | 'pick' | 'confirm' | 'handoff' | 'resume' | 'confirming' | 'review' | 'view' | 'closed' | 'error';
type Lookup = { id: string; attempt: number; notice?: string; manual?: boolean; blocked?: 'stock' | 'store'; retriedRead?: boolean };

// Only query our authenticated order detail endpoint. A browser return never
// starts checkout or decides whether money was received.
const refreshDelays = [3_000, 5_000, 10_000, 15_000, 30_000];
const orderRequestTimeout = 45_000;

// LINE can restore the old document from the back/forward cache or just
// foreground it. Both events may fire for one return. Only resume a read,
// never a form submission. An uninterrupted visible page keeps its deadline.
function waitForVisibleCheckout(read: () => void, delay?: number, submitting = false) {
  let away = document.visibilityState === 'hidden';
  let disposed = false;
  let timer: number | undefined;
  function pause() {
    away = true;
    if (timer !== undefined) window.clearTimeout(timer);
  }
  function finish() {
    if (disposed || document.visibilityState === 'hidden') return;
    dispose();
    read();
  }
  function show(event: PageTransitionEvent) {
    // A very fast pending read can finish between visible and pageshow.
    // Only the original form may consume a persisted show without a hide.
    if (away || (submitting && event.persisted)) finish();
  }
  function visibility() {
    if (document.visibilityState === 'hidden') pause();
    else if (away) finish();
  }
  function dispose() {
    disposed = true;
    if (timer !== undefined) window.clearTimeout(timer);
    window.removeEventListener('pagehide', pause);
    window.removeEventListener('pageshow', show);
    document.removeEventListener('visibilitychange', visibility);
  }
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', show);
  document.addEventListener('visibilitychange', visibility);
  if (!away && delay !== undefined) timer = window.setTimeout(finish, delay);
  return dispose;
}

function orderStep(order: OrderView): Step {
  if (order.paymentReview && !['paid_waiting_return', 'old_container_verified', 'completed'].includes(order.status)) {
    return 'review';
  }
  if (['cancelled', 'expired'].includes(order.status)) return 'closed';
  if (order.status === 'awaiting_extra_payment') return order.extraDueAmount === 30 ? 'view' : 'error';
  if (['paid_waiting_return', 'old_container_verified', 'completed'].includes(order.status)) return 'view';
  if (order.paymentPending || order.status === 'payment_pending') return 'confirming';
  if (['draft', 'payment_failed'].includes(order.status)) return 'resume';
  return 'error';
}

// A direct link can outlive cancellation or the creation of a different order.
// Only replace it after the server has identified the customer's order.
function rememberOrder(id: string | null) {
  if (id !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return;
  const path = id ? '/liff/refill?orderId=' + encodeURIComponent(id) : '/liff/refill';
  try {
    window.history.replaceState(window.history.state, '', path);
  } catch { /* An embedded browser may block history updates. Keep the verified order on screen. */ }
}

function newCheckoutKey() {
  return `line-refill-${typeof crypto !== 'undefined' ? crypto.randomUUID() : Date.now()}`;
}

export function LiffRefillClient(props: Props) {
  // Keep the initialized LIFF shell for a receipt → points tap. The profile
  // still verifies the token and fetches live balances; nothing is prefetched.
  const [profile, setProfile] = useState(false);
  useEffect(() => {
    if (!props.orderId && !props.inlineReceipt) return;
    const onPop = () => setProfile(window.location.pathname + window.location.search === memberEntries.profile.path);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [props.orderId, props.inlineReceipt]);
  const openInShell = (target: string): MouseEventHandler<HTMLAnchorElement> => event => {
    if ((!props.orderId && !props.inlineReceipt) || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    try {
      if (window.location.pathname + window.location.search !== target) {
        window.history.pushState(null, '', target);
      }
    } catch { return; } // Leave the normal link usable in a restricted webview.
    event.preventDefault();
    setProfile(target === memberEntries.profile.path);
    document.documentElement.scrollTop = 0;
  };
  return (
    <LiffShell liffId={props.liffId} title={profile ? '會員中心' : '換罐預購'} variant="sunny" reconnectPath={props.reconnectPath} restoreRefillOrder={props.inlineReceipt ? 'inline' : true}>
      {({ idToken, resumedOrderId }) => {
        const orderId = props.orderId ?? resumedOrderId ?? null;
        // Remount the existing read flow. No receipt data survives the trip to the profile.
        if (profile) return <ProfileBody idToken={idToken} intent="profile"
          inlineReceipt={props.inlineReceipt && orderId ? {
            id: orderId, onClick: openInShell('/liff/refill?orderId=' + encodeURIComponent(orderId)),
          } : undefined} />;
        return <RefillFlow key={props.reconnectPath} idToken={idToken} openPoints={openInShell(memberEntries.profile.path)}
          {...props} orderId={orderId} />;
      }}
    </LiffShell>
  );
}

function RefillFlow({ idToken, orderId, missingOrder, paymentAvailable, openPoints, inlineReceipt, previewBuild }: Props & { idToken: string; openPoints: MouseEventHandler<HTMLAnchorElement> }) {
  const [step, setStep] = useState<Step>('load');
  const [lookup, setLookup] = useState<Lookup | null>(orderId ? { id: orderId, attempt: 0 } : null);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [elig, setElig] = useState<Eligibility | null>(null);
  const [eligibilityAttempt, setEligibilityAttempt] = useState(0);
  const [keptOrder, setKeptOrder] = useState<{ id: string; flavourId?: string } | null>(null);
  const [selectedOrderType, setSelectedOrderType] = useState<'first' | 'exchange' | null>(null);
  const [selectedFlavourId, setSelectedFlavourId] = useState<string | null>(null);
  const [expandedFlavourId, setExpandedFlavourId] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [busy, setBusy] = useState(false);
  const paymentInFlight = useRef(false);
  const stopHandoff = useRef<(() => void) | null>(null);
  useEffect(() => () => { stopHandoff.current?.(); }, []);
  const [idempotencyKey, setIdempotencyKey] = useState(newCheckoutKey);
  const [previewPriorOrderId, setPreviewPriorOrderId] = useState<string>();
  const [timing, setTiming] = useState<EntryReport>();

  useEffect(() => {
    if (!orderId || order?.id !== orderId || step !== 'view' ||
        !(order.status === 'completed' || (inlineReceipt && order.status === 'paid_waiting_return')) ||
        typeof window.requestAnimationFrame !== 'function') return;
    // Measure only the authenticated receipt after it has a frame.
    let active = true;
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => markEntryClock('paint', inlineReceipt ? result => {
        if (active) setTiming(result);
      } : undefined));
    });
    return () => { active = false; window.cancelAnimationFrame(frame); };
  }, [orderId, order?.id, order?.status, step, inlineReceipt]);

  const loadEligibility = useCallback(async (checkoutKey?: string, signal?: AbortSignal) => {
    setError(null);
    const res = await fetch('/api/refill/eligibility', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken, checkoutKey }),
      signal: signal ?? AbortSignal.timeout(orderRequestTimeout),
    });
    const data = await res.json().catch(() => null);
    if (signal?.aborted) throw new Error(REFILL_COPY.genericError);
    if (isExpiredLogin(res.status, data?.error)) { setStep('reconnect'); return null; }
    if (!data) throw new Error(REFILL_COPY.genericError);
    if (res.status === 404 && data.code === 'NOT_REGISTERED') { setStep('register'); return null; }
    if (res.status === 409 && data.code === 'STORE_NOT_BOUND') { setStep('store'); return null; }
    if (res.status === 409 && data.code === 'STORE_NOT_READY') {
      setLookup(null);
      setError(data.error ?? REFILL_COPY.genericError);
      setStep('error');
      return null;
    }
    if (!res.ok) throw new Error(data.error ?? REFILL_COPY.genericError);
    setElig(data as Eligibility);
    return data as Eligibility;
  }, [idToken]);

  useEffect(() => {
    if (!lookup) return;
    let cancelled = false;
    let timer: number | undefined;
    let stopWaiting: (() => void) | undefined;
    const { id, attempt } = lookup;
    const request = new AbortController();
    const deadline = setTimeout(() => request.abort(), orderRequestTimeout);
    setChecking(true);
    setCheckResult('');
    (async () => {
      try {
        if (id === orderId) markEntryClock('read');
        const res = await fetch(`/api/refill/orders/${encodeURIComponent(id)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
          signal: request.signal, cache: 'no-store',
        });
        const data = await res.json().catch(error => {
          if (res.ok) throw error;
          return null;
        });
        if (cancelled) return;
        if (request.signal.aborted) throw new Error('Order read interrupted');
        if (isExpiredLogin(res.status, data?.error)) {
          setOrder(null);
          setStep('reconnect');
          return;
        }
        if (!res.ok || data?.order?.id !== id) {
          setOrder(null);
          setStep('error');
          setError(res.status === 404 ? '找不到這筆預購，請確認登入的 LINE 帳號。' : '無法確認原預購，請稍後再查詢。');
          return;
        }
        const current = data.order as OrderView;
        if (id === orderId && (current.status === 'completed' ||
            (inlineReceipt && current.status === 'paid_waiting_return'))) markEntryClock('response');
        const nextStep = orderStep(current);
        setError(nextStep === 'error' ? '暫時無法確認預購款項，請聯絡匠寵。' : (lookup.blocked && nextStep !== 'resume' ? null : lookup.notice ?? null));
        setOrder(current);
        setStep(nextStep);
        const pending = nextStep === 'confirming' ||
          (nextStep === 'view' && current.status === 'awaiting_extra_payment' && current.paymentPending);
        if (lookup.manual) {
          if (pending) setCheckResult('已查詢，仍在確認付款，請勿重複付款。');
          else if (current.status === 'paid_waiting_return') setCheckResult('已確認，仍待領取。');
          else if (current.status === 'old_container_verified') setCheckResult('已確認空罐，請向店員領取新罐。');
          else if (current.status === 'awaiting_extra_payment') setCheckResult('已查詢，仍待補差額。');
        }
        if (pending && inlineReceipt) {
          stopWaiting = waitForVisibleCheckout(() => {
            if (!cancelled) setLookup({ id, attempt: Math.min(attempt + 1, refreshDelays.length) });
          }, refreshDelays[attempt]);
        } else if (pending && attempt < refreshDelays.length) {
          timer = window.setTimeout(() => setLookup({ id, attempt: attempt + 1 }), refreshDelays[attempt]);
        }
      } catch {
        if (cancelled) return;
        // Only retry the very first interrupted detail read. Never repeat a
        // checkout, user action, authorization failure or background poll.
        if (orderId === id && !lookup.retriedRead && !lookup.manual && !lookup.notice && attempt === 0) {
          setCheckResult('連線中斷，正在重新讀取這筆預購…');
          timer = window.setTimeout(() => setLookup({ ...lookup, retriedRead: true }), 800);
          return;
        }
        setStep('error');
        setError('暫時讀不到這筆預購。重新讀取不會建立訂單或扣款。');
      } finally {
        clearTimeout(deadline);
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
      stopWaiting?.();
      clearTimeout(deadline);
      request.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [idToken, lookup, orderId, inlineReceipt]);

  const showEligibility = useCallback((current: Eligibility, afterCancel = false) => {
    const open = current.openOrders;
    if (!Array.isArray(open) || (!open.length && current.moreOpenOrders)) throw new Error(REFILL_COPY.genericError);
    if (open.length > 1 || current.moreOpenOrders || (afterCancel && open.length)) {
      setStep('orders');
    } else if (open.length === 1) {
      setLookup({ id: open[0].id, attempt: 0 });
    } else if (current.flavours.length === 0) {
      setError('目前沒有可預購的換罐品項，請稍後再試。');
      setStep('error');
    } else {
      setStep('pick');
    }
  }, []);

  useEffect(() => {
    if (orderId || missingOrder) return;
    let cancelled = false;
    const request = new AbortController();
    const deadline = setTimeout(() => request.abort(), orderRequestTimeout);
    (async () => {
      try {
        const current = await loadEligibility(undefined, request.signal);
        if (cancelled || !current) return;
        showEligibility(current);
      } catch {
        if (!cancelled) setStep('eligibility-error');
      } finally {
        clearTimeout(deadline);
      }
    })();
    return () => { cancelled = true; clearTimeout(deadline); request.abort(); };
  }, [loadEligibility, orderId, missingOrder, showEligibility, eligibilityAttempt]);

  function checkOriginal(id: string, notice?: string, blocked?: Lookup['blocked']) {
    setStep('load');
    setLookup({ id, attempt: 0, notice, blocked });
  }

  async function goToPayment(existingOrder?: OrderView) {
    if (!paymentAvailable || paymentInFlight.current || stopHandoff.current || (!existingOrder && (!selectedFlavourId || !selectedOrderType))) return;
    const topup = existingOrder?.status === 'awaiting_extra_payment';
    if (existingOrder && (checking || !existingOrder.canPay || existingOrder.paymentPending ||
        orderStep(existingOrder) !== (topup ? 'view' : 'resume'))) return;
    paymentInFlight.current = true;
    setBusy(true); setError(null);
    let activeOrder = existingOrder;
    let awaitingCreation = false;
    try {
      if (!activeOrder) {
        awaitingCreation = true;
        const createRes = await fetch('/api/refill/orders', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken, requestedFlavourId: selectedFlavourId, requestedOrderType: selectedOrderType, idempotencyKey, previewPriorOrderId }),
          signal: AbortSignal.timeout(orderRequestTimeout),
        });
        // A server or proxy error can happen after commit, even before JSON.
        if (createRes.status >= 500) throw new Error('Unconfirmed order creation');
        const created = await createRes.json();
        if (createRes.ok && !created?.order?.id) throw new Error('Missing order reference');
        awaitingCreation = false;
        if (createRes.status === 409 &&
            (created.code === 'FLAVOUR_OUT_OF_STOCK' || created.code === 'NO_RETURNABLE_JAR')) {
          setSelectedFlavourId(null);
          setExpandedFlavourId(null);
          setStep('load');
          try {
            const refreshed = await loadEligibility();
            if (!refreshed) return;
            if (refreshed.store.merchantId !== elig?.store.merchantId || previewPriorOrderId) {
              setError('預購條件已變更，請回會員中心查看原預購。');
              setStep('error');
              return;
            }
            if (keptOrder) {
              setElig({ ...refreshed, flavours: refreshed.flavours.filter(f => f.id !== keptOrder.flavourId) });
            }
            const jarChanged = created.code === 'NO_RETURNABLE_JAR' ||
              (selectedOrderType === 'exchange' && !(refreshed.hasAvailableJar ?? refreshed.hasIssuedJar));
            if (jarChanged) setSelectedOrderType(null);
            setStep('pick');
            setError(jarChanged ? '空罐狀態已變更，請重新選擇方式和口味。' : '這款剛售完，請改選有庫存的口味。');
          } catch {
            setError('暫時無法更新空罐和庫存。請回會員中心查看預購。');
            setStep('error');
          }
          return;
        }
        if (createRes.status === 409 && created.code === 'STORE_NOT_READY') {
          setError(created.error ?? REFILL_COPY.genericError);
          setStep('error');
          return;
        }
        if (!createRes.ok) throw new Error(created.error ?? REFILL_COPY.genericError);
        const createdOrder = created.order as OrderView;
        rememberOrder(createdOrder.id);
        activeOrder = createdOrder;
        setOrder(createdOrder);
        if (createdOrder.id === previewPriorOrderId || created.reused || createdOrder.status !== 'draft' || createdOrder.paymentPending || !createdOrder.canPay) {
          checkOriginal(createdOrder.id);
          return;
        }
        if (createdOrder.requestedFlavour?.id !== selectedFlavourId ||
            createdOrder.orderType !== selectedOrderType ||
            createdOrder.totalAmount !== (selectedOrderType === 'exchange' ? 99 : 129)) {
          setError('已找回原預購，請確認下方資料後再付款。');
          setStep('resume');
          return;
        }
      }
      const endpoint = topup ? 'extra-payment' : 'payment';
      const payRes = await fetch(`/api/refill/orders/${encodeURIComponent(activeOrder.id)}/${endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(orderRequestTimeout),
      });
      if (payRes.status >= 500) {
        checkOriginal(activeOrder.id, '暫時無法開啟綠界，請先確認這筆預購的付款狀態。');
        return;
      }
      const pay = await payRes.json();
      if (payRes.status === 409 && ['PAYMENT_PENDING', 'ALREADY_PAID', 'INVALID_STATUS'].includes(pay.code)) {
        checkOriginal(activeOrder.id);
        return;
      }
      if (payRes.status === 409 && (pay.code === 'FLAVOUR_OUT_OF_STOCK' || pay.code === 'STORE_NOT_READY')) {
        // Reload the order before offering cancellation. A concurrent payment
        // overrides the stale stock notice and must never offer another charge.
        checkOriginal(activeOrder.id, pay.error ?? REFILL_COPY.genericError,
          pay.code === 'FLAVOUR_OUT_OF_STOCK' ? 'stock' : 'store');
        return;
      }
      if (!payRes.ok) {
        checkOriginal(activeOrder.id, pay.error ?? REFILL_COPY.genericError);
        return;
      }
      const wrongAmount = topup ? pay.amount !== activeOrder.extraDueAmount : pay.amount !== activeOrder.totalAmount;
      if (((inlineReceipt || activeOrder.previewPhoneDraft || elig?.cardTrial) && pay.checkout.paymentUrl !== 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5') ||
          wrongAmount || pay.checkout.fields.TotalAmount !== String(pay.amount) ||
          pay.checkout.fields.CustomField1 !== activeOrder.id) {
        checkOriginal(activeOrder.id, '付款金額或訂單編號不符，請聯絡匠寵確認。');
        return;
      }
      document.getElementById('refill-ecpay-checkout')?.remove();
      const form = document.createElement('form');
      form.id = 'refill-ecpay-checkout';
      form.hidden = true;
      form.method = 'POST'; form.action = pay.checkout.paymentUrl;
      for (const [key, value] of Object.entries(pay.checkout.fields as Record<string, string>)) {
        const input = document.createElement('input'); input.type = 'hidden'; input.name = key; input.value = value; form.appendChild(input);
      }
      document.body.appendChild(form);
      if (inlineReceipt) {
        const id = activeOrder.id;
        // Arm before submit so even an immediate pagehide can pause the
        // fallback. A full reload also lands on this exact order.
        rememberOrder(id);
        setLookup(null);
        setStep('handoff');
        stopHandoff.current = waitForVisibleCheckout(() => {
          stopHandoff.current = null;
          form.remove();
          checkOriginal(id);
        }, 8_000, true);
      }
      form.submit();
      if (!inlineReceipt) checkOriginal(activeOrder.id);
    } catch (err) {
      if (stopHandoff.current) {
        stopHandoff.current();
        stopHandoff.current = null;
        document.getElementById('refill-ecpay-checkout')?.remove();
      }
      if (activeOrder) {
        checkOriginal(activeOrder.id, '無法確認付款頁是否已開啟，請先查詢原預購。');
      } else if (awaitingCreation) {
        // The insert can commit after the browser gives up. Read only. Never
        // submit another order or start a payment from an ambiguous response.
        setStep('load');
        try {
          const current = await loadEligibility(previewPriorOrderId ? undefined : idempotencyKey);
          if (!current) return;
          const original = previewPriorOrderId
            ? current.cardTrial?.allowed && current.cardTrial.trialOrderId
            : current.recoveredOrderId;
          if (original && original !== previewPriorOrderId && !elig?.openOrders.some(o => o.id === original)) {
            rememberOrder(original);
            checkOriginal(original, '已找回剛才的預購，請確認品項與金額。');
            return;
          }
        } catch { /* Do not retry a write when the status check also fails. */ }
        setError('暫時無法確認預購結果。請先到會員中心查看，請勿重複下單。');
        setStep('error');
      } else {
        setError(err instanceof Error ? err.message : REFILL_COPY.genericError);
        setStep('confirm');
      }
    } finally {
      paymentInFlight.current = false;
      setBusy(false);
    }
  }

  async function chooseAnotherFlavour() {
    if (!order?.canCancel || !order.canSelectAnotherFlavour || orderStep(order) !== 'resume' ||
        !order.requestedFlavour?.id || checking || lookup?.blocked || paymentInFlight.current) return;
    paymentInFlight.current = true;
    try {
      // Direct links load the order first. Fetch stock only on explicit request.
      if (!elig) setStep('load');
      const current = elig ?? await loadEligibility();
      if (!current) return;
      if (!order.merchantId || current.store?.merchantId !== order.merchantId || current.cardTrial) {
        setLookup(null);
        setStep('error');
        setError(current.cardTrial ? '目前無法另選口味，請回會員中心查看原預購。' : '原預購與目前綁定的店家不同，請回會員中心查看。');
        return;
      }
      const flavours = current.flavours.filter(f => f.id !== order.requestedFlavour?.id);
      if (!flavours.some(f => f.available)) {
        setStep('resume');
        setError('目前沒有其他可預購的口味。已保留原預購。');
        return;
      }
      setElig({ ...current, flavours });
      setKeptOrder({ id: order.id, flavourId: order.requestedFlavour.id });
      setLookup(null); setOrder(null); setError(null);
      setSelectedFlavourId(null); setSelectedOrderType(null); setExpandedFlavourId(null);
      setIdempotencyKey(newCheckoutKey()); setStep('pick');
    } catch {
      setError('暫時無法載入其他口味，請稍後再試。');
      setStep('resume');
    } finally { paymentInFlight.current = false; }
  }

  async function onCancelExistingOrder() {
    if (!order?.canCancel || orderStep(order) !== 'resume' || paymentInFlight.current || checking) return;
    paymentInFlight.current = true;
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/refill/orders/${order.id}/cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken, reason: 'customer_restart_selection' }),
      });
      const data = await res.json();
      if (!res.ok || data?.ok !== true || data.status !== 'cancelled') {
        checkOriginal(order.id, data?.error ?? '無法取消預購，請確認原單狀態。');
        return;
      }
      rememberOrder(null);
      setLookup(null);
      setStep('load');
      setOrder(null);
      setKeptOrder(null);
      setSelectedOrderType(null);
      setSelectedFlavourId(null);
      setExpandedFlavourId(null);
      setIdempotencyKey(newCheckoutKey());
      try {
        const current = await loadEligibility();
        if (current) showEligibility(current, true);
      } catch {
        setError('原預購已取消，暫時無法載入可預購的口味。');
        setStep('error');
      }
    } catch {
      checkOriginal(order.id, '暫時無法確認取消結果，請查看原預購狀態。');
    } finally { paymentInFlight.current = false; setBusy(false); }
  }

  const secondaryLookup = step === 'view' && order?.status === 'awaiting_extra_payment' &&
    !order.paymentPending && order.canPay && paymentAvailable;
  const refresh = lookup && (
    <div className="text-center">
      <Button type="button" variant={secondaryLookup ? 'link' : 'default'}
        className={secondaryLookup ? 'min-h-12 text-[#173f78] underline' : 'min-h-12 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white'}
        disabled={checking || busy} onClick={() => setLookup({ id: lookup.id, attempt: lookup.attempt, manual: true })}>
        {checking ? '正在查詢…' : step === 'error' ? '重新讀取這筆預購' : '更新付款狀態'}
      </Button>
      {checkResult && <p role="status" className="mt-2 text-sm text-[#173f78]">{checkResult}</p>}
    </div>
  );

  if (missingOrder) return <LiffStatus message="缺少有效的原訂單編號，請從 LINE 的原預購連結開啟或聯絡匠寵。" variant="error" />;
  if (step === 'reconnect' && !lookup) return <MemberRetry readOnly expired reconnectPath={memberEntries.refill.path} />;
  if (step === 'reconnect' && lookup) return <div className="space-y-4">
    <LiffStatus message="登入已過期，重新連線後會回到這筆預購。" />
    <Button asChild className="min-h-12 w-full">
      <a href={`/liff/refill?orderId=${encodeURIComponent(lookup.id)}`}>重新連線 LINE</a>
    </Button>
  </div>;
  if (step === 'register') {
    return <div className="space-y-4">
      <p className="text-sm text-muted-foreground">新會員請先註冊並選擇取貨店家。已有會員可直接連結。</p>
      <Button asChild className="min-h-12 w-full"><a href={memberEntries.refill.registration}>先去註冊</a></Button>
      <MemberLinkHelp intent="refill" retry={() => window.location.replace(memberEntries.refill.path)} />
    </div>;
  }
  if (step === 'store') {
    return <div className="space-y-4 rounded-[26px] border-2 border-[#87b7f4] bg-white p-5 text-[#173f78] shadow-[6px_6px_0_#ffd447]">
      <p className="text-xs font-bold tracking-widest text-[#5277a8]">會員資料還差一步</p>
      <h2 className="text-2xl font-black">補上取貨店家</h2>
      <p className="text-sm leading-6">補上合作店家後就能回到預購，不必重新註冊。選定後如需更換，請聯絡原店或匠寵。</p>
      <Button asChild className="min-h-12 w-full rounded-full bg-[#2368b5] text-base font-bold text-white"><a href={`/liff/register?return=${encodeURIComponent('/liff/refill')}`}>補上取貨店家</a></Button>
    </div>;
  }
  if (step === 'handoff') return <div role="status" className="space-y-3 text-[#173f78]">
    <h2 className="text-xl font-bold">正在開啟綠界…</h2>
    <p>回到這裡會自動查詢原單，請勿重複付款。</p>
  </div>;
  if (step === 'load') return <p role="status" className="text-sm text-muted-foreground">
    {lookup ? checkResult || '正在讀取這筆預購…' : '幫你準備中…'}
  </p>;
  if (step === 'eligibility-error') return <div className="space-y-4">
    <LiffStatus message="暫時無法讀取預購資料，請再試一次。重新讀取不會建立訂單或扣款。" variant="error" />
    <Button type="button" className="min-h-12 w-full rounded-full bg-[#2368b5] text-base font-bold text-white"
      onClick={() => { setStep('load'); setEligibilityAttempt(eligibilityAttempt + 1); }}>
      重新讀取預購
    </Button>
    <a href="/liff/refill?view=profile" className="block text-center font-bold underline">回會員中心</a>
  </div>;
  if (step === 'error') return <div className="space-y-4">
    <LiffStatus message={error ?? REFILL_COPY.genericError} variant="error" />
    {refresh}
    <a href="/liff/refill?view=profile" className="block text-center font-bold underline">回會員中心</a>
  </div>;
  if (step === 'orders' && elig) return <section className="space-y-4 text-[#173f78]">
    <h2 className="text-2xl font-black">要查看哪一筆預購？</h2>
    <div className="rounded-3xl border-2 border-[#87b7f4] bg-white p-5">
      <MemberPreorderList idToken={idToken} scope="open" initial={elig.openOrders} more={elig.moreOpenOrders} />
    </div>
    <a className="block py-3 text-center font-bold underline" href="/liff/refill?view=profile">回會員中心</a>
  </section>;
  if (step === 'review' && order) return <div className="space-y-5 text-[#173f78]">
    <h2 className="text-2xl font-black">付款待核對</h2>
    <p>請勿重複付款。需要協助時，請把預購編號傳給匠寵。</p>
    <Row label="預購編號" value={order.id} />
    <Row label="取貨店家" value={order.merchantName} />
    <Row label="預購品項" value={order.requestedFlavour?.name ?? '—'} />
    <Button asChild className="min-h-12 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white">
      <a href="/liff/refill?view=profile">回會員中心</a>
    </Button>
  </div>;
  if (step === 'closed' && order) return <div className="space-y-4 text-[#173f78]">
    <h2 className="text-xl font-bold">{order.status === 'cancelled' ? '這筆預購已取消' : '這筆預購已過期'}</h2>
    <Row label="訂單編號" value={order.id} />
    <p className="text-sm">如有扣款疑問，請聯絡匠寵確認。</p>
    <Button asChild className="min-h-12 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white">
      <a href={memberEntries.profile.path}>回會員中心</a>
    </Button>
  </div>;
  if ((step === 'resume' || step === 'confirming') && order) {
    const pending = step === 'confirming';
    const newTest = !pending && paymentAvailable && order.canPay && order.previewPhoneDraft &&
      order.totalAmount === 129 && order.status === 'draft';
    const blocked = !pending && lookup?.id === order.id ? lookup.blocked : undefined;
    return <div className="space-y-5 text-[#173f78]">
      <h2 className="text-2xl font-black">{newTest ? '確認新測試單' : pending ? REFILL_COPY.confirmingPayment : order.status === 'payment_failed' ? '付款未完成' : '接續原預購'}</h2>
      <RefillSummary item={order.requestedFlavour?.name ?? '—'} store={order.merchantName} orderType={order.orderType} amount={order.totalAmount} pending={pending} />
      <Row label="訂單編號" value={order.id} />
      {error && <LiffStatus message={error} variant="error" />}
      {blocked ? (
        <a href="/liff/refill?view=profile" className="block text-center font-bold underline">回會員中心</a>
      ) : !pending && !order.canPay && order.canCancel ? (
        <LiffStatus message="這次付款已結束，請勿重複付款。若已收到扣款通知，請聯絡匠寵確認。" />
      ) : pending || !order.canPay ? <>
        <LiffStatus message="請勿重複付款。若已扣款但狀態尚未更新，請聯絡匠寵確認。" />
        {refresh}
      </> : <>
        {newTest && <LiffStatus message="綠界測試站，僅限測試 Visa。付款後請等候自動返回 LINE，請勿重複付款。" />}
        {order.status === 'payment_failed' && <p className="text-sm">若已收到扣款通知，請先聯絡匠寵確認。</p>}
        <Button type="button" className="min-h-14 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white" disabled={busy || !paymentAvailable} onClick={() => goToPayment(order)}>{busy ? '正在開啟綠界…' : newTest ? '前往綠界測試付款 NT$129' : `繼續前往綠界付款 NT$${order.totalAmount}`}</Button>
      </>}
      {!pending && !blocked && order.canCancel && order.canSelectAnotherFlavour && !elig?.cardTrial &&
          (!elig || (elig.store.merchantId === order.merchantId && elig.flavours.some(f => f.available && f.id !== order.requestedFlavour?.id))) && (
        <Button type="button" className="min-h-12 w-full rounded-2xl" variant="outline"
          disabled={busy || checking} onClick={chooseAnotherFlavour}>保留這筆，另選口味</Button>
      )}
      {!pending && blocked !== 'store' && order.canCancel && <button type="button" className="w-full text-sm font-bold underline underline-offset-4" disabled={busy || checking} onClick={onCancelExistingOrder}>取消這筆並重新選擇</button>}
    </div>;
  }
  if (step === 'view' && order) {
    const trial = elig?.cardTrial;
    const showTest = !orderId && !order.paymentReview && paymentAvailable && trial?.allowed && trial.priorOrderId === order.id &&
      order.status === 'paid_waiting_return' && !order.paymentPending && order.orderType === 'first' &&
      order.totalAmount === 129 && order.merchantName === '好好寵物美容' && order.requestedFlavour?.name === '菜菜雞';
    const topup = order.status === 'awaiting_extra_payment';
    const restricted = topup && !order.paymentPending && !!order.extraPaymentRestricted;
    const completed = order.status === 'completed';
    const first = order.orderType === 'first' || order.deliveryMode === 'first';
    const pickup = order.status === 'old_container_verified' ? '空罐已確認，請向店員領取新罐。'
      : order.orderType === 'exchange' && first && order.extraAmount > 0
        ? `已補差額 NT$${order.extraAmount}，不用帶空罐。到店出示這一頁即可。`
        : first ? '首罐不用帶空罐，到店出示這一頁即可。' : '請帶完整空罐，到店出示這一頁。';
    return <div className="space-y-5 text-[#173f78]">
      {order.paymentReview && <LiffStatus message="另有款項待核對，請勿重複付款。取貨狀態以這筆預購為準。" />}
      {showTest && <div className="space-y-3 rounded-2xl bg-[#eef5ff] p-4 text-[#173f78]">
        <p className="text-sm font-bold">綠界測試站｜{trial.member}</p>
        <p className="text-sm">下方是已付款的舊單。另開測試會產生新的訂單編號，原單保持待領取。</p>
        <Button type="button" className="min-h-12 w-full rounded-2xl bg-[#173f78] font-bold text-white"
          disabled={busy || checking} onClick={() => {
            setPreviewPriorOrderId(order.id);
            setSelectedOrderType('first');
            setSelectedFlavourId(order.requestedFlavour!.id);
            setLookup(null); setOrder(null); setError(null);
            setStep('confirm');
          }}>另開一次綠界測試</Button>
      </div>}
      <section className="rounded-[24px] border-2 border-[#87b7f4] bg-white p-5 shadow-[6px_6px_0_#ffd447]">
        <h2 className="text-2xl font-black">{restricted ? '測試環境未開放補款' : topup ? (order.paymentPending ? '補款確認中' : '待補差額') : completed ? '已領取' : '已付款，待領取'}</h2>
        <div className="my-4 rounded-2xl bg-[#fff4c4] p-4">
          <p className="text-sm">取貨店家</p>
          <p className="mt-1 text-lg font-bold">{order.merchantName}</p>
          {!topup && !completed && <p className="mt-1 text-sm leading-6">{pickup}</p>}
        </div>
        <dl className="text-sm">
          <Row label="預購品項" value={order.requestedFlavour?.name ?? '—'} />
          {completed && order.deliveredFlavour && <Row label="實際領取"
            value={order.deliveredFlavour.name + (order.deliveredFlavour.weightGrams > 0 ? ' ' + order.deliveredFlavour.weightGrams + 'g' : '') +
              (order.deliveredQuantity ? ' × ' + order.deliveredQuantity + ' 罐' : '')} />}
          {order.petName?.trim() && <Row label="毛孩" value={order.petName} />}
          <Row label="已付款" value={`NT$${order.totalAmount}`} />
          {topup && !restricted && <Row label={order.paymentPending ? '確認中金額' : '待補差額'} value={`NT$${order.extraDueAmount}`} />}
          <Row label="預購編號" value={order.id} />
        </dl>
        {inlineReceipt && completed && order.id === orderId &&
          <p role="status" className="mt-2 text-xs text-[#536c92]">
            測試版 {previewBuild ?? 'v4'} · {timing === undefined ? '計時確認中' : timing === null ? '計時資料不完整' :
              ((timing.total / 1000).toFixed(2) + ' 秒 · ' + (timing.status === 204 ? '已記錄' :
                timing.status ? '未記錄（' + timing.status + '）' : '未收到確認'))}
          </p>}
      </section>
      {restricted ? <>
        <LiffStatus message="請聯絡匠寵核對原預購，請勿重複付款。" />
        <a href="/liff/refill?view=profile" className="block text-center font-bold underline">回會員中心</a>
      </> : topup ? <>
        <p className="rounded-2xl bg-[#fff4c4] p-4 text-sm text-[#173f78]">
          {order.paymentPending ? '正在確認補款，請勿重複付款。' : '未帶空罐，補付差額後即可領取新罐。'}
          若已扣款，請先更新付款狀態或聯絡匠寵。
        </p>
        {error && <LiffStatus message={error} variant="error" />}
        {!order.paymentPending && order.canPay && (
          <Button type="button" className="min-h-14 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white"
            disabled={busy || checking || !paymentAvailable} onClick={() => goToPayment(order)}>
            {busy ? '正在開啟綠界…' : `補付 NT$${order.extraDueAmount}`}
          </Button>
        )}
        {refresh}
      </> : <>
        {completed && order.pickupPoints ?
          <PickupPoints key={order.id} orderId={order.id} idToken={idToken} status={order.pickupPoints} initialBalance={order.pickupBalance}
            openPoints={order.id === orderId ? openPoints : undefined}
            reconnect={() => setStep('reconnect')} /> :
          <>
            <p className="px-1 text-sm leading-6">{completed ? '' : '領取後，'}回 LINE 聊天室<strong>輸入新罐的 8 位序號</strong>，驗證成功可得 1 點。</p>
            <Button asChild className="min-h-14 w-full rounded-2xl border-[#173f78] bg-[#173f78] text-base font-bold text-white hover:bg-[#173f78]/90">
              <a href="/liff/refill?view=profile">回會員中心</a>
            </Button>
          </>}
        {!completed && (!first || order.canCheckPickup) && lookup && <div className="text-center text-sm">
          <button type="button" className="min-h-11 font-bold underline underline-offset-4"
            disabled={checking || busy} onClick={() => setLookup({ id: order.id, attempt: 0, manual: true })}>
            {checking ? '正在查詢…' : '查看取貨進度'}
          </button>
          {checkResult && <p role="status">{checkResult}</p>}
        </div>}
      </>}
    </div>;
  }
  if (step === 'pick' && elig) {
    const canExchange = elig.hasAvailableJar ?? elig.hasIssuedJar;
    return <div className="space-y-5 text-[#173f78]">
      {keptOrder && <a className="block font-bold underline" href={`/liff/refill?orderId=${encodeURIComponent(keptOrder.id)}`}>查看保留的預購</a>}
      <div className="overflow-hidden rounded-[28px] border-2 border-[#87b7f4] bg-[#fffaf0]"><Image src="/line/refill/intro-products.png" alt="棒棒牛、菜菜雞與脆脆鴨換罐商品" width={1200} height={804} priority className="h-auto w-full" /></div>
      <section className="rounded-[26px] border-2 border-[#87b7f4] bg-white p-5 shadow-[7px_7px_0_#ffd447]"><h2 className="mt-1 text-xl font-black">{elig.petName ?? '毛孩'}的換罐預購</h2><div className="mt-4"><Info label="綁定店家" value={elig.store.name} /></div><p className="mt-4 rounded-2xl bg-[#fff4c4] px-4 py-3 text-sm font-bold">領到新罐後輸入罐底 8 位序號才會累積 1 點；集滿 10 點可兌換 NT$200 店家折價券。</p></section>
      <section className="space-y-3"><div><p className="text-xs font-bold tracking-widest text-[#5277a8]">先選方式</p><h3 className="text-xl font-black">這次要換罐嗎？</h3></div><div className="grid grid-cols-2 gap-3"><button type="button" className={`rounded-[22px] border-2 p-4 text-left ${selectedOrderType === 'first' ? 'border-[#173f78] bg-[#fff4c4]' : 'border-[#b9d3f5] bg-white'}`} onClick={() => setSelectedOrderType('first')}><span className="font-black">第一次買罐 NT$129</span><span className="mt-1 block text-sm">不用帶空罐</span></button><button type="button" disabled={!canExchange} className={`rounded-[22px] border-2 p-4 text-left disabled:opacity-45 ${selectedOrderType === 'exchange' ? 'border-[#173f78] bg-[#fff4c4]' : 'border-[#b9d3f5] bg-white'}`} onClick={() => setSelectedOrderType('exchange')}><span className="font-black">我要換罐 NT$99</span><span className="mt-1 block text-sm">領取時帶空罐</span></button></div>{!elig.hasIssuedJar ? <p className="text-sm text-[#5277a8]">尚未找到空罐紀錄；輸入罐身序號後即可選擇換罐。</p> : !canExchange ? <p className="text-sm text-[#5277a8]">空罐已保留給其他預購，這次無法重複使用。</p> : null}{selectedOrderType ? <Info label="本次計算價格" value={selectedOrderType === 'exchange' ? '換罐 NT$99' : '第一罐 NT$129'} /> : null}</section>
      <section className="space-y-3"><div><p className="text-xs font-bold tracking-widest text-[#5277a8]">選一罐</p><h3 className="text-xl font-black">這次想換哪一款？</h3></div>{elig.flavours.map((flavour) => { const selected = selectedFlavourId === flavour.id; const expanded = expandedFlavourId === flavour.id; return <article key={flavour.id} className={`rounded-[24px] border-2 bg-white p-4 transition ${selected ? 'border-[#173f78] shadow-[5px_5px_0_#ffd447]' : 'border-[#b9d3f5]'}`}><button type="button" className="w-full text-left disabled:opacity-60" disabled={!flavour.available} onClick={() => setSelectedFlavourId(flavour.id)}><div className="flex items-start justify-between gap-3"><div><h4 className="text-lg font-black">{flavour.name}</h4><p className="mt-1 text-sm text-[#5277a8]">{flavour.size}</p><p className="mt-1 text-xs font-bold text-[#5277a8]">{flavour.available ? '本店有庫存' : '本店暫無庫存'}</p></div><span className={`mt-1 grid h-7 w-7 place-items-center rounded-full border-2 ${selected ? 'border-[#173f78] bg-[#ffd447]' : 'border-[#87b7f4]'}`}>{selected ? '✓' : ''}</span></div></button><button type="button" className="mt-3 text-sm font-bold underline underline-offset-4" onClick={() => setExpandedFlavourId(expanded ? null : flavour.id)}>{expanded ? '收起內容' : '看內容與製作方式'}</button>{expanded ? <p className="mt-3 rounded-2xl bg-[#eef5ff] p-3 text-sm leading-6">{flavour.description}</p> : null}</article>; })}</section>
      <p className="rounded-2xl bg-[#fff4c4] px-4 py-3 text-sm font-bold">{elig.flavours.some((flavour) => flavour.available) ? '請選擇本店有庫存的口味，領取時間由合作店確認。' : '這間店目前沒有可預購的口味，請稍後再查看。'}</p>
      {error && <LiffStatus message={error} variant="error" />}
      <Button type="button" className="min-h-14 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white hover:bg-[#173f78]/90" disabled={!elig.flavours.some((flavour) => flavour.id === selectedFlavourId && flavour.available) || !selectedOrderType} onClick={() => setStep('confirm')}>確認這一罐</Button>
    </div>;
  }
  const selected = elig?.flavours.find((flavour) => flavour.id === selectedFlavourId);
  const trial = elig?.cardTrial;
  const trialBlocked = !!trial && (!trial.allowed || selectedOrderType !== 'first' ||
    selected?.name !== '菜菜雞' || elig?.store.name !== '好好寵物美容');
  const amount = selectedOrderType === 'exchange' ? 99 : 129;
  return <div className="space-y-5 text-[#173f78]">
    <h2 className="text-2xl font-black">{previewPriorOrderId ? '確認新測試單' : '確認預購'}</h2>
    <RefillSummary item={selected?.name ?? '—'} store={elig?.store.name ?? '—'} orderType={selectedOrderType} amount={amount} />
    {error && <LiffStatus message={error} variant="error" />}
    {!paymentAvailable && <LiffStatus message="此環境目前無法線上付款。" />}
    {inlineReceipt && paymentAvailable && !trialBlocked && <p className="text-sm leading-6">
      付款後若停在「交易資料傳輸中」，請回到 LINE 的會員中心查看這筆預購，請勿重複付款。
    </p>}
    {trial && paymentAvailable && <LiffStatus message={trialBlocked
      ? `測試會員 ${trial.member}｜請確認測試帳號、好好寵物美容及菜菜雞首罐。`
      : `綠界測試站｜${trial.member}。僅用測試 Visa，逐格輸入卡號，等畫面顯示發卡銀行再送出。請勿使用真卡。`} />}
    <Button type="button" className="min-h-14 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white" disabled={busy || !paymentAvailable || trialBlocked || !selectedFlavourId || !selectedOrderType} onClick={() => goToPayment()}>{busy ? '正在開啟綠界…' : '前往綠界付款'}</Button>
    <button type="button" className="w-full text-sm font-bold underline underline-offset-4" disabled={busy} onClick={() => {
      if (!previewPriorOrderId) { setStep('pick'); return; }
      setPreviewPriorOrderId(undefined);
      setSelectedFlavourId(null); setSelectedOrderType(null); setError(null);
      checkOriginal(previewPriorOrderId);
    }}>{previewPriorOrderId ? '返回原訂單' : '修改預購'}</button>
  </div>;
}

function RefillSummary({ item, store, orderType, amount, pending }: {
  item: string; store: string; orderType: string | null; amount: number; pending?: boolean;
}) {
  const pickup = orderType === 'exchange' ? '到店換罐，請帶空罐' : '到店取貨，第一次買罐';
  return <dl className="rounded-[24px] border-2 border-[#87b7f4] bg-white p-5 shadow-[6px_6px_0_#ffd447]">
    <Row label="品項" value={item} />
    <Row label="取貨方式" value={`${store}｜${pickup}`} />
    <Row label={pending ? '確認中金額' : '應付總額'} value={`NT$${amount}`} />
  </dl>;
}

function Info({ label, value }: { label: string; value: string }) { return <div className="rounded-2xl bg-[#eef5ff] p-3"><p className="text-xs text-[#5277a8]">{label}</p><p className="mt-1 font-bold">{value}</p></div>; }
function PickupPoints({ orderId, idToken, status, initialBalance, reconnect, openPoints }: {
  openPoints?: MouseEventHandler<HTMLAnchorElement>;
  orderId: string; idToken: string; status: NonNullable<OrderView['pickupPoints']>; initialBalance?: number; reconnect: () => void;
}) {
  const [balance, setBalance] = useState(initialBalance);
  const [serial, setSerial] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [result, setResult] = useState(status === 'credited' ? '這罐曾獲得 1 點。' :
    status === 'review' ? '這罐的集點紀錄需要確認，請聯絡匠寵。' : '');

  async function submit() {
    if (sending.current || serial.length !== 8 || result) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/refill/orders/${encodeURIComponent(orderId)}/serial`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken, serial }), signal: AbortSignal.timeout(orderRequestTimeout),
      });
      if (response.status === 401) return reconnect();
      const data = await response.json();
      if (response.ok && data.pointsEarned === 1) setResult('集點成功，已加 1 點。');
      else if (response.status === 409 && data.alreadyCredited) setResult('這個序號已集點，不會重複加點。');
      else if (response.status === 400) {
        setError('請核對這筆預購的新罐序號，再試一次。');
        return;
      } else if (response.status === 409) {
        setResult('這罐的集點紀錄需要確認，請聯絡匠寵。');
        return;
      } else throw new Error('unconfirmed');
      if (Number.isSafeInteger(data.balance) && data.balance >= 0) setBalance(data.balance);
    } catch {
      setResult('暫時無法確認集點結果，請回會員中心確認。');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const profile = <Button asChild className="min-h-12 w-full rounded-2xl border border-[#87b7f4] bg-white text-base font-bold text-[#173f78] hover:bg-[#eef5ff]">
    <a href={memberEntries.profile.path} onClick={balance == null ? undefined : openPoints}>{balance == null ? '回會員中心' : '查看我的點數'}</a>
  </Button>;
  if (result) return <>
    <p role="status" className="rounded-2xl bg-[#fff4c4] p-4 font-bold text-[#173f78]">
      {result}{balance != null && <span className="mt-1 block">本店目前可用 {balance} 點。</span>}
    </p>
    {profile}
  </>;
  return <><form className="space-y-3 rounded-2xl bg-[#eef5ff] p-4" onSubmit={(event) => {
    event.preventDefault();
    void submit();
  }}>
    <label htmlFor="jar-serial" className="block font-bold">罐底 8 位序號</label>
    <input id="jar-serial" type="text" inputMode="numeric" autoComplete="off" maxLength={8}
      className="h-12 w-full rounded-xl border border-[#87b7f4] bg-white px-3 text-lg tabular-nums tracking-widest"
      value={serial} disabled={busy} aria-invalid={Boolean(error)} aria-describedby={error ? 'serial-error' : undefined}
      onChange={(event) => { setError(''); setSerial(event.target.value.replace(/\D/g, '')); }} />
    {error && <p id="serial-error" role="alert" className="text-sm text-red-800">{error}</p>}
    <Button type="submit" className="min-h-12 w-full rounded-xl border-[#173f78] bg-[#173f78] text-base font-bold text-white hover:bg-[#173f78]/90"
      disabled={busy || serial.length !== 8}>{busy ? '正在確認序號…' : '登錄序號集 1 點'}</Button>
  </form>{profile}</>;
}

function Row({ label, value }: { label: string; value: string }) { return <div className="flex justify-between gap-3 border-b border-[#dbe9fb] py-3 last:border-0"><dt className="text-[#5277a8]">{label}</dt><dd className="min-w-0 break-all text-right font-bold">{value}</dd></div>; }
