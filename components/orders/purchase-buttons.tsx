'use client';

import { useEffect, useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';

export function PurchaseButtons({ saveAction, options }: {
  saveAction: (next: string) => Promise<boolean>;
  options: { value: string; label: string }[];
}) {
  const [ready, setReady] = useState(false);
  const [busy, start] = useTransition();
  const [message, setMessage] = useState('');
  useEffect(() => { setReady(true); }, []);
  return <div className="flex flex-wrap items-center gap-2">
    {options.map(({ value, label }) => <Button key={value} type="button" disabled={!ready || busy}
      variant="outline" size="sm" onClick={() => start(async () => {
        setMessage('');
        try {
          if (!await saveAction(value)) setMessage('進度已變更，請核對最新狀態。');
        } catch {
          setMessage('無法確認儲存結果，請重新整理後再核對。');
        }
      })}>{label}</Button>)}
    {busy && <span role="status">儲存中…</span>}
    {message && <span role="alert">{message}</span>}
  </div>;
}
