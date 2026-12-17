'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ChevronRight, ExternalLink, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { canRegister, currentOrderProduct, type VendorSummary } from '@/lib/inventory/vendor-order-guide';
import type { SupplySettings } from '@/lib/inventory/supply-settings';
import type { VendorSheets } from '@/lib/inventory/vendor-sheets';
import { batchItemLabel, batchMeasure, type VendorBatch } from '@/lib/inventory/vendor-batches';
import { BatchComposer, type OrderProduct } from './batch-composer';
import { VendorTerms } from './vendor-terms';
import { DeliveryForm } from './delivery-form';

const base = '/inventory/supply?tab=vendors';
const time = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const amount = (quantity: number, unit: string) => quantity.toLocaleString('zh-TW') + ' ' + (unit === 'g' ? '克' : unit);
type Vendor = { id: string; name: string; code: string; active: boolean; sheets: VendorSheets };
type VendorRow = VendorSummary & {
  id: string; name: string; code: string; inactive: boolean; history: boolean;
};

const filters = ['全部', '可登記', '待設定', 'LINE', '網頁', '訂貨表', '寄貨明細'] as const;
function matches(v: VendorRow, filter: typeof filters[number]) {
  if (filter === '全部') return true;
  if (v.inactive) return false;
  switch (filter) {
    case '可登記': return v.ready > 0;
    case '待設定': return v.incomplete > 0 || v.missing > 0 || v.needsSource || !v.ready && !v.make;
    case 'LINE': return v.line;
    case '網頁': return v.web;
    case '訂貨表': return v.order;
    case '寄貨明細': return v.dispatch;
  }
}

export function VendorPicker({ rows, editable, initialQuery = '' }: { rows: VendorRow[]; editable: boolean; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<typeof filters[number]>('全部');
  const searched = rows.filter(v => (v.name + ' ' + v.code).toLowerCase().includes(query.trim().toLowerCase()));
  const visible = searched.filter(v => matches(v, filter));
  return <section aria-label="選擇廠商" className="rounded-2xl border bg-card">
    <div className="flex flex-wrap items-center justify-between gap-4 border-b p-4 sm:p-5">
      <div>
        <h2 className="text-xl font-bold">選擇廠商</h2>
        <p className="mt-1 text-sm text-muted-foreground">先選廠商，依商品確認叫貨管道和進貨規格。</p>
      </div>
      <label className="relative min-w-0 flex-1 basis-52 sm:max-w-sm">
        <Search className="absolute left-3 top-3.5" size={18} aria-hidden />
        <Input type="search" aria-label="搜尋廠商" className="h-12 pl-10 text-base" value={query} onChange={e => setQuery(e.target.value)} placeholder="廠商名稱或編號" />
      </label>
      {editable && <Link prefetch={false} className="py-2 text-sm font-bold underline" href="/vendors/new">新增廠商</Link>}
    </div>
    <div className="flex flex-wrap gap-1 border-b p-3" role="group" aria-label="依廠商設定篩選">
      {filters.map(item => <button key={item} type="button" onClick={() => setFilter(item)} aria-pressed={filter === item}
        className="min-h-10 rounded-lg px-3 text-sm font-semibold hover:bg-muted aria-pressed:bg-[#ffcf19] aria-pressed:text-black">
        {item} <span className="text-xs tabular-nums">{searched.filter(v => matches(v, item)).length}</span>
      </button>)}
    </div>
    <ul className="divide-y">{visible.map(v => <li key={v.id}>
      <a href={base + '&vendor=' + encodeURIComponent(v.id)} className="flex items-center justify-between gap-3 p-4 hover:bg-muted/50 sm:p-5">
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <h3 className="font-bold">{v.name}{v.inactive && '（已停用）'} <span className="text-xs font-normal text-muted-foreground">{v.code}</span></h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {v.inactive ? '僅追蹤既有批次' : v.ready + v.missing + v.make === 0 ? '尚未綁定啟用商品' : [
                v.ready > 0 && '可登記 ' + v.ready + ' 項' + (v.incomplete ? '（其中 ' + v.incomplete + ' 項待確認起訂條件）' : ''), v.missing > 0 && '待設定 ' + v.missing + ' 項',
                v.make > 0 && '接單製作 ' + v.make + ' 項',
              ].filter(Boolean).join(' · ')}{v.history && ' · 有叫貨紀錄'}
            </p>
          </div>
          {!v.inactive && <div className="flex flex-wrap gap-1 text-xs font-medium sm:max-w-[45%] sm:justify-end">
            {v.line && <span className="rounded-md bg-emerald-50 px-2 py-1 text-emerald-900">LINE 叫貨</span>}
            {v.web && <span className="rounded-md bg-muted px-2 py-1">網頁</span>}
            {v.order && <span className="rounded-md bg-muted px-2 py-1">訂貨表</span>}
            {v.dispatch && <span className="rounded-md bg-muted px-2 py-1">寄貨明細</span>}
            {v.needsSource && <span className="rounded-md bg-amber-50 px-2 py-1 text-amber-900">管道待確認</span>}
          </div>}
        </div>
        <ChevronRight className="shrink-0" size={18} aria-hidden />
      </a>
    </li>)}</ul>
    {!visible.length && <p className="p-6 text-center text-muted-foreground">找不到符合的廠商。{(filter !== '全部' || query) &&
      <button type="button" className="ml-1 underline" onClick={() => { setFilter('全部'); setQuery(''); }}>清除篩選</button>}</p>}
  </section>;
}

function SheetLink({ url, children }: { url: string; children: string }) {
  return <a target="_blank" rel="noopener noreferrer" href={url} className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold underline underline-offset-2">{children}<ExternalLink size={14} aria-hidden /></a>;
}

function complete(batch: VendorBatch) {
  return batch.items.every(i => (batch.direct ? i.shipped : i.received) === batchMeasure(i).quantity);
}

export type BatchProgress = { status: string; posted: Record<string, number> };

function BatchCard({ batch, vendor, editable, onSaved, prefill, progress }: {
  progress?: BatchProgress;
  batch: VendorBatch; vendor: Vendor; editable: boolean; onSaved: (batch: VendorBatch) => void; prefill?: string;
}) {
  const [editing, setEditing] = useState(false);
  const done = complete(batch);
  const closed = progress?.status === 'received' || progress?.status === 'cancelled';
  const conflict = progress?.status === 'conflict';
  const cancelledWithGoods = progress?.status === 'cancelled' && batch.items.some(item => item.received > 0);
  const inbound = editable && !batch.direct && vendor.active;
  const orderUrl = '/inventory/purchase-orders/new?vendor=' + encodeURIComponent(batch.vendorId) + '&batch=' + encodeURIComponent(batch.id);
  // An unlinked batch tells us what was counted, not how much was posted.
  const counted = inbound && !closed && !conflict && !prefill ? batch.items.flatMap(item => {
    const posted = progress?.posted[item.productId];
    if (!item.received || (posted !== undefined && item.received <= posted)) return [];
    const { unit } = batchMeasure(item);
    const action = posted === undefined ? '實收 ' + amount(item.received, unit) : '待入庫 ' + amount(item.received - posted, unit);
    return [{ item, action }];
  }) : [];
  const review = counted.length > 0;
  const outstanding = review ? batch.items.flatMap(item => {
    const { quantity, unit } = batchMeasure(item);
    return quantity > item.received ? [{ item, action: '未收 ' + amount(quantity - item.received, unit) }] : [];
  }) : [];
  const label = done ? (batch.direct ? '已寄齊' : '已收齊')
    : batch.items.some(i => i.received) ? '部分到貨'
    : batch.items.some(i => i.shipped) ? (batch.direct ? '部分寄出' : '待收貨') : '待寄出';
  return <section id={'batch-' + batch.id} aria-label={'叫貨批次 ' + batch.number} className="min-w-0 scroll-mt-24 rounded-2xl border bg-card p-4 text-sm sm:p-5 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-lg font-bold">{batch.number}</h3>
          <span className={'rounded-md px-2 py-1 font-bold ' + (done && (batch.direct || progress?.status === 'received') ? 'bg-emerald-50 text-emerald-900' : 'bg-muted text-muted-foreground')}>{label}</span>
          {editable && !batch.direct && <span className="font-semibold">
            {conflict ? '單據待核對' : cancelledWithGoods ? '採購單已作廢但有實收，請核對原單'
              : progress?.status === 'cancelled' ? '採購單已作廢'
              : closed ? '已入庫' : review ? '待核對入庫' : null}
          </span>}
        </div>
        <p className="mt-1 text-muted-foreground">{time.format(new Date(batch.created))} · {batch.direct ? '廠商直寄' : '送到匠寵'} · {batch.items.length} 項</p>
      </div>
      <div className="flex flex-wrap gap-x-4">
        {batch.orderUrl && <SheetLink url={batch.orderUrl}>原訂貨表</SheetLink>}
        {batch.dispatchUrl && <SheetLink url={batch.dispatchUrl}>本批寄貨明細</SheetLink>}
      </div>
    </div>
    {review && <div className="mt-3 space-y-1 rounded-xl bg-amber-50 p-3 text-amber-950 tabular-nums">
      {[counted, outstanding].map((lines, index) => lines.length > 0 && <div key={index} className={index ? 'border-t border-amber-200 pt-1' : 'font-bold'}>
        {lines.slice(0, 2).map(({ item, action }) => <p key={item.productId} className="flex flex-wrap justify-between gap-x-3 py-0.5">
          <span>{batchItemLabel(batch.items, item)}</span><span>{action}</span>
        </p>)}
        {lines.length > 2 && <p>另有 {lines.length - 2} 項{index ? '未收' : '待核對'}，詳見下方明細。</p>}
      </div>)}
      <p className="pt-1 text-sm">{progress ? '只核對這次待入庫的數量，已入庫的不會重算。' : '請先核對採購單，確認後才會入庫。'}</p>
    </div>}
    {editing && editable && !done
      ? <DeliveryForm key={batch.id} batch={batch} vendor={vendor} onSaved={saved => { setEditing(false); onSaved(saved); }} onCancel={() => setEditing(false)} />
      : <div className="mt-3 flex flex-wrap items-center gap-2 empty:hidden">
        {review && <Button asChild className="min-h-11 w-full sm:w-auto"><a href={orderUrl}>核對採購入庫</a></Button>}
        {!done && editable && <Button type="button" variant={review || cancelledWithGoods || conflict ? 'outline' : 'default'} className="min-h-11 w-full sm:w-auto" onClick={() => setEditing(true)}>{batch.direct ? '登記直寄' : '登記寄出／實收'}</Button>}
        {inbound && !review && (!prefill || progress) && <a className="inline-flex min-h-11 items-center font-semibold underline" href={orderUrl}>{closed || conflict || prefill ? '查看採購單' : '帶入或查看採購單'}</a>}
        {prefill && <span className="text-muted-foreground">{prefill}</span>}
      </div>}
    <ul className="my-3 divide-y border-y">{batch.items.map(item => {
      const { quantity, unit } = batchMeasure(item);
      const posted = editable && !batch.direct && !conflict ? progress?.posted[item.productId] : undefined;
      const left = quantity - (batch.direct ? item.shipped : item.received);
      return <li key={item.productId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 tabular-nums">
        <div><h4 className="font-bold">{batchItemLabel(batch.items, item)}</h4>
          <p className="text-muted-foreground">叫貨 {amount(item.quantity, item.unit)}{unit !== item.unit && '（共 ' + amount(quantity, unit) + '）'}</p>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>已寄 {amount(item.shipped, unit)}</span>
          {!batch.direct && <span>實收 {amount(item.received, unit)}</span>}
          {posted !== undefined && progress?.status !== 'cancelled' && <>
            <span>已入庫 {amount(posted, unit)}</span>
            {item.received > posted && <strong>待入庫 {amount(item.received - posted, unit)}</strong>}
          </>}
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
            return <p key={line.productId} className="mt-1">{batchItemLabel(batch.items, item)}
              {line.shipped > 0 && ' · 寄出 ' + amount(line.shipped, unit)}
              {line.received > 0 && ' · 實收 ' + amount(line.received, unit)}</p>;
          })}
        </li>)}</ul>
    </details>}
  </section>;
}

export function VendorDesk({ vendor, products: serverProducts, initial, editable, prefill, progress }: {
  progress: Record<string, BatchProgress>;
  vendor: Vendor; products: OrderProduct[]; initial: VendorBatch[]; editable: boolean; prefill: Record<string, string>;
}) {
  const canCreate = editable && vendor.active;
  const [confirmed, setConfirmed] = useState<Map<string, SupplySettings>>(() => new Map());
  const products = serverProducts.map(p => currentOrderProduct(p, confirmed.get(p.id), vendor.sheets.order));
  const eligible = products.filter(canRegister).length;
  const missing = products.filter(p => p.mode !== 'make' && !canRegister(p)).length;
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
        {canCreate && eligible > 0 && !composing && <Button type="button" className="min-h-11" onClick={() => { setComposing(true); setNotice(''); }}><Plus size={18} className="mr-1" />新增叫貨</Button>}
      </div>
      {vendor.active && <p className="text-sm text-muted-foreground">
        可登記 {eligible} 項 · 待設定 {missing} 項
        {!products.length && ' · 尚未綁定啟用商品'}
        {editable && !products.length && <a className="ml-2 underline" href={'/vendors/' + encodeURIComponent(vendor.id)}>綁定商品</a>}
      </p>}
      <div className="flex flex-wrap items-center gap-x-5 border-t pt-2">
        {vendor.sheets.order && <SheetLink url={vendor.sheets.order}>開啟訂貨表</SheetLink>}
        {vendor.sheets.dispatch && <SheetLink url={vendor.sheets.dispatch}>開啟寄貨明細表</SheetLink>}
        {!vendor.sheets.order && !vendor.sheets.dispatch && <p className="text-sm text-muted-foreground">未設定固定表單，單次寄貨單可直接附在批次。</p>}
        {editable && <a className="py-2 text-sm underline sm:ml-auto" href={'/vendors/' + encodeURIComponent(vendor.id) + '#vendor-sheets'}>設定廠商表單</a>}
      </div>
    </div>
    {canCreate && <VendorTerms products={products} onSaved={patch => {
      setConfirmed(previous => new Map(previous).set(patch.id, patch));
    }} />}
    {notice && <p role="status" className="rounded-xl bg-emerald-50 p-3 font-semibold text-emerald-900">{notice}</p>}
    {canCreate && composing && eligible > 0 && <BatchComposer vendorName={vendor.name} vendorId={vendor.id} products={products} onSaved={saved} onCancel={() => setComposing(false)}
      outstanding={new Set(batches.filter(b => !complete(b)).flatMap(b => b.items.filter(i => (b.direct ? i.shipped : i.received) < batchMeasure(i).quantity).map(i => i.productId)))} />}
    <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
      <h2 className="text-lg font-bold">叫貨紀錄 <span className="text-sm font-normal text-muted-foreground">{batches.filter(b => !complete(b)).length} 批待寄出或收貨</span></h2>
      {batches.length > 0 && <Input type="search" className="min-w-0 text-base sm:max-w-xs" aria-label="搜尋叫貨紀錄" value={search} onChange={e => setSearch(e.target.value)} placeholder="批號、單據編號或品名" />}
    </div>
    <p className="text-sm text-muted-foreground">登記實收後，選「核對採購入庫」，確認才會增加庫存。廠商直寄只登記寄出，出貨進度請回訂單更新。</p>
    {!editable && <p className="text-sm text-muted-foreground">目前為檢視模式，請由倉管或管理員登記。</p>}
    {shown.map(b => <BatchCard key={b.id} batch={b} vendor={vendor} editable={editable} onSaved={saved} prefill={prefill[b.id]} progress={progress[b.id]} />)}
    {!shown.length && <p className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">{key ? '沒有符合的批次。' : '還沒有叫貨紀錄。'}</p>}
  </div>;
}
