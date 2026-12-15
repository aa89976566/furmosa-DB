'use client';

import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LiffShell } from '@/components/liff/liff-shell';
import { LiffStatus } from '@/components/liff/liff-status';
import { Button } from '@/components/ui/button';
import { REFILL_COPY } from '@/lib/refill/copy';

type Props = { liffId: string; storeId: string | null; orderId: string | null; paidHint: boolean; paymentAvailable: boolean };
type Flavour = { id: string; available: boolean; code: string; name: string; imageUrl: string | null; size: string; description: string; fulfillmentNote: string };
type Eligibility = {
  registered: boolean; customerName: string; petName: string | null; hasIssuedJar: boolean;
  orderType: 'first' | 'exchange'; amount: number; message: string | null;
  store: { merchantId: string; merchantCode: string; name: string };
  flavours: Flavour[]; openOrders: { id: string; status: string; totalAmount: number }[];
};
type OrderView = {
  id: string; status: string; orderType: string; totalAmount: number; petName: string | null;
  merchantName: string; requestedFlavour: { id: string; name: string; weightGrams: number } | null;
};
type Step = 'load' | 'register' | 'store' | 'pick' | 'confirm' | 'resume' | 'success' | 'confirming' | 'view' | 'error';

const resumableStatuses = ['draft', 'payment_pending', 'payment_failed'];
const paidStatuses = ['paid_waiting_return', 'old_container_verified', 'completed'];

function newCheckoutKey() {
  return `line-refill-${typeof crypto !== 'undefined' ? crypto.randomUUID() : Date.now()}`;
}

export function LiffRefillClient(props: Props) {
  return (
    <LiffShell liffId={props.liffId} title="換罐／買第一罐" reconnectPath="/liff/refill">
      {({ idToken }) => <RefillFlow idToken={idToken} {...props} />}
    </LiffShell>
  );
}

function RefillFlow({ idToken, orderId, paidHint, paymentAvailable }: Props & { idToken: string }) {
  const [step, setStep] = useState<Step>(paidHint || orderId ? 'confirming' : 'load');
  const [error, setError] = useState<string | null>(null);
  const [elig, setElig] = useState<Eligibility | null>(null);
  const [selectedOrderType, setSelectedOrderType] = useState<'first' | 'exchange' | null>(null);
  const [selectedFlavourId, setSelectedFlavourId] = useState<string | null>(null);
  const [expandedFlavourId, setExpandedFlavourId] = useState<string | null>(null);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [busy, setBusy] = useState(false);
  const paymentInFlight = useRef(false);
  const [idempotencyKey, setIdempotencyKey] = useState(newCheckoutKey);

  const loadEligibility = useCallback(async () => {
    setError(null);
    const res = await fetch('/api/refill/eligibility', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
    });
    const data = await res.json();
    if (res.status === 404 && data.code === 'NOT_REGISTERED') { setStep('register'); return null; }
    if (res.status === 409 && data.code === 'STORE_NOT_BOUND') { setStep('store'); return null; }
    if (res.status === 409 && data.code === 'STORE_NOT_READY') {
      setError(data.error ?? REFILL_COPY.genericError);
      setStep('error');
      return null;
    }
    if (!res.ok) throw new Error(data.error ?? REFILL_COPY.genericError);
    setElig(data as Eligibility);
    return data as Eligibility;
  }, [idToken]);

  const loadOrder = useCallback(async (id: string) => {
    const res = await fetch(`/api/refill/orders/${id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? REFILL_COPY.genericError);
    setOrder(data.order as OrderView);
    return data.order as OrderView;
  }, [idToken]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (orderId) {
          const current = await loadOrder(orderId);
          if (!cancelled) {
            setStep(paidStatuses.includes(current.status)
              ? 'success'
              : current.status === 'payment_failed' || (!paidHint && resumableStatuses.includes(current.status))
                ? 'resume'
                : 'confirming');
          }
          return;
        }
        const current = await loadEligibility();
        if (cancelled || !current) return;
        const existing = current.openOrders?.[0];
        if (existing) {
          const existingOrder = await loadOrder(existing.id);
          if (['paid_waiting_return', 'old_container_verified', 'awaiting_extra_payment'].includes(existingOrder.status)) {
            setStep('view');
          } else if (resumableStatuses.includes(existingOrder.status)) {
            setStep('resume');
          }
          return;
        }
        if (current.flavours.length === 0) {
          setError('目前沒有可預購的換罐品項，請稍後再試。'); setStep('error'); return;
        }
        setStep('pick');
      } catch (err) {
        if (!cancelled) { setError(err instanceof Error ? err.message : REFILL_COPY.genericError); setStep('error'); }
      }
    })();
    return () => { cancelled = true; };
  }, [loadEligibility, loadOrder, orderId, paidHint]);

  async function goToPayment(existingOrder?: OrderView) {
    if (!paymentAvailable || paymentInFlight.current || (!existingOrder && (!selectedFlavourId || !selectedOrderType))) return;
    paymentInFlight.current = true;
    setBusy(true); setError(null);
    let activeOrder = existingOrder;
    try {
      if (!activeOrder) {
        const createRes = await fetch('/api/refill/orders', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken, requestedFlavourId: selectedFlavourId, requestedOrderType: selectedOrderType, idempotencyKey }),
          signal: AbortSignal.timeout(15000),
        });
        const created = await createRes.json();
        if (createRes.status === 409 && created.code === 'FLAVOUR_OUT_OF_STOCK') {
          setSelectedFlavourId(null);
          const refreshed = await loadEligibility();
          if (!refreshed) return;
          setStep('pick');
          setError(created.error ?? REFILL_COPY.genericError);
          return;
        }
        if (createRes.status === 409 && created.code === 'STORE_NOT_READY') {
          setError(created.error ?? REFILL_COPY.genericError);
          setStep('error');
          return;
        }
        if (!createRes.ok) throw new Error(created.error ?? REFILL_COPY.genericError);
        const createdOrder = created.order as OrderView;
        activeOrder = createdOrder;
        setOrder(createdOrder);
        if (paidStatuses.includes(createdOrder.status) || createdOrder.status === 'awaiting_extra_payment') {
          setStep('view');
          return;
        }
        if (!resumableStatuses.includes(createdOrder.status)) {
          setError('原預購已結束，請重新開啟預購頁。');
          setStep('error');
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
      const payRes = await fetch(`/api/refill/orders/${activeOrder.id}/payment`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(15000),
      });
      const pay = await payRes.json();
      if (!payRes.ok) throw new Error(pay.error ?? REFILL_COPY.genericError);
      if (pay.amount !== activeOrder.totalAmount || pay.checkout.fields.TotalAmount !== String(activeOrder.totalAmount)) {
        throw new Error('付款金額與預購總額不同，請聯絡匠寵確認。');
      }
      setStep('resume');
      document.getElementById('refill-ecpay-checkout')?.remove();
      const form = document.createElement('form');
      form.id = 'refill-ecpay-checkout';
      form.hidden = true;
      form.method = 'POST'; form.action = pay.checkout.paymentUrl;
      for (const [key, value] of Object.entries(pay.checkout.fields as Record<string, string>)) {
        const input = document.createElement('input'); input.type = 'hidden'; input.name = key; input.value = value; form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
    } catch (err) {
      setError(err instanceof Error && err.name !== 'TimeoutError' ? err.message : '付款頁連線逾時，請再試一次。');
      setStep(activeOrder ? 'resume' : 'confirm');
    } finally {
      paymentInFlight.current = false;
      setBusy(false);
    }
  }

  async function onCancelExistingOrder() {
    if (!order || !['draft', 'payment_failed'].includes(order.status)) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/refill/orders/${order.id}/cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken, reason: 'customer_restart_selection' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? REFILL_COPY.genericError);
      setOrder(null);
      setIdempotencyKey(newCheckoutKey());
      const current = await loadEligibility();
      if (current) setStep('pick');
    } catch (err) {
      setError(err instanceof Error ? err.message : REFILL_COPY.genericError);
      setStep('resume');
    } finally { setBusy(false); }
  }

  if (step === 'register') {
    return <div className="space-y-4"><p className="text-sm text-muted-foreground">先完成會員註冊並選擇合作店家，就能繼續換罐。</p><Button asChild className="min-h-12 w-full"><a href={`/liff/register?return=${encodeURIComponent('/liff/refill')}`}>先去註冊</a></Button></div>;
  }
  if (step === 'store') {
    return <div className="space-y-4 rounded-[26px] border-2 border-[#87b7f4] bg-white p-5 text-[#173f78] shadow-[6px_6px_0_#ffd447]"><p className="text-xs font-bold tracking-widest text-[#5277a8]">會員資料還差一步</p><h2 className="text-2xl font-black">補上合作店家</h2><p className="text-sm leading-6">預購換罐需要知道由哪間合作店領取，完成後會自動回到這裡，不必建立其他預約，也不用重新註冊。</p><Button asChild className="min-h-12 w-full rounded-full bg-[#2368b5] text-base font-bold text-white"><a href={`/liff/register?return=${encodeURIComponent('/liff/refill')}`}>補上合作店家</a></Button></div>;
  }
  if (step === 'load') return <p className="text-sm text-muted-foreground">幫你準備中…</p>;
  if (step === 'confirming') return <LiffStatus message={error ?? REFILL_COPY.confirmingPayment} />;
  if (step === 'error') return <LiffStatus message={error ?? REFILL_COPY.genericError} variant="error" />;
  if (step === 'resume' && order) {
    const canCancel = ['draft', 'payment_failed'].includes(order.status);
    return <div className="space-y-5 text-[#173f78]">
      <h2 className="text-2xl font-black">{order.status === 'payment_failed' ? '付款未完成' : '接續原預購'}</h2>
      <RefillSummary item={order.requestedFlavour?.name ?? '—'} store={order.merchantName} orderType={order.orderType} amount={order.totalAmount} />
      {error && <LiffStatus message={error} variant="error" />}
      <Button type="button" className="min-h-14 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white" disabled={busy || !paymentAvailable} onClick={() => goToPayment(order)}>{busy ? '正在開啟綠界…' : `繼續前往綠界付款 NT$${order.totalAmount}`}</Button>
      {canCancel && <button type="button" className="w-full text-sm font-bold underline underline-offset-4" disabled={busy} onClick={onCancelExistingOrder}>取消這筆並重新選擇</button>}
    </div>;
  }
  if (step === 'success' || step === 'view') {
    return <div className="space-y-4"><h2 className="text-xl font-bold text-[#173f78]">{REFILL_COPY.payDone}</h2><dl className="space-y-2 text-sm"><Row label="毛孩" value={order?.petName ?? '—'} /><Row label="綁定店家" value={order?.merchantName ?? '—'} /><Row label="預購品項" value={order?.requestedFlavour?.name ?? '—'} /><Row label="已付款" value={`NT$${order?.totalAmount ?? 0}`} /><Row label="訂單編號" value={order?.id.slice(0, 8).toUpperCase() ?? '—'} /></dl><p className="rounded-2xl bg-[#fff4c4] p-4 text-sm text-[#173f78]">{order?.orderType === 'first' ? '第一罐不用帶空罐，到綁定店家領取即可。' : '續罐記得帶完整空罐，到綁定店家完成換罐。'}</p><p className="rounded-2xl bg-[#eef5ff] p-4 text-sm font-bold text-[#173f78]">領到新罐後，回 LINE 聊天室輸入新罐的 8 位序號，驗證成功才會累積 1 點。</p></div>;
  }
  if (step === 'pick' && elig) {
    return <div className="space-y-5 text-[#173f78]">
      <div className="overflow-hidden rounded-[28px] border-2 border-[#87b7f4] bg-[#fffaf0]"><Image src="/line/refill/intro-products.png" alt="棒棒牛、菜菜雞與脆脆鴨換罐商品" width={1200} height={804} priority className="h-auto w-full" /></div>
      <section className="rounded-[26px] border-2 border-[#87b7f4] bg-white p-5 shadow-[7px_7px_0_#ffd447]"><p className="text-xs font-bold tracking-widest text-[#5277a8]">已自動確認</p><h2 className="mt-1 text-xl font-black">{elig.petName ?? '毛孩'}的換罐預購</h2><div className="mt-4"><Info label="綁定店家" value={elig.store.name} /></div><p className="mt-4 rounded-2xl bg-[#fff4c4] px-4 py-3 text-sm font-bold">領到新罐後輸入罐底 8 位序號才會累積 1 點；集滿 10 點可兌換 NT$200 店家折價券。</p></section>
      <section className="space-y-3"><div><p className="text-xs font-bold tracking-widest text-[#5277a8]">先選方式</p><h3 className="text-xl font-black">這次要換罐嗎？</h3></div><div className="grid grid-cols-2 gap-3"><button type="button" className={`rounded-[22px] border-2 p-4 text-left ${selectedOrderType === 'first' ? 'border-[#173f78] bg-[#fff4c4]' : 'border-[#b9d3f5] bg-white'}`} onClick={() => setSelectedOrderType('first')}><span className="font-black">第一次買罐 NT$129</span><span className="mt-1 block text-sm">不用帶空罐</span></button><button type="button" disabled={!elig.hasIssuedJar} className={`rounded-[22px] border-2 p-4 text-left disabled:opacity-45 ${selectedOrderType === 'exchange' ? 'border-[#173f78] bg-[#fff4c4]' : 'border-[#b9d3f5] bg-white'}`} onClick={() => setSelectedOrderType('exchange')}><span className="font-black">我要換罐 NT$99</span><span className="mt-1 block text-sm">領取時帶空罐</span></button></div>{!elig.hasIssuedJar ? <p className="text-sm text-[#5277a8]">尚未找到空罐紀錄；輸入罐身序號後即可選擇換罐。</p> : null}{selectedOrderType ? <Info label="本次計算價格" value={selectedOrderType === 'exchange' ? '換罐 NT$99' : '第一罐 NT$129'} /> : null}</section>
      <section className="space-y-3"><div><p className="text-xs font-bold tracking-widest text-[#5277a8]">選一罐</p><h3 className="text-xl font-black">這次想換哪一款？</h3></div>{elig.flavours.map((flavour) => { const selected = selectedFlavourId === flavour.id; const expanded = expandedFlavourId === flavour.id; return <article key={flavour.id} className={`rounded-[24px] border-2 bg-white p-4 transition ${selected ? 'border-[#173f78] shadow-[5px_5px_0_#ffd447]' : 'border-[#b9d3f5]'}`}><button type="button" className="w-full text-left disabled:opacity-60" disabled={!flavour.available} onClick={() => setSelectedFlavourId(flavour.id)}><div className="flex items-start justify-between gap-3"><div><h4 className="text-lg font-black">{flavour.name}</h4><p className="mt-1 text-sm text-[#5277a8]">{flavour.size}</p><p className="mt-1 text-xs font-bold text-[#5277a8]">{flavour.available ? '本店有庫存' : '本店暫無庫存'}</p></div><span className={`mt-1 grid h-7 w-7 place-items-center rounded-full border-2 ${selected ? 'border-[#173f78] bg-[#ffd447]' : 'border-[#87b7f4]'}`}>{selected ? '✓' : ''}</span></div></button><button type="button" className="mt-3 text-sm font-bold underline underline-offset-4" onClick={() => setExpandedFlavourId(expanded ? null : flavour.id)}>{expanded ? '收起內容' : '看內容與製作方式'}</button>{expanded ? <p className="mt-3 rounded-2xl bg-[#eef5ff] p-3 text-sm leading-6">{flavour.description}</p> : null}</article>; })}</section>
      <p className="rounded-2xl bg-[#fff4c4] px-4 py-3 text-sm font-bold">{elig.flavours.some((flavour) => flavour.available) ? '請選擇本店有庫存的口味，領取時間由合作店確認。' : '這間店目前沒有可預購的口味，請稍後再查看。'}</p>
      {error && <LiffStatus message={error} variant="error" />}
      <Button type="button" className="min-h-14 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white hover:bg-[#173f78]/90" disabled={!elig.flavours.some((flavour) => flavour.id === selectedFlavourId && flavour.available) || !selectedOrderType} onClick={() => setStep('confirm')}>確認這一罐</Button>
    </div>;
  }
  const selected = elig?.flavours.find((flavour) => flavour.id === selectedFlavourId);
  const amount = selectedOrderType === 'exchange' ? 99 : 129;
  return <div className="space-y-5 text-[#173f78]">
    <h2 className="text-2xl font-black">確認預購</h2>
    <RefillSummary item={selected?.name ?? '—'} store={elig?.store.name ?? '—'} orderType={selectedOrderType} amount={amount} />
    {error && <LiffStatus message={error} variant="error" />}
    {!paymentAvailable && <LiffStatus message="此環境目前無法線上付款。" />}
    <Button type="button" className="min-h-14 w-full rounded-2xl bg-[#173f78] text-base font-bold text-white" disabled={busy || !paymentAvailable || !selectedFlavourId || !selectedOrderType} onClick={() => goToPayment()}>{busy ? '正在開啟綠界…' : '前往綠界付款'}</Button>
    <button type="button" className="w-full text-sm font-bold underline underline-offset-4" disabled={busy} onClick={() => setStep('pick')}>修改預購</button>
  </div>;
}

function RefillSummary({ item, store, orderType, amount }: { item: string; store: string; orderType: string | null; amount: number }) {
  const pickup = orderType === 'exchange' ? '到店換罐，請帶空罐' : '到店取貨，第一次買罐';
  return <dl className="rounded-[24px] border-2 border-[#87b7f4] bg-white p-5 shadow-[6px_6px_0_#ffd447]">
    <Row label="品項" value={item} />
    <Row label="取貨方式" value={`${store}｜${pickup}`} />
    <Row label="應付總額" value={`NT$${amount}`} />
  </dl>;
}

function Info({ label, value }: { label: string; value: string }) { return <div className="rounded-2xl bg-[#eef5ff] p-3"><p className="text-xs text-[#5277a8]">{label}</p><p className="mt-1 font-bold">{value}</p></div>; }
function Row({ label, value }: { label: string; value: string }) { return <div className="flex justify-between gap-3 border-b border-[#dbe9fb] py-3 last:border-0"><dt className="text-[#5277a8]">{label}</dt><dd className="text-right font-bold">{value}</dd></div>; }
