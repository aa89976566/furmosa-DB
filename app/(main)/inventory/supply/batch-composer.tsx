'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { describePurchaseRule, purchaseGapUnit } from '@/lib/inventory/purchase-rule';
import type { SupplySettings } from '@/lib/inventory/supply-settings';
import type { PurchaseUnitReference } from '@/lib/inventory/purchase-unit-reference';
import { termGaps } from '@/lib/inventory/vendor-terms';
import { canRegister, orderAdvice, type OrderChannel } from '@/lib/inventory/vendor-order-guide';
import { modeLabel } from '@/lib/inventory/supply';
import { vendorQuantityIssue, type VendorBatch } from '@/lib/inventory/vendor-batches';
import { googleSheetUrl } from '@/lib/inventory/vendor-sheets';
import { registerVendorBatch } from './batch-actions';

export type OrderProduct = SupplySettings & {
  name: string; sku: string; pending: number; channel: OrderChannel; reference: PurchaseUnitReference | null;
};

const label = (unit: string) => unit === 'g' ? '克' : unit;
const clean = (name: string) => name.replace(/\s+/g, ' ').trim();

function OrderingMethod({ product, vendorName }: { product: OrderProduct; vendorName: string }) {
  const { kind, url } = product.channel;
  if (kind === 'line' && !url) return <p className="mt-1 font-semibold">在 LINE 搜尋「{vendorName}」叫貨</p>;
  if (kind === 'sheet') return <p className="mt-1 font-semibold">使用上方訂貨表</p>;
  if (url) return <a target="_blank" rel="noopener noreferrer" href={url} className="inline-block py-1 font-semibold underline underline-offset-2">
    {kind === 'line' ? 'LINE 聯絡廠商' : kind === 'web' ? '商品訂購頁' : '廠商聯絡頁 · 先確認叫貨方式'} ↗
  </a>;
  return <a target="_blank" rel="noopener noreferrer" href={'/inventory/supply?product=' + encodeURIComponent(product.id)}
    className="inline-block py-1 font-semibold text-amber-800 underline dark:text-amber-300">確認叫貨管道</a>;
}

export function BatchComposer({ vendorName, vendorId, products, onSaved, onCancel, outstanding }: {
  vendorName: string; vendorId: string; products: OrderProduct[]; onSaved: (batch: VendorBatch) => void; onCancel: () => void; outstanding: Set<string>;
}) {
  const available = products.filter(canRegister);
  const directCount = available.filter(p => p.mode === 'direct').length;
  const [direct, setDirect] = useState(directCount > 0 && directCount === available.length);
  const [quantity, setQuantity] = useState<Record<string, { value: string; version: string }>>({});
  const [search, setSearch] = useState('');
  const [number, setNumber] = useState('');
  const [url, setUrl] = useState('');
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    setNumber(previous => previous || 'BH-' + crypto.randomUUID().slice(0, 8).toUpperCase());
  }, []);

  const key = search.trim().toLowerCase();
  // A changed package must never silently reinterpret a draft quantity in a different unit.
  const currentVersions = new Map(available.map(p => [p.id, p.version]));
  const stale = Object.entries(quantity).some(([id, entry]) => entry.value && currentVersions.get(id) !== entry.version);
  const rows = available.filter(p => (p.mode === 'direct') === direct).map(p => {
    const raw = quantity[p.id]?.version === p.version ? quantity[p.id].value.trim() : '';
    const count = Number(raw);
    const issue = !raw ? null : /^\d+$/.test(raw) ? vendorQuantityIssue(p.rule, count) : '叫貨量須為正整數';
    return { ...p, picked: Boolean(raw), count, issue };
  });
  const selected = rows.filter(p => p.picked);
  const visible = rows.filter(p => p.picked || (p.name + ' ' + p.sku).toLowerCase().includes(key));
  const valid = !stale && selected.length > 0 && selected.length <= 100 && !selected.some(p => p.issue);
  const text = ['您好，想訂以下商品，請協助確認數量及預計寄出日。', ...selected.map(p =>
    '・' + clean(p.name) + ' × ' + p.count + ' ' + label(p.rule.unit))].join('\n');

  function switchTo(value: boolean) {
    if (value === direct || busy) return;
    if ((selected.length || url) && !window.confirm('切換收貨方式會清除已填的數量與寄貨連結，確定切換？')) return;
    setDirect(value); setQuantity({}); setSearch(''); setUrl(''); setError(''); setResult('');
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('已複製，尚未送出。');
    } catch { setResult('請選取上方文字，手動複製。'); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !valid || !number.trim()) return;
    const data = new FormData();
    data.set('vendorId', vendorId);
    data.set('direct', direct ? '1' : '0');
    data.set('number', number.trim());
    try { data.set('dispatchUrl', googleSheetUrl(url) ?? ''); }
    catch { setError('請填寫有效的 Google 試算表連結，或留空沿用廠商設定。'); return; }
    for (const p of selected) {
      data.append('productId', p.id);
      data.append('quantity', String(p.count));
      data.append('unit', p.rule.unit);
      data.append('version', p.version);
    }
    submitting.current = true;
    setBusy(true); setError('');
    try {
      const response = await registerVendorBatch(data);
      if ('error' in response) setError(response.error);
      else onSaved(response.batch);
    } catch { setError('無法確認儲存結果，請重新整理核對，勿重複送出。'); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <form onSubmit={submit} onKeyDown={event => {
    // Enter in search or quantity fields must not register an order.
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) event.preventDefault();
  }} aria-label="新增叫貨" className="min-w-0 rounded-2xl border bg-card p-4 text-sm sm:p-5 [overflow-wrap:anywhere]">
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-bold">新增叫貨</h3>
        <Button type="button" variant="ghost" onClick={onCancel}>取消</Button>
      </div>
      {stale && <div role="alert" className="space-y-2 rounded-lg bg-amber-50 p-3 text-amber-950">
        <p>有商品設定已變更，請清除該品項原先的數量，再依新規格填寫。</p>
        <button type="button" className="font-semibold underline" onClick={() => {
          setQuantity(Object.fromEntries(Object.entries(quantity).filter(([id, q]) => q.version === currentVersions.get(id))));
          setResult(''); setError('');
        }}>只清除已變更品項的叫貨量</button>
      </div>}
      {available.length > 0 ? <>
        <div className="flex flex-wrap gap-2">
          {[false, true].map(value => {
            const count = value ? directCount : available.length - directCount;
            return <Button type="button" key={String(value)} aria-pressed={direct === value} disabled={!count}
              variant={direct === value ? 'default' : 'outline'} className="min-h-11 px-3" onClick={() => switchTo(value)}>
              {value ? '廠商直寄' : '送到匠寵'} · {count}</Button>;
          })}
        </div>
        <p className="text-muted-foreground">{direct ? '每個收件地址分開叫貨，收件資訊請另向廠商提供。' : '填入本次叫貨量，留白即可略過。待處理筆數僅供參考。'}</p>
        <Input type="search" aria-label="搜尋叫貨商品" placeholder="搜尋品名或 SKU，已填商品會保留" className="h-11 text-base"
          value={search} onChange={event => setSearch(event.target.value)} />
        <ul className="max-h-96 divide-y overflow-y-auto border-y">
          {visible.map(p => <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3 pr-1">
            <div className="min-w-0 flex-1 basis-56">
              <h4 className="font-bold">{p.name}</h4>
              <p className="mt-1 text-xs text-muted-foreground">{p.sku} · {modeLabel[p.mode]}{p.pending > 0 && ' · 待處理 ' + p.pending + ' 筆'}</p>
              <p className="mt-1">{describePurchaseRule(p.rule)}</p>
              {termGaps(p).length > 0 && <p className="mt-1 text-amber-800 dark:text-amber-300">請先核對{termGaps(p).join('、')}</p>}
              <OrderingMethod product={p} vendorName={vendorName} />
              {outstanding.has(p.id) && <p className="mt-1 text-amber-800 dark:text-amber-300">前批尚未完成，請確認是否再訂。</p>}
            </div>
            <div>
              <label className="flex items-center gap-2">
                <Input aria-label={p.name + '叫貨量'} className="h-11 w-28 text-right text-base" inputMode="numeric"
                  value={quantity[p.id]?.version === p.version ? quantity[p.id].value : ''} placeholder="叫貨量" aria-invalid={Boolean(p.issue)}
                  onChange={event => { setQuantity({ ...quantity, [p.id]: { value: event.target.value, version: p.version } }); setResult(''); setError(''); }} />
                {label(p.rule.unit)}
              </label>
              {p.issue ? <p role="alert" className="mt-1 text-destructive">{p.issue}</p>
                : p.picked && (p.rule.packGrams || p.rule.contents) && <p className="mt-1 text-right">共 {p.count * (p.rule.packGrams ?? p.rule.contents!.quantity)} {label(purchaseGapUnit(p.rule))}</p>}
            </div>
          </li>)}
          {!visible.length && <li className="py-4 text-center text-muted-foreground">沒有符合的商品。</li>}
        </ul>
      </> : <p>目前沒有可叫貨的商品。請先在商品設定廠商、供貨方式及進貨規格。</p>}
      {available.length > 0 && <>
        <div className="space-y-2 rounded-xl bg-muted/50 p-3">
          <h4 className="font-bold">叫貨內容 · {selected.length} 項</h4>
          {valid ? <p className="select-text whitespace-pre-wrap leading-6">{text}</p> : !stale && selected.length > 0 &&
            <p role="alert">{selected.length > 100 ? '單批最多 100 項，請拆批。' : '請先修正上方數量。'}</p>}
          {selected.length > 0 && <p className="font-semibold">{orderAdvice(selected.map(p => p.channel))}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={!valid} onClick={copy}>複製叫貨內容</Button>
            {valid && result && <p role="status">{result}</p>}
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="min-w-0 space-y-1">叫貨批號
            <Input required maxLength={80} aria-label="叫貨批號" className="h-11 text-base" value={number} onChange={event => setNumber(event.target.value)} />
          </label>
          <label className="min-w-0 space-y-1">本批寄貨明細表連結（選填）
            <Input type="url" aria-label="本批寄貨明細表連結" className="h-11 text-base" placeholder="留空沿用廠商設定" value={url} onChange={event => setUrl(event.target.value)} />
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-muted-foreground">向廠商送出後再登記。HQ 不會代送、填表或入庫。</p>
          <Button type="submit" className="min-h-11" disabled={!valid || !number.trim() || busy}>{busy ? '登記中…' : '登記已叫貨'}</Button>
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </>}
    </fieldset>
  </form>;
}
