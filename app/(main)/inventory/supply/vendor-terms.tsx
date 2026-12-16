'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { SupplyEditor } from '@/components/products/supply-editor';
import { describePurchaseRule } from '@/lib/inventory/purchase-rule';
import type { SupplySettings } from '@/lib/inventory/supply-settings';
import { inquiryFields, needsReview, termGaps, termsInquiry } from '@/lib/inventory/vendor-terms';
import type { OrderProduct } from './batch-composer';

export function VendorTerms({ products, onSaved }: { products: OrderProduct[]; onSaved: (result: SupplySettings) => void }) {
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [askMinimum, setAskMinimum] = useState(false);
  const [editing, setEditing] = useState('');
  const [saved, setSaved] = useState('');
  const [feedback, setFeedback] = useState('');
  const items = products.filter(p => p.mode !== 'make');
  if (!items.length) return null;
  const pending = items.filter(needsReview);
  const visible = showAll ? items : pending;
  const inquiry = termsInquiry(items, selected, askMinimum);

  function toggleMinimum(checked: boolean) {
    setAskMinimum(checked);
    setFeedback('');
    if (!checked) {
      const eligible = new Set(items.filter(p => inquiryFields(p, false).length).map(p => p.id));
      setSelected(ids => ids.filter(id => eligible.has(id)));
    }
  }

  function choose(id: string, checked: boolean) {
    setFeedback('');
    setSelected(ids => checked ? [...ids, id] : ids.filter(value => value !== id));
  }

  async function copy() {
    if (!inquiry.text) return;
    try {
      await navigator.clipboard.writeText(inquiry.text);
      setFeedback('已複製，請向廠商詢問。尚未送出。');
    } catch { setFeedback('請選取上方文字，手動複製。'); }
  }

  return <section aria-label="進貨規格核對" className="min-w-0 space-y-3 rounded-2xl border bg-card p-4 text-sm sm:p-5 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-base font-bold">進貨規格 · {pending.length} 項待核對</h3>
        <p className="mt-1 text-muted-foreground">點「設定」即可自行訂定每項商品的最低叫貨量。需要詢問廠商時再勾選品項。</p>
      </div>
      <Button type="button" className="min-h-11" variant="outline" aria-expanded={open}
        onClick={() => { if (!open && !pending.length) setShowAll(true); setOpen(!open); }}>
        {open ? '收起進貨規格' : '核對進貨規格'}
      </Button>
    </div>
    {saved && <p role="status" className="font-semibold text-emerald-800 dark:text-emerald-300">{saved}</p>}
    {open && <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
        {pending.some(p => !p.rule?.minimum) && <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input type="checkbox" className="size-5 shrink-0 accent-black" aria-label="一併詢問最低叫貨量"
            checked={askMinimum} onChange={event => toggleMinimum(event.target.checked)} />
          一併詢問最低叫貨量
        </label>}
        <button type="button" disabled={Boolean(editing)} className="min-h-10 font-semibold underline disabled:opacity-50"
          onClick={() => setShowAll(!showAll)}>{showAll ? '只看待核對' : '查看全部 ' + items.length + ' 項'}</button>
      </div>
      <ul className="divide-y border-y">{visible.map(p => {
        const gaps = termGaps(p, false);
        if (p.mode === 'unknown') gaps.unshift('供貨方式');
        const reference = p.reference;
        return <li key={p.id} className="space-y-2 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex min-w-0 flex-1 basis-52 items-start gap-3">
              {inquiryFields(p, askMinimum).length > 0 && <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-black"
                aria-label={'詢問' + p.name} checked={selected.includes(p.id)} onChange={event => choose(p.id, event.target.checked)} />}
              <span className="min-w-0 space-y-1">
                <strong className="block">{p.name} <span className="text-xs font-normal text-muted-foreground">{p.sku}</span></strong>
                {p.rule && <span className="block">{describePurchaseRule(p.rule)}</span>}
                {reference && !p.rule && <span className="block text-muted-foreground">
                  歷史採購 · {reference.unit === 'g' ? '克' : '隻'}{reference.conflict && ' · 單位不同，請先確認換算'}
                </span>}
                {gaps.length > 0 && <span className="block text-amber-800 dark:text-amber-300">待補 {gaps.join('、')}</span>}
                {!p.rule?.minimum && <span className="block text-muted-foreground">最低叫貨量可自行設定</span>}
                {p.pending > 0 && <span className="block text-xs text-muted-foreground">待備貨 {p.pending} 筆</span>}
              </span>
            </label>
            {editing !== p.id && <Button type="button" variant="outline" className="min-h-11" disabled={Boolean(editing)}
              aria-label={'設定' + p.name} onClick={() => { setEditing(p.id); setSaved(''); }}>設定</Button>}
          </div>
          {editing === p.id && <SupplyEditor row={p} reference={reference} onClose={result => {
            if (result) {
              onSaved(result);
              choose(p.id, false);
              setSaved(p.name + ' 已儲存。請核對下方叫貨量，尚未下單。');
            }
            setEditing('');
          }} />}
        </li>;
      })}</ul>
      {!visible.length && <p className="text-muted-foreground">已填齊供貨方式、進貨單位、最低量及加訂量。</p>}
      {selected.length > 0 && <div className="space-y-2 rounded-xl bg-muted/50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>規格詢問 · 已選 {selected.length} 項</strong>
          <button type="button" className="py-2 underline" onClick={() => { setSelected([]); setAskMinimum(false); setFeedback(''); }}>取消勾選</button>
        </div>
        {inquiry.error ? <p role="alert" className="text-destructive">{inquiry.error}</p> : <>
          <textarea aria-label="規格詢問內容" className="w-full rounded-lg border bg-card p-3 text-base" readOnly
            rows={Math.min(10, selected.length + 5)} value={inquiry.text} onFocus={event => event.currentTarget.select()} />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" className="min-h-11" onClick={copy}>複製詢問內容</Button>
            {feedback && <span role="status">{feedback}</span>}
          </div>
        </>}
      </div>}
    </>}
  </section>;
}
