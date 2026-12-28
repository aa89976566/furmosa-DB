'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { VendorBatchError, type VendorBatch } from '@/lib/inventory/vendor-batches';
import { reviewDispatch, type DispatchReview } from '@/lib/inventory/vendor-dispatch';

type Props = {
  batch: VendorBatch;
  vendor: { name: string; code: string };
  documentNumber: string;
  onApply: (value: DispatchReview) => void;
  onCancel: () => void;
};

export function DispatchPreview({ batch, vendor, documentNumber, onApply, onCancel }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const review = useMemo(() => {
    if (!text.trim()) return null;
    try { return reviewDispatch(batch, vendor, text); }
    catch (e) {
      return { document: '', lines: [], errors: [e instanceof VendorBatchError ? e.message : '無法讀取，請確認檔案格式。'] };
    }
  }, [batch, vendor, text]);
  const conflict = review?.document && documentNumber.trim()
    && review.document.toUpperCase() !== documentNumber.trim().normalize('NFKC').toUpperCase();

  async function load(file: File) {
    setText(''); setError('');
    if (file.size > 128 * 1024) { setError('檔案超過 128 KiB，請改貼本次寄貨的範圍。'); return; }
    setBusy(true);
    try { setText(await file.text()); }
    catch { setError('讀檔失敗，請改用貼上。'); }
    finally { setBusy(false); }
  }

  return <section aria-label="核對寄貨單" className="min-w-0 space-y-3 rounded-xl border bg-background p-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>核對寄貨單 · {vendor.name} · {batch.number}</strong>
      {batch.dispatchUrl && <a className="py-2 underline" target="_blank" rel="noopener noreferrer" href={batch.dispatchUrl}>開啟本批寄貨明細 ↗</a>}
    </div>
    <p>從 Google 試算表複製一張單的標題和明細。只選本次寄出的品項，不含累計量、個資或合計列。</p>
    <p className="text-muted-foreground">必填「品名或 SKU、寄出數量、單位」，可加「寄貨單號」。最多 100 筆，原表內容只在本機核對。</p>
    <textarea aria-label="寄貨單明細" className="block w-full min-w-0 rounded-lg border bg-card p-3 text-base" rows={4}
      disabled={busy} value={text} autoComplete="off" spellCheck={false}
      placeholder={'品名,寄出數量,單位,寄貨單號\n雞肉丁凍乾,1,公斤,S-001'}
      onChange={event => { setText(event.target.value); setError(''); }} />
    <label className="block font-semibold">或選擇 UTF-8 的 CSV、TSV 檔
      <input type="file" accept=".csv,.tsv" aria-label="選擇寄貨單檔案" disabled={busy}
        className="mt-1 block min-h-11 w-full min-w-0 text-sm file:mr-2 file:min-h-11 file:rounded-lg file:border file:bg-card file:px-3 file:text-foreground"
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void load(file);
        }} />
    </label>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {review && (review.errors.length || conflict
      ? <div role="alert" className="space-y-1 text-destructive">
        <p className="font-bold">尚未帶入，請先核對</p>
        {conflict && <p>表上的單號與已填單號不同。</p>}
        {review.errors.map(line => <p key={line}>{line}</p>)}
      </div>
      : <div className="space-y-2 border-t pt-3">
        <strong>符合 {review.lines.length} 項{review.document ? ' · ' + review.document : ' · 單據編號請另填'}</strong>
        <ul className="max-h-64 divide-y overflow-auto">{review.lines.map(line =>
          <li key={line.productId} className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2">
            <strong>{line.name}</strong>
            <span>本次寄出 {line.source}{line.source !== line.quantity + ' ' + line.unit && ' → ' + line.quantity + ' ' + line.unit}
              {' · '}{line.remaining > 0 ? '仍待寄 ' + line.remaining + ' ' + line.unit : '寄齊'}</span>
          </li>)}</ul>
        <p className="text-muted-foreground">未列出的商品維持原進度。只帶入寄出量，尚未儲存{batch.direct ? '。' : '，實收請點貨後再填。'}</p>
      </div>)}
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" className="min-h-11" disabled={busy || !review?.lines.length || Boolean(conflict) || Boolean(review?.errors.length)}
        onClick={() => review && onApply(review)}>帶入本次寄出</Button>
      <Button type="button" className="min-h-11" variant="outline" onClick={onCancel}>取消核對</Button>
    </div>
  </section>;
}
