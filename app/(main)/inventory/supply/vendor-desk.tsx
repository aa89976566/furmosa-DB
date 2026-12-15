'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ChevronRight, ExternalLink, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { VendorSheets } from '@/lib/inventory/vendor-sheets';
import { batchMeasure, type VendorBatch } from '@/lib/inventory/vendor-batches';
import { BatchComposer, type OrderProduct } from './batch-composer';
import { DeliveryForm } from './delivery-form';

const base = '/inventory/supply?tab=vendors';
const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const amount = (quantity: number, unit: string) => quantity.toLocaleString('zh-TW') + ' ' + (unit === 'g' ? '克' : unit);
type Vendor = { id: string; name: string; code: string; active: boolean; sheets: VendorSheets };
type VendorRow = { id: string; name: string; code: string; count: number; inactive: boolean; order: boolean; dispatch: boolean; history: boolean };

export function VendorPicker({ rows, editable }: { rows: VendorRow[]; editable: boolean }) {
  const [query, setQuery] = useState('');
  const visible = rows.filter(v => (v.name + ' ' + v.code).toLowerCase().includes(query.trim().toLowerCase()));
  return <section aria-label="選擇廠商" className="rounded-2xl border bg-card">
    <div className="flex flex-wrap items-center justify-between gap-4 border-b p-4 sm:p-5">
      <div>
        <h2 className="text-xl font-bold">選擇廠商</h2>
        <p className="mt-1 text-sm text-muted-foreground">同一家廠商一次叫貨，分批核對寄出與實收。最近登記的廠商排在前面。</p>
      </div>
      <label className="relative min-w-0 flex-1 basis-52 sm:max-w-sm">
        <Search className="absolute left-3 top-3.5" size={18} aria-hidden />
        <Input type="search" aria-label="搜尋廠商" className="h-12 pl-10 text-base" value={query} onChange={e => setQuery(e.target.value)} placeholder="廠商名稱或編號" />
      </label>
      {editable && <Link prefetch={false} className="py-2 text-sm font-bold underline" href="/vendors/new">新增廠商</Link>}
    </div>
    <ul className="divide-y">{visible.map(v => <li key={v.id}>
      <a href={base + '&vendor=' + encodeURIComponent(v.id)} className="flex items-center justify-between gap-3 p-4 hover:bg-muted/50 sm:p-5">
        <div className="min-w-0">
          <h3 className="break-words font-bold">{v.name}{v.inactive && '（已停用）'}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{v.code} · {v.count} 項商品{v.history && ' · 有叫貨紀錄'}</p>
        </div>
        <span className="ml-auto flex flex-wrap justify-end gap-1 text-xs">
          {v.order && <span className="rounded-md bg-emerald-50 px-2 py-1 text-emerald-900">訂貨表</span>}
          {v.dispatch && <span className="rounded-md bg-amber-50 px-2 py-1 text-amber-900">寄貨明細</span>}
        </span>
        <ChevronRight className="shrink-0" size={18} aria-hidden />
      </a>
    </li>)}</ul>
    {!visible.length && <p className="p-6 text-center text-muted-foreground">找不到符合的廠商。</p>}
  </section>;
}

function SheetLink({ url, children }: { url: string; children: string }) {
  return <a target="_blank" rel="noopener noreferrer" href={url} className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold underline underline-offset-2">{children}<ExternalLink size={14} aria-hidden /></a>;
}

function complete(batch: VendorBatch) {
  return batch.items.every(i => (batch.direct ? i.shipped : i.received) === batchMeasure(i).quantity);
}

function BatchCard({ batch, editable, onSaved, prefill }: {
  batch: VendorBatch; editable: boolean; onSaved: (batch: VendorBatch) => void; prefill?: string;
}) {
  const [editing, setEditing] = useState(false);
  const done = complete(batch);
  const label = done ? (batch.direct ? '已寄齊' : '已收齊')
    : batch.items.some(i => i.received) ? '部分到貨'
    : batch.items.some(i => i.shipped) ? (batch.direct ? '部分寄出' : '待收貨') : '待寄出';
  return <section aria-label={'叫貨批次 ' + batch.number} className="min-w-0 rounded-2xl border bg-card p-4 text-sm sm:p-5 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-lg font-bold">{batch.number}</h3>
          <span className={'rounded-md px-2 py-1 font-bold ' + (done ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-100 text-amber-950')}>{label}</span>
        </div>
        <p className="mt-1 text-muted-foreground">{time.format(new Date(batch.created))} · {batch.direct ? '廠商直寄' : '送到匠寵'} · {batch.items.length} 項</p>
      </div>
      <div className="flex flex-wrap gap-x-4">
        {batch.orderUrl && <SheetLink url={batch.orderUrl}>原訂貨表</SheetLink>}
        {batch.dispatchUrl && <SheetLink url={batch.dispatchUrl}>本批寄貨明細</SheetLink>}
      </div>
    </div>
    <ul className="my-3 divide-y border-y">{batch.items.map(item => {
      const { quantity, unit } = batchMeasure(item);
      const left = quantity - (batch.direct ? item.shipped : item.received);
      return <li key={item.productId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 tabular-nums">
        <div><h4 className="font-bold">{item.name}</h4>
          <p className="text-muted-foreground">叫貨 {amount(item.quantity, item.unit)}{unit !== item.unit && '（共 ' + amount(quantity, unit) + '）'}</p>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>已寄 {amount(item.shipped, unit)}</span>
          {!batch.direct && <span>實收 {amount(item.received, unit)}</span>}
          {left > 0 && <strong className="text-amber-800 dark:text-amber-300">{batch.direct ? '未寄 ' : '未收 '}{amount(left, unit)}</strong>}
        </div>
      </li>;
    })}</ul>
    {batch.events.length > 0 && <details className="mb-2">
      <summary className="cursor-pointer py-2 font-semibold">單據紀錄（{batch.events.length}）</summary>
      <ul className="divide-y rounded-xl bg-muted/50 px-3">{batch.events.slice().reverse().map(event =>
        <li key={event.document} className="py-3">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <span className="font-bold">{event.document} · {time.format(new Date(event.date))}</span>
            {event.url && <SheetLink url={event.url}>開啟本次寄貨單</SheetLink>}
          </div>
          {event.lines.map(line => {
            const item = batch.items.find(i => i.productId === line.productId);
            if (!item || !(line.shipped || line.received)) return null;
            const { unit } = batchMeasure(item);
            return <p key={line.productId} className="mt-1">{item.name}
              {line.shipped > 0 && ' · 寄出 ' + amount(line.shipped, unit)}
              {line.received > 0 && ' · 實收 ' + amount(line.received, unit)}</p>;
          })}
        </li>)}</ul>
    </details>}
    {editing && editable && !done
      ? <DeliveryForm key={batch.id} batch={batch} onSaved={saved => { setEditing(false); onSaved(saved); }} onCancel={() => setEditing(false)} />
      : <div className="flex flex-wrap items-center gap-3">
        {!done && editable && <Button type="button" className="min-h-11" onClick={() => setEditing(true)}>{batch.direct ? '登記直寄' : '登記寄出／實收'}</Button>}
        {editable && !batch.direct && prefill === '' && <a className="py-2 font-semibold underline" href={'/inventory/purchase-orders/new?vendor=' + encodeURIComponent(batch.vendorId) + '&batch=' + encodeURIComponent(batch.id)}>帶入或查看採購單</a>}
        {prefill && <span className="text-muted-foreground">{prefill}</span>}
      </div>}
  </section>;
}

export function VendorDesk({ vendor, products, initial, editable, prefill }: {
  vendor: Vendor; products: OrderProduct[]; initial: VendorBatch[]; editable: boolean; prefill: Record<string, string>;
}) {
  const canCreate = editable && vendor.active;
  const [composing, setComposing] = useState(canCreate && !initial.length);
  const [changes, setChanges] = useState<VendorBatch[]>([]);
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  function saved(value: VendorBatch) {
    setChanges(previous => [value, ...previous.filter(b => b.id !== value.id)]);
    setNotice('已登記 ' + value.number + '，僅供追蹤，未變更庫存。');
    setSearch('');
    if (!value.events.length) setComposing(false);
  }
  const batches = [...changes.filter(local => {
    const source = initial.find(v => v.id === local.id);
    return !source || source.events.length <= local.events.length;
  }), ...initial.filter(b => !changes.some(c => c.id === b.id && c.events.length >= b.events.length))];
  const key = search.trim().toLowerCase();
  const shown = batches.filter(b => !key || [b.number, ...b.events.map(e => e.document), ...b.items.map(i => i.name)].some(t => t.toLowerCase().includes(key)));
  return <div className="space-y-4">
    <div className="space-y-3 rounded-2xl border bg-card p-4 sm:p-5">
      <a className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline" href={base}><ArrowLeft size={15} /> 所有廠商</a>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-words text-xl font-bold">{vendor.name} <span className="text-sm font-normal text-muted-foreground">{vendor.code}{!vendor.active && ' · 已停用'}</span></h2>
        {canCreate && !composing && <Button type="button" className="min-h-11" onClick={() => { setComposing(true); setNotice(''); }}><Plus size={18} className="mr-1" />新增叫貨</Button>}
      </div>
      <div className="flex flex-wrap items-center gap-x-5 border-t pt-2">
        {vendor.sheets.order && <SheetLink url={vendor.sheets.order}>開啟訂貨表</SheetLink>}
        {vendor.sheets.dispatch && <SheetLink url={vendor.sheets.dispatch}>開啟寄貨明細表</SheetLink>}
        {!vendor.sheets.order && !vendor.sheets.dispatch && <p className="text-sm text-muted-foreground">未設定固定表單，仍可使用 LINE 或網頁叫貨。</p>}
        {editable && <a className="py-2 text-sm underline sm:ml-auto" href={'/vendors/' + encodeURIComponent(vendor.id) + '#vendor-sheets'}>設定廠商表單</a>}
      </div>
    </div>
    {notice && <p role="status" className="rounded-xl bg-emerald-50 p-3 font-semibold text-emerald-900">{notice}</p>}
    {canCreate && composing && <BatchComposer vendorId={vendor.id} products={products} onSaved={saved} onCancel={() => setComposing(false)}
      outstanding={new Set(batches.filter(b => !complete(b)).flatMap(b => b.items.filter(i => (b.direct ? i.shipped : i.received) < batchMeasure(i).quantity).map(i => i.productId)))} />}
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
      <h2 className="text-lg font-bold">叫貨紀錄 <span className="text-sm font-normal text-muted-foreground">{batches.filter(b => !complete(b)).length} 批待追蹤</span></h2>
      {batches.length > 0 && <Input type="search" className="min-w-0 text-base sm:max-w-xs" aria-label="搜尋叫貨紀錄" value={search} onChange={e => setSearch(e.target.value)} placeholder="批號、單據編號或品名" />}
    </div>
    <p className="text-sm text-muted-foreground">寄出與實收只供核對。入庫請另在採購單確認，廠商直寄請回訂單備貨更新進度。</p>
    {!editable && <p className="text-sm text-muted-foreground">目前為檢視模式，請由倉管或管理員登記。</p>}
    {shown.map(b => <BatchCard key={b.id} batch={b} editable={editable} onSaved={saved} prefill={prefill[b.id]} />)}
    {!shown.length && <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">{key ? '沒有符合的批次。' : '還沒有叫貨紀錄。'}</p>}
  </div>;
}
