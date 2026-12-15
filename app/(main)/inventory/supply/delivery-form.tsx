'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { applyDelivery, batchItemLabel, batchMeasure, type VendorBatch, VendorBatchError } from '@/lib/inventory/vendor-batches';
import type { DispatchReview } from '@/lib/inventory/vendor-dispatch';
import { googleSheetUrl } from '@/lib/inventory/vendor-sheets';
import { recordVendorDelivery } from './batch-actions';
import { DispatchPreview } from './dispatch-preview';

const amount = (text: string) => !text ? 0 : /^\d+$/.test(text) ? Number(text) : NaN;
const field = 'mt-1 h-11 min-w-0 bg-background text-base font-normal';

export function DeliveryForm({ batch, vendor, onSaved, onCancel }: {
  batch: VendorBatch;
  vendor: { name: string; code: string };
  onSaved: (batch: VendorBatch) => void;
  onCancel: () => void;
}) {
  const [original] = useState(batch);
  const [values, setValues] = useState(() => batch.items.map(() => ({ shipped: '', received: '' })));
  const [documentNumber, setDocumentNumber] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [dispatch, setDispatch] = useState<DispatchReview | null>(null);
  const imported = new Map(dispatch?.lines.map(line => [line.productId, line.quantity]));
  const hasManual = values.some(v => v.shipped !== '' || v.received !== '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const stale = batch.id !== original.id || batch.revision !== original.revision;

  function change(index: number, key: 'shipped' | 'received', value: string) {
    setValues(previous => previous.map((entry, i) => i === index ? { ...entry, [key]: value } : entry));
  }

  const rows = original.items.map((item, index) => {
    const { quantity, unit } = batchMeasure(item);
    const transit = item.shipped - item.received;
    // Missing rows are explicit zeros. A receipt must not invent another shipment on this slip.
    const value = dispatch ? { ...values[index], shipped: String(imported.get(item.productId) ?? 0) } : values[index];
    const received = original.direct ? 0 : amount(value.received);
    // An explicit zero opts out. Earlier deliveries in transit are received first.
    const extra = value.shipped === '' && received > transit ? received - transit : 0;
    const shipped = extra || amount(value.shipped);
    const balance = dispatch && !original.direct && value.received !== '' && Number.isSafeInteger(received)
      ? transit + shipped - received : null;
    return { item, name: batchItemLabel(original.items, item), quantity, unit: unit === 'g' ? '克' : unit,
      value, transit, extra, shipped, received, balance };
  });

  async function submit(data: FormData) {
    if (busy || saving.current || stale || reviewing) return;
    setError('');
    try {
      const document = String(data.get('document') ?? '').trim().normalize('NFKC');
      if (!document) throw new VendorBatchError('請填寫單據編號');
      if (original.events.some(entry => entry.document.toUpperCase() === document.toUpperCase())) {
        throw new VendorBatchError('本批已登記這個單號，請核對原紀錄');
      }
      try { data.set('url', googleSheetUrl(String(data.get('url') ?? '')) ?? ''); }
      catch { throw new VendorBatchError('請貼上有效的 Google 試算表連結'); }
      const invalid = rows.find(row => !Number.isSafeInteger(row.shipped) || !Number.isSafeInteger(row.received));
      if (invalid) throw new VendorBatchError(invalid.item.name + ' 的數量請填 0 或正整數，未異動可留白');
      const lines = rows.map(({ item, shipped, received }) => ({ productId: item.productId, shipped, received }));
      applyDelivery(original.items, original.direct, lines);
      data.set('vendorId', original.vendorId);
      data.set('batchId', original.id);
      data.set('revision', original.revision);
      for (const line of lines) {
        data.append('productId', line.productId);
        data.append('shipped', String(line.shipped));
        data.append('received', String(line.received));
      }
      saving.current = true;
      setBusy(true);
      const result = await recordVendorDelivery(data);
      if ('batch' in result) {
        onSaved(result.batch);
        return;
      }
      setError(result.error);
    } catch (e) {
      setError(e instanceof VendorBatchError ? e.message : '無法確認儲存結果，請重新整理核對，勿重複登記');
    }
    saving.current = false;
    setBusy(false);
  }

  return <form className="min-w-0 space-y-3 rounded-xl border bg-card p-3 text-sm sm:p-4"
    onChange={() => setError('')} onKeyDown={event => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type !== 'file' && !event.nativeEvent.isComposing) event.preventDefault();
    }} onSubmit={event => {
      event.preventDefault();
      void submit(new FormData(event.currentTarget));
    }}>
    <fieldset className="min-w-0 space-y-3" disabled={busy || stale}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="min-w-0 font-semibold">單據編號
          <Input name="document" aria-label="單據編號" className={field} required maxLength={80}
            readOnly={Boolean(dispatch?.document)} value={dispatch?.document || documentNumber}
            onChange={event => setDocumentNumber(event.target.value)}
            placeholder="可自編，例如 PO-001-2" autoComplete="off" />
        </label>
        <label className="min-w-0 font-semibold">本次寄貨單連結（選填）
          <Input name="url" aria-label="本次寄貨單連結" type="url" className={field} maxLength={2048}
            placeholder={original.dispatchUrl ? '留白沿用本批寄貨明細表' : 'Google 試算表網址'} />
        </label>
      </div>
      <p className="text-muted-foreground">每次分批請使用不同編號，勿填個資。只填本次新增數量，未異動可留白。
        {original.direct ? '廠商直寄只登記寄出。' : '登記實收只用於追蹤，庫存請另行入庫。'}
      </p>
      {dispatch ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 px-3 py-2">
        <p role="status">已帶入 {dispatch.lines.length} 項寄出量，尚未儲存。{!original.direct && '實收請依點貨結果填寫。'}</p>
        <button type="button" className="min-h-11 font-semibold underline" onClick={() => {
          if (hasManual && !window.confirm('移除明細也會清除本次填寫的實收數量，確定移除？')) return;
          setDispatch(null); setValues(original.items.map(() => ({ shipped: '', received: '' }))); setError('');
        }}>移除帶入的明細</button>
      </div> : reviewing ? <DispatchPreview batch={original} vendor={vendor} documentNumber={documentNumber}
        onCancel={() => setReviewing(false)} onApply={review => {
          if (hasManual || stale || review.errors.length || !review.lines.length) return;
          setDispatch(review); setReviewing(false); setError('');
        }} /> : rows.some(r => r.item.shipped < r.quantity) && <div className="flex flex-wrap items-center gap-2">
          <Button type="button" className="min-h-11" variant="outline" disabled={hasManual}
            onClick={() => { setError(''); setReviewing(true); }}>貼上或讀取寄貨單</Button>
          <span className="text-muted-foreground">{hasManual ? '要改用寄貨單，請先清空本次數量。' : '支援 Google 試算表貼上、CSV、TSV'}</span>
        </div>}
      {rows.map(({ item, name, unit, quantity, value, transit, extra, balance }, index) =>
        <div key={item.productId} className="min-w-0 space-y-2 rounded-lg bg-muted/40 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <strong className="min-w-0 [overflow-wrap:anywhere]">{name}</strong>
            <span className="text-muted-foreground">待寄 {quantity - item.shipped} {unit}
              {!original.direct && <> · 在途 {transit} {unit} · 待收 {quantity - item.received} {unit}</>}
            </span>
          </div>
          <div className={original.direct ? 'grid' : 'grid grid-cols-2 gap-3'}>
            <label className="min-w-0 font-semibold">本次寄出（{unit}）
              <Input aria-label={name + '本次寄出'} inputMode="numeric" className={field} placeholder="0"
                disabled={reviewing || quantity === item.shipped} readOnly={Boolean(dispatch)}
                value={value.shipped} onChange={event => change(index, 'shipped', event.target.value)} />
            </label>
            {!original.direct && <label className="min-w-0 font-semibold">本次實收（{unit}）
              <Input aria-label={name + '本次實收'} inputMode="numeric" className={field} placeholder="0"
                disabled={reviewing || quantity === item.received} value={value.received} onChange={event => change(index, 'received', event.target.value)} />
            </label>}
          </div>
          {balance !== null && (balance < 0
            ? <p className="text-destructive">實收超過已寄出量 {Math.abs(balance)} {unit}，請核對。</p>
            : <p className="font-semibold">{balance ? '仍有 ' + balance + ' ' + unit + ' 在途或待查' : '已寄出數量全數收到'}</p>)}
          {extra > 0 && extra <= quantity - item.shipped && <div className="flex flex-wrap items-center gap-x-3">
            <span role="status" className="font-semibold text-amber-900 dark:text-amber-200">本次將一併補登寄出 {extra} {unit}</span>
            <button type="button" className="min-h-10 underline" onClick={() => change(index, 'shipped', '0')}>取消補登</button>
          </div>}
        </div>)}
    </fieldset>
    {stale ? <p role="alert" className="text-destructive">批次已更新，請取消並重新核對本次數量。</p>
      : error && <p role="alert" className="text-destructive [overflow-wrap:anywhere]">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button className="min-h-11" type="submit" disabled={busy || stale || reviewing}>{busy ? '儲存中…' : '儲存本次紀錄'}</Button>
      <Button className="min-h-11" type="button" variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
    </div>
  </form>;
}
