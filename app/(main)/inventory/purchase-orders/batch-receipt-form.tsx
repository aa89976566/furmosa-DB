'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { confirmPurchaseOrderReceipt, submitPurchaseOrderReceipt } from './actions';

export function BatchReceiptForm({ children, canPost, orderId }: {
  children: ReactNode; canPost: boolean; orderId: string;
}) {
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [delayed, setDelayed] = useState(false);
  const [error, setError] = useState('');
  const [receiptUrl, setReceiptUrl] = useState('');
  const orderUrl = '/inventory/purchase-orders/' + encodeURIComponent(orderId);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setDelayed(true), 8000);
    return () => window.clearTimeout(timer);
  }, [pending]);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canPost || locked.current) return;
    const data = new FormData(event.currentTarget);
    locked.current = true;
    setPending(true);
    try {
      const result = await submitPurchaseOrderReceipt(data);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      // The posting has committed. Load the receipt directly, without waiting for a
      // second consecutive server-action redirect to reconcile the old order page.
      const url = '/inventory/purchases/' + encodeURIComponent(result.receiptId) + '?received=1';
      setReceiptUrl(url);
      window.location.replace(url);
    } catch {
      setError('還無法確認是否入庫。請先查看原採購單，勿重複送出。');
    } finally {
      setPending(false);
    }
  }

  return <form action={confirmPurchaseOrderReceipt} onSubmit={confirm}>
    {children}
    <div className="border-t p-4 sm:p-5">
      {receiptUrl ? <a className="font-semibold underline" href={receiptUrl}>已入庫，查看進貨單</a>
        : error ? <div role="alert" className="space-y-2 text-sm">
          <p className="text-destructive">{error}</p>
          <a className="inline-flex min-h-11 items-center font-semibold underline" href={orderUrl}>重新核對採購單</a>
        </div>
        : canPost ? <Button size="lg" className="h-auto min-h-11 w-full whitespace-normal sm:w-auto" type="submit" disabled={pending} aria-busy={pending}>
          {pending ? '入庫中…' : '確認本次實收並入庫'}
        </Button>
        : <p role="status" className="text-sm">目前沒有待入庫的數量。下次到貨後，請先回叫貨批次登記實收。</p>}
      {pending && delayed && <div role="status" className="mt-2 text-sm">
        <p>還在等入庫結果，請勿重複送出。</p>
        <a className="inline-flex min-h-11 items-center font-semibold underline" href={orderUrl}>查看原採購單</a>
      </div>}
    </div>
  </form>;
}
