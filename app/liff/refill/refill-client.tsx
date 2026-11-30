'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LiffShell } from '@/components/liff/liff-shell';
import { LiffStatus } from '@/components/liff/liff-status';
import { Button } from '@/components/ui/button';
import { REFILL_PRICES } from '@/lib/refill/constants';
import { getRefillOrderStep, getRefillPickupCopy, REFILL_COPY } from '@/lib/refill/copy';
import { RefillError } from '@/lib/refill/errors';
import { buildRefillPagePath, isRefillLineLoginExpired, selectRefillOrderToResume } from '@/lib/refill/liff-navigation';
import { FURMOSA_OFFICIAL_LINE_CHAT_URL } from '@/lib/line/official-line';

type Props = {
  liffId: string;
  storeId: string | null;
  orderId: string | null;
  paidHint: boolean;
  standalonePreorder: boolean;
};

type PreorderCatalog = {
  merchant: { id: string; name: string };
  flavours: { id: string; name: string; weightGrams: number }[];
};

type Booking = {
  appointmentId: string;
  petName: string | null;
  merchantName: string;
  date: string;
  time: string;
  activeOrderId: string | null;
  activeOrderStatus: string | null;
};

type Eligibility = {
  registered: boolean;
  customerName: string;
  petName: string | null;
  hasIssuedJar: boolean;
  orderType: 'first' | 'exchange';
  amount: number;
  message: string | null;
  bookings: Booking[];
  selectedBooking: Booking | null;
  openOrders: { id: string; status: string; totalAmount: number; appointmentId: string | null }[];
};

type OrderView = {
  id: string;
  status: string;
  appointmentId: string | null;
  newContainerSerial: string | null;
  paidAt: string | null;
  orderType: string;
  deliveryMode: string;
  totalAmount: number;
  baseAmount: number;
  extraAmount: number;
  petName: string | null;
  merchantName: string;
  date: string;
  time: string;
  payments?: { purpose: string; status: string; provider?: string }[];
};

type Step =
  | 'load'
  | 'register'
  | 'pick'
  | 'no_booking'
  | 'pick_flavour'
  | 'topup'
  | 'confirm_preorder'
  | 'confirm'
  | 'paying'
  | 'success'
  | 'confirming'
  | 'closed'
  | 'view'
  | 'reconnect'
  | 'error';

export function LiffRefillClient(props: Props) {
  return (
    <LiffShell
      liffId={props.liffId}
      title="線上預購換罐"
      reconnectPath={buildRefillPagePath(props)}
    >
      {({ idToken }) => <RefillFlow idToken={idToken} {...props} />}
    </LiffShell>
  );
}

function RefillFlow({
  idToken,
  storeId,
  orderId,
  paidHint,
  standalonePreorder,
}: Props & { idToken: string }) {
  const [step, setStep] = useState<Step>(paidHint || orderId ? 'confirming' : 'load');
  const [error, setError] = useState<string | null>(null);
  const [elig, setElig] = useState<Eligibility | null>(null);
  const [appointmentId, setAppointmentId] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [jarSerial, setJarSerial] = useState('');
  const [jarFeedback, setJarFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [eligibilityCheck, setEligibilityCheck] = useState(0);
  const [reconnectOrderId, setReconnectOrderId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<PreorderCatalog | null>(null);
  const [selectedFlavourId, setSelectedFlavourId] = useState<string | null>(null);
  const preorderAttempt = useRef<{ flavourId: string; key: string } | null>(null);
  const actionPending = useRef(false);

  const restartLineLogin = useCallback(async (resumeOrderId = orderId) => {
    const path = buildRefillPagePath({ storeId, orderId: resumeOrderId, paidHint });
    const returnUrl = new URL(path, window.location.origin);

    try {
      const liff = (await import('@line/liff')).default;
      if (liff.isLoggedIn()) liff.logout();
    } catch {
      // Reload may still recover if LIFF could not log out.
    }
    window.location.replace(returnUrl.toString());
  }, [storeId, orderId, paidHint]);

  const loadEligibility = useCallback(async () => {
    setError(null);
    const res = await fetch('/api/refill/eligibility', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken, storeId, appointmentId: appointmentId ?? undefined }),
    });
    const data = await res.json();
    if (res.status === 404 && data.code === 'NOT_REGISTERED') {
      setStep('register');
      return null;
    }
    if (!res.ok) throw new RefillError(data.error ?? REFILL_COPY.genericError, data.code ?? '', res.status);
    setElig(data as Eligibility);
    return data as Eligibility;
  }, [idToken, storeId, appointmentId]);

  const loadOrder = useCallback(
    async (id: string) => {
      const res = await fetch(`/api/refill/orders/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      });
      const data = await res.json();
      if (!res.ok) throw new RefillError(data.error ?? REFILL_COPY.genericError, data.code ?? '', res.status);
      setOrder(data.order as OrderView);
      return data.order as OrderView;
    },
    [idToken],
  );

  async function registerNewJar() {
    if (!order || actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setJarFeedback(null);
    try {
      const res = await fetch(`/api/refill/orders/${order.id}/register-jar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken, code: jarSerial }),
      });
      const data = await res.json();
      if (isRefillLineLoginExpired(res.status, data.code)) {
        setReconnectOrderId(order.id);
        setStep('reconnect');
        return;
      }
      if (!res.ok) throw new Error(data.error ?? '登錄失敗，請稍後重試。');
      setOrder({ ...order, newContainerSerial: data.code });
      setJarFeedback({ text: data.pointsEarned ? `本次入 ${data.pointsEarned} 點，累積 ${data.balanceAfter} 點。` : '新罐已登錄，本次不計點。', error: false });
    } catch (err) {
      setJarFeedback({ text: err instanceof Error ? err.message : '登錄失敗，請稍後重試。', error: true });
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    let lookupOrderId = orderId;
    (async () => {
      try {
        if (orderId) {
          setError(null);
          setStep('confirming');
          let tries = 0;
          while (tries < 8 && !cancelled) {
            const o = await loadOrder(orderId);
            if (cancelled) return;
            const nextStep = getRefillOrderStep(o.status, paidHint);
            if (nextStep !== 'confirming') {
              setStep(nextStep);
              return;
            }
            tries += 1;
            await new Promise((r) => setTimeout(r, 1500));
          }
          if (!cancelled) {
            setStep('confirming');
            setError('付款還在確認中，晚一點再回來看就好');
          }
          return;
        }

        const e = await loadEligibility();
        if (cancelled || !e) return;
        const openOrder = selectRefillOrderToResume(e.openOrders ?? [], standalonePreorder);
        if (openOrder) {
          lookupOrderId = openOrder.id;
          const current = await loadOrder(openOrder.id);
          if (cancelled) return;
          const nextStep = getRefillOrderStep(current.status, false);
          if (nextStep !== 'confirming') {
            setStep(nextStep === 'success' ? 'view' : nextStep);
            return;
          }
        }
        if (standalonePreorder) {
          const res = await fetch('/api/refill/catalog', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken }),
          });
          const data = await res.json();
          if (cancelled) return;
          if (!res.ok) throw new RefillError(data.error ?? REFILL_COPY.genericError, data.code ?? '', res.status);
          setCatalog(data as PreorderCatalog);
          setStep('pick_flavour');
          return;
        }
        if (e.bookings.length === 0) {
          setStep('no_booking');
          return;
        }
        if (e.selectedBooking) {
          setAppointmentId(e.selectedBooking.appointmentId);
          setStep('confirm');
        } else {
          setStep('pick');
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof RefillError && isRefillLineLoginExpired(err.status, err.code)) {
            setReconnectOrderId(lookupOrderId);
            setStep('reconnect');
            return;
          }
          setError(err instanceof Error ? err.message : REFILL_COPY.genericError);
          setStep('error');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [orderId, paidHint, loadEligibility, loadOrder, eligibilityCheck, standalonePreorder, idToken]);

  async function preparePreorder() {
    if (!selectedFlavourId || actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (preorderAttempt.current?.flavourId !== selectedFlavourId) {
        preorderAttempt.current = { flavourId: selectedFlavourId, key: window.crypto.randomUUID() };
      }
      const res = await fetch('/api/refill/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idToken,
          flavourId: selectedFlavourId,
          idempotencyKey: preorderAttempt.current.key,
        }),
      });
      const data = await res.json();
      if (isRefillLineLoginExpired(res.status, data.code)) {
        await restartLineLogin();
        return;
      }
      if (!res.ok) throw new Error(data.error ?? REFILL_COPY.genericError);
      setOrder(data.order as OrderView);
      setStep('confirm_preorder');
    } catch (err) {
      setError(err instanceof Error ? err.message : REFILL_COPY.genericError);
    } finally {
      setBusy(false);
      actionPending.current = false;
    }
  }

  async function onConfirmPay() {
    const isTopup = step === 'topup';
    const existingOrderId = isTopup || step === 'confirm_preorder' ? order?.id : undefined;
    if ((!existingOrderId && (isTopup || !appointmentId)) || actionPending.current) return;
    actionPending.current = true;
    setBusy(true);
    setError(null);
    try {
      let oid = existingOrderId;
      if (!oid) {
        const createRes = await fetch('/api/refill/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken, appointmentId }),
        });
        const created = await createRes.json();
        if (isRefillLineLoginExpired(createRes.status, created.code)) {
          await restartLineLogin();
          return;
        }
        if (!createRes.ok) throw new Error(created.error ?? REFILL_COPY.genericError);
        oid = created.order.id as string;
        setOrder(created.order);
      }

      const payRes = await fetch(`/api/refill/orders/${oid}/${isTopup ? 'extra-payment' : 'payment'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      });
      const pay = await payRes.json();
      if (isRefillLineLoginExpired(payRes.status, pay.code)) {
        await restartLineLogin(oid);
        return;
      }
      if (!payRes.ok) throw new Error(pay.error ?? REFILL_COPY.genericError);

      setStep('paying');
      // Auto-submit ECPay form
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = pay.checkout.paymentUrl;
      for (const [k, v] of Object.entries(pay.checkout.fields as Record<string, string>)) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = k;
        input.value = v;
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
    } catch (err) {
      setError(err instanceof Error ? err.message : REFILL_COPY.genericError);
      setStep(isTopup ? 'topup' : existingOrderId ? 'confirm_preorder' : 'confirm');
    } finally {
      setBusy(false);
      actionPending.current = false;
    }
  }

  if (step === 'topup' && order) {
    const storeReserved = order.payments?.some(payment => payment.purpose === 'extra_topup' && payment.provider === 'store_cash');
    return (
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">原單待補差額</h2>
        <dl className="space-y-2 text-sm">
          <Row label="取罐店" value={order.merchantName} />
          <Row label="已付款" value={`NT$${order.baseAmount}`} />
          <Row label="待補差額" value={`NT$${REFILL_PRICES.extraTopup}`} />
        </dl>
        <p className="text-sm">可自行線上補款，或請原取罐店代收。選擇線上付款後，請先確認交易結果，避免重複付款。</p>
        {error && <LiffStatus message={error} variant="error" />}
        {storeReserved ? <p>取罐店已保留代收，請向店員確認。</p> : (
          <Button type="button" className="min-h-12 w-full" disabled={busy} onClick={onConfirmPay}>
            {busy ? '處理中…' : `線上補付 NT$${REFILL_PRICES.extraTopup}`}
          </Button>
        )}
      </section>
    );
  }

  if (step === 'pick_flavour' && catalog) {
    return (
      <section className="space-y-4">
        <Row label="取罐店" value={catalog.merchant.name} />
        {catalog.flavours.length === 0 ? (
          <p>這間店目前沒有可預購的口味，請晚點再來查看。</p>
        ) : (
          <fieldset className="space-y-2 disabled:opacity-60" disabled={busy}>
            <legend className="mb-2 font-medium">選擇預購口味</legend>
            {catalog.flavours.map((flavour) => (
              <label key={flavour.id} className="flex min-h-12 items-center gap-3 rounded-xl border p-3">
                <input
                  type="radio"
                  name="refill-flavour"
                  checked={selectedFlavourId === flavour.id}
                  onChange={() => setSelectedFlavourId(flavour.id)}
                />
                  {flavour.name}{flavour.weightGrams > 0 ? ` · ${flavour.weightGrams}g` : ''}
              </label>
            ))}
          </fieldset>
        )}
        {error && <LiffStatus message={error} variant="error" />}
        <Button
          type="button"
          className="min-h-12 w-full"
          disabled={busy || !selectedFlavourId}
          onClick={preparePreorder}
        >
          {busy ? '處理中…' : '確認取罐店與金額'}
        </Button>
      </section>
    );
  }

  if (step === 'confirm_preorder' && order) {
    const isExchange = order.orderType === 'exchange';
    const flavour = catalog?.flavours.find((item) => item.id === selectedFlavourId);
    return (
      <section className="space-y-4">
        {order.status === 'payment_failed' && <p>上次付款未完成，可以在這筆訂單重新付款。</p>}
        {order.status === 'payment_pending' && <p>付款結果尚未確認。如需繼續付款，會沿用這筆訂單。</p>}
        <dl className="space-y-2 text-sm">
          <Row label="取罐店" value={order.merchantName} />
          {flavour && <Row label="口味" value={flavour.name} />}
          <Row label="金額" value={`NT$${order.totalAmount}`} />
          <Row label="訂單編號" value={order.id.slice(0, 8).toUpperCase()} />
        </dl>
        <p>{isExchange ? '取罐時請帶合格空罐。未帶或驗收不符，可補 NT$30 取罐，本次不集點。' : '首罐到店直接領取，本次不集點。'}</p>
        {error && <LiffStatus message={error} variant="error" />}
        <Button type="button" className="min-h-12 w-full" disabled={busy} onClick={onConfirmPay}>
          {busy ? '處理中…' : REFILL_COPY.confirmPayAmount(order.totalAmount)}
        </Button>
      </section>
    );
  }

  if (step === 'register') {
    const returnTo = encodeURIComponent(
      `/liff/refill${storeId ? `?storeId=${storeId}` : ''}`,
    );
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">目前的 LINE 帳號查不到換罐會員資料。</p>
        <p className="text-sm text-muted-foreground">已註冊的會員，請用原先綁定的 LINE 帳號重新連線。</p>
        <Button type="button" className="w-full min-h-[48px]" onClick={() => void restartLineLogin()}>
          已註冊，重新連線 LINE
        </Button>
        <Button asChild variant="outline" className="w-full min-h-[48px]">
          <a href={`/liff/register?return=${returnTo}`}>首次使用，註冊會員</a>
        </Button>
      </div>
    );
  }

  if (step === 'load' || step === 'paying') {
    return <p className="text-sm text-muted-foreground">幫你準備中…</p>;
  }

  if (step === 'confirming') {
    return (
      <div className="space-y-3">
        <p className="text-lg font-semibold">{REFILL_COPY.confirmingPayment}</p>
        <p className="text-sm text-muted-foreground">銀行正在回傳結果，先別關掉這個畫面</p>
        {error && <LiffStatus message={error} variant="error" />}
        {error && orderId && (
          <Button type="button" variant="outline" onClick={() => setEligibilityCheck((count) => count + 1)}>
            重新查詢付款狀態
          </Button>
        )}
      </div>
    );
  }

  if (step === 'closed' && order) {
    return (
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">
          {order.status === 'cancelled' ? '這筆換罐訂單已取消' : '這筆換罐訂單已逾期'}
        </h2>
        <p className="text-sm text-muted-foreground">如需確認付款或取罐資訊，請提供訂單編號給匠寵客服。</p>
        <Row label="訂單編號" value={order.id.slice(0, 8).toUpperCase()} />
        <Button asChild className="min-h-12 w-full">
          <a href={FURMOSA_OFFICIAL_LINE_CHAT_URL}>回 LINE 聯絡匠寵</a>
        </Button>
      </section>
    );
  }

  if (step === 'no_booking') {
    return (
      <section className="space-y-4 rounded-xl border bg-card p-5">
        <h2 className="text-base font-semibold">換罐預購需要已確認的美容預約</h2>
        <p className="text-sm text-muted-foreground">
          目前沒有可用於線上預購的美容預約。想直接到店換罐，可以帶完整空罐回原合作店，出發前先確認供應。
        </p>
        <Button asChild className="min-h-12 w-full">
          <a href={FURMOSA_OFFICIAL_LINE_CHAT_URL}>回 LINE 查看合作店</a>
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-12 w-full"
          onClick={() => {
            setStep('load');
            setEligibilityCheck((count) => count + 1);
          }}
        >
          店家已確認預約？重新查詢
        </Button>
      </section>
    );
  }

  if (step === 'reconnect') {
    return (
      <div className="space-y-3">
        <LiffStatus message="LINE 登入已過期，請重新連線後繼續。" variant="error" />
        <Button type="button" onClick={() => void restartLineLogin(reconnectOrderId)}>
          重新連線 LINE
        </Button>
      </div>
    );
  }

  if (step === 'error') {
    return (
      <div className="space-y-3">
        <LiffStatus message={error ?? REFILL_COPY.genericError} variant="error" />
        <Button type="button" variant="outline" onClick={() => {
          setStep('load');
          setEligibilityCheck((count) => count + 1);
        }}>
          重新查詢
        </Button>
      </div>
    );
  }

  if ((step === 'success' || step === 'view') && order) {
    const { title, statusLabel, message } = getRefillPickupCopy(order);
    return (
      <div className="space-y-4">
        <div>
          <p className="text-lg font-semibold text-foreground">{title}</p>
          <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        </div>
        <dl className="space-y-2 text-sm">
          <Row label="毛孩" value={order.petName ?? '—'} />
          <Row label="店家" value={order.merchantName} />
          <Row label="日期" value={`${order.date} ${order.time}`} />
          <Row label="已付款" value={`NT$${order.totalAmount}`} />
          <Row label="訂單編號" value={order.id.slice(0, 8).toUpperCase()} />
          <Row label="狀態" value={statusLabel} />
        </dl>
        {order.status === 'completed' && order.paidAt && (
          order.newContainerSerial ? (
            <p role="status">{jarFeedback?.text ?? '這筆訂單的新罐已登錄。'}</p>
          ) : (
            <form className="space-y-2" onSubmit={(event) => {
              event.preventDefault();
              void registerNewJar();
            }}>
              <label htmlFor="refill-jar-serial" className="text-sm font-medium">新罐底部 8 位序號</label>
              <input
                id="refill-jar-serial"
                className="w-full min-h-12 rounded-md border px-3"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={jarSerial}
                onChange={(event) => setJarSerial(event.target.value)}
                required
              />
              <Button type="submit" disabled={busy} className="w-full min-h-12">登錄新罐</Button>
              {jarFeedback && <p role="alert">{jarFeedback.text}</p>}
            </form>
          )
        )}
        <Button
          type="button"
          variant="outline"
          className="w-full min-h-[48px]"
          onClick={() => {
            try {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const liff = (window as any).liff;
              if (liff?.closeWindow) liff.closeWindow();
            } catch {
              /* ignore */
            }
          }}
        >
          回到 LINE
        </Button>
      </div>
    );
  }

  if (step === 'pick' && elig) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">{REFILL_COPY.selectBooking}</p>
        {elig.message && <LiffStatus message={elig.message} variant="error" />}
        <ul className="space-y-2">
          {elig.bookings.map((b) => (
            <li key={b.appointmentId}>
              <button
                type="button"
                className="w-full rounded-xl border bg-card p-4 text-left min-h-[72px] hover:border-primary/40"
                onClick={() => {
                  setAppointmentId(b.appointmentId);
                  setStep('confirm');
                }}
              >
                <p className="font-medium">{b.petName ?? elig.petName ?? '毛孩'}</p>
                <p className="text-sm text-muted-foreground">
                  {b.merchantName} · {b.date} {b.time}
                </p>
                {b.activeOrderId ? (
                  <p className="mt-1 text-xs text-amber-700">已有換罐訂單</p>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  // confirm
  const booking =
    elig?.bookings.find((b) => b.appointmentId === appointmentId) ?? elig?.selectedBooking;
  const amount = elig?.amount ?? 99;
  const priceLabel =
    elig?.orderType === 'exchange' ? REFILL_COPY.exchangePrice : REFILL_COPY.firstPrice;

  return (
    <div className="space-y-5">
      {elig?.message && <LiffStatus message={elig.message} variant="error" />}
      <dl className="space-y-2 text-sm">
        <Row label="毛孩" value={booking?.petName ?? elig?.petName ?? '—'} />
        <Row label="店家" value={booking?.merchantName ?? '—'} />
        <Row label="日期" value={booking ? `${booking.date} ${booking.time}` : '—'} />
        <Row label="項目" value="換罐計畫" />
        <Row label="金額" value={`NT$${amount}`} />
      </dl>
      <p className="text-base font-semibold">{priceLabel}</p>
      {error && <LiffStatus message={error} variant="error" />}
      <Button
        type="button"
        className="w-full min-h-[52px] text-base"
        disabled={busy || !appointmentId}
        onClick={onConfirmPay}
      >
        {busy ? '處理中…' : REFILL_COPY.confirmPayAmount(amount)}
      </Button>
      <p className="text-xs text-muted-foreground text-center">
        此筆款項付給匠寵｜美容費用請另外付給店家
      </p>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 border-b border-border/60 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium text-right">{value}</dd>
    </div>
  );
}
