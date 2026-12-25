'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { createBatchPurchaseOrder, submitBatchPurchaseOrder } from '../actions';

export function BatchPurchaseOrderForm({ vendorId, batchId, children }: {
  vendorId: string; batchId: string; children: ReactNode;
}) {
  const locked = useRef(false);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [orderUrl, setOrderUrl] = useState('');
  const sourceUrl = '/inventory/purchase-orders/new?' + new URLSearchParams({ vendor: vendorId, batch: batchId });

  useEffect(() => { setReady(true); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || locked.current) return;
    const formData = new FormData(event.currentTarget);
    locked.current = true;
    setPending(true);
    try {
      const result = await submitBatchPurchaseOrder(vendorId, batchId, formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // The order is committed; direct navigation avoids a stale App Router
      // redirect leaving a successful submission on the creation form.
      const url = '/inventory/purchase-orders/' + encodeURIComponent(result.orderId) + '?created=1';
      setOrderUrl(url);
      window.location.replace(url);
    } catch {
      setError('尚未確認採購單是否建立，請重新核對原批次，勿重複送出。');
    } finally {
      setPending(false);
    }
  }

  return <form action={createBatchPurchaseOrder.bind(null, vendorId, batchId)} onSubmit={submit} className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
    {children}
    <div className="sticky bottom-4 rounded-2xl border bg-card/95 p-4 shadow-lg backdrop-blur sm:flex sm:items-center sm:justify-between">
      <p className="mb-3 text-sm font-medium text-warning sm:mb-0">建立採購單不會更新庫存。</p>
      {orderUrl ? <a className="font-semibold underline" href={orderUrl}>採購單已建立，查看原單</a>
        : error ? <div role="alert" className="space-y-2 text-sm">
          <p className="text-destructive">{error}</p>
          <a className="font-semibold underline" href={sourceUrl}>重新核對批次與採購單</a>
        </div>
        : <Button size="lg" type="submit" disabled={!ready || pending} aria-busy={pending}>
          {pending ? '建立中…' : '確認建立採購單'}
        </Button>}
    </div>
  </form>;
}
