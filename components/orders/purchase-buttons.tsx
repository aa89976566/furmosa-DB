'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CopyPurchase } from './copy-purchase';
import type { progress, Stage } from '@/lib/orders/purchase-progress';

type Progress = { revision: string } & ReturnType<typeof progress>;

export function PurchaseButtons({ saveAction, initial, orderId, inquiry }: {
  saveAction: (revision: string, orderId: string, next: Stage) => Promise<Progress | null>;
  initial: Progress; orderId: string; inquiry: string | null;
}) {
  const [ready, setReady] = useState(false);
  // Route revalidation can still be pending after the server acknowledged this line.
  // Lock only the submission itself, not unrelated route transitions.
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [{ label, revision, changed, actions, canInquire }, setProgress] = useState(initial);
  useEffect(() => { setReady(true); }, []);
  async function submit(next: Stage) {
    if (!ready || saving.current) return;
    saving.current = true;
    setBusy(true);
    setMessage('');
    try {
      const saved = await saveAction(revision, orderId, next);
      if (saved) setProgress(saved);
      else setMessage('品項或進度已變更，請重新整理後再核對。');
    } catch {
      setMessage('無法確認儲存結果，請重新整理後再核對。');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <div className="flex flex-wrap items-center gap-2" aria-busy={busy}>
    <span className="rounded-full bg-muted px-3 py-1" aria-live="polite">{label}</span>
    {changed && <span className="text-sm text-destructive">供貨方式已變更，請先核對原進度。</span>}
    {canInquire && inquiry && !busy && !message && <CopyPurchase key={inquiry} text={inquiry} />}
    {actions.map(action => <Button key={action.value} type="button" disabled={!ready || busy}
      variant="outline" size="sm" className="min-h-11" onClick={() => submit(action.value)}>{action.label}</Button>)}
    {busy && <span role="status">儲存中…</span>}
    {message && <span role="alert">{message}</span>}
  </div>;
}
