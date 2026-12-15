'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { Button } from '@/components/ui/button';
import { saveSupply } from '@/app/(main)/inventory/supply/actions';
import type { PurchaseUnitReference } from '@/lib/inventory/purchase-unit-reference';
import type { SupplySettings } from '@/lib/inventory/supply-settings';
import { PurchaseFields } from './purchase-fields';

export function SupplyEditor({ row, onClose, reference }: {
  row: SupplySettings; reference?: PurchaseUnitReference | null; onClose?: (saved?: SupplySettings) => void;
}) {
  const [confirmed, setConfirmed] = useState<SupplySettings | null>(null);
  const current = confirmed && confirmed.id === row.id && confirmed.version > row.version ? confirmed : row;
  const [busy, start] = useTransition();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  return <form className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5"
    onChange={() => { setError(''); setSaved(''); }}
    onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      setError('');
      setSaved('');
      start(async () => {
        try {
          const result = await saveSupply(current.id, current.version, data);
          if (typeof result === 'string') setError(result);
          else {
            setConfirmed(result);
            setSaved(result.version);
            onClose?.(result);
          }
        } catch { setError('無法確認儲存結果，請重新整理後再核對。'); }
      });
    }}>
    <fieldset key={current.id + current.version} data-purchase-fields disabled={busy} className="min-w-0">
      <PurchaseFields initial={current} reference={reference} />
    </fieldset>
    <div className="flex flex-wrap items-center gap-3">
      <Button type="submit" className="min-h-11" disabled={busy}>{busy ? '儲存中…' : '儲存設定'}</Button>
      {onClose && <>
        <Button type="button" className="min-h-11" disabled={busy} variant="outline" onClick={() => onClose()}>取消</Button>
        <Link href={'/products/' + row.id} className="ml-auto py-2 text-sm underline">商品與供應商設定</Link>
      </>}
      {saved === current.version && <p role="status" className="text-sm font-bold text-emerald-700">已儲存這項商品的進貨設定。</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  </form>;
}
