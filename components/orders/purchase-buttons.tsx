'use client';

import { useEffect, useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import type { progress, Stage } from '@/lib/orders/purchase-progress';

type Progress = { revision: string } & ReturnType<typeof progress>;

export function PurchaseButtons({ saveAction, initial, orderId }: {
  saveAction: (revision: string, orderId: string, next: Stage) => Promise<Progress | null>;
  initial: Progress; orderId: string;
}) {
  const [ready, setReady] = useState(false);
  const [busy, start] = useTransition();
  const [message, setMessage] = useState('');
  const [{ label, revision, changed, actions }, setProgress] = useState(initial);
  useEffect(() => { setReady(true); }, []);
  return <div className="flex flex-wrap items-center gap-2">
    <span className="rounded-full bg-muted px-3 py-1" aria-live="polite">{label}</span>
    {changed && <span className="text-sm text-destructive">供貨方式已變更，請先核對原進度。</span>}
    {actions.map(action => <Button key={action.value} type="button" disabled={!ready || busy}
      variant="outline" size="sm" className="min-h-11" onClick={() => start(async () => {
        setMessage('');
        try {
          const saved = await saveAction(revision, orderId, action.value);
          if (saved) setProgress(saved);
          else setMessage('品項或進度已變更，請重新整理後再核對。');
        } catch {
          setMessage('無法確認儲存結果，請重新整理後再核對。');
        }
      })}>{action.label}</Button>)}
    {busy && <span role="status">儲存中…</span>}
    {message && <span role="alert">{message}</span>}
  </div>;
}
