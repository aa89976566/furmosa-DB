'use client';

import { useEffect, useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import type { Stage } from '@/lib/orders/purchase-progress';

type Progress = { revision: string; state: Stage };

export function PurchaseButtons({ saveAction, initial, orderId, labels, moves }: {
  saveAction: (revision: string, orderId: string, next: Stage) => Promise<Progress | null>;
  initial: Progress; orderId: string; labels: Record<Stage, string>; moves: Record<Stage, Stage[]>;
}) {
  const [ready, setReady] = useState(false);
  const [busy, start] = useTransition();
  const [message, setMessage] = useState('');
  const [{ state, revision }, setProgress] = useState(initial);
  useEffect(() => { setReady(true); }, []);
  return <div className="flex flex-wrap items-center gap-2">
    <span className="rounded-full bg-muted px-3 py-1">{labels[state]}</span>
    {moves[state].map(value => <Button key={value} type="button" disabled={!ready || busy}
      variant="outline" size="sm" onClick={() => start(async () => {
        setMessage('');
        try {
          const saved = await saveAction(revision, orderId, value);
          if (saved) setProgress(saved);
          else setMessage('進度已變更，請核對最新狀態。');
        } catch {
          setMessage('無法確認儲存結果，請重新整理後再核對。');
        }
      })}>{(state === 'bought' && value === 'needed') || state === 'received' || state === 'skip' ? '退回' : '標記'}{labels[value]}</Button>)}
    {busy && <span role="status">儲存中…</span>}
    {message && <span role="alert">{message}</span>}
  </div>;
}
