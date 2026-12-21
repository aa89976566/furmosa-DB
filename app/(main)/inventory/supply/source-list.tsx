'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { modeLabel, instructions } from '@/lib/inventory/supply';
import { PurchaseTrial } from '@/components/products/purchase-trial';
import { SupplyEditor } from '@/components/products/supply-editor';
import { describePurchaseRule } from '@/lib/inventory/purchase-rule';
import type { PurchaseUnitReference } from '@/lib/inventory/purchase-unit-reference';
import type { VendorSheets } from '@/lib/inventory/vendor-sheets';
import type { SupplySettings } from '@/lib/inventory/supply-settings';

export type SourceRow = SupplySettings & {
  vendorId?: string; sheets?: VendorSheets; reference?: PurchaseUnitReference | null;
  name: string; sku: string; codes: string; specs: string[]; draft: boolean;
  pendingOrders: number | null; vendor: string; consigned: boolean;
  grams: boolean; balance: string | null;
  counts: { reserved: number; incoming: number; gap: number } | null;
};

const filters = { all: '全部', ...modeLabel, line: 'LINE 叫貨', consigned: '供應商寄賣', missing: '缺訂貨資訊' };
type Filter = keyof typeof filters;
function matches(row: SourceRow, filter: Filter) {
  if (filter === 'all') return true;
  if (filter === 'consigned') return row.consigned;
  if (filter === 'line') return row.mode !== 'make' && row.links.byLine;
  if (filter === 'missing') return row.mode !== 'make' && !row.sheets?.order && row.links.missing;
  return row.mode === filter;
}

function SourceCard({ row, editable, onSaved }: { row: SourceRow; editable: boolean; onSaved: (saved: SupplySettings) => void }) {
  const [editing, setEditing] = useState(false);
  const { direct, contact, contactIsLine, byLine, lineReady } = row.links;
  const stock = row.mode === 'stock';
  const needStock = stock || row.mode === 'unknown';
  const query = encodeURIComponent(row.sku);
  return <li className="min-w-0 p-4 text-sm sm:p-5">
    <div className="grid gap-3 [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)_minmax(0,1fr)] lg:gap-6">
      <div className="min-w-0 space-y-1.5">
        {Boolean(row.pendingOrders) && <span className="inline-block rounded-md bg-[#ffcf19] px-2 py-1 text-xs font-bold text-black">{row.pendingOrders} 單待備貨</span>}
        <h3 className="text-base font-bold">{row.name}{row.draft && <span className="ml-2 text-xs text-muted-foreground">草稿</span>}</h3>
        <p className="text-xs text-muted-foreground">{row.codes}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span>{row.vendor || (row.mode === 'make' ? '內部製作' : '供應商待確認')}</span>
          {row.consigned && <span className="rounded border px-1.5 py-0.5 text-xs">供應商寄賣</span>}
        </div>
        {row.specs.length > 1 ? <details>
          <summary className="cursor-pointer py-1 font-medium">查看 {row.specs.length} 個規格</summary>
          {row.specs.map((spec, i) => <p key={i} className="py-1 text-muted-foreground">{spec}</p>)}
        </details> : <p className="text-muted-foreground">{row.specs[0]}</p>}
      </div>
      <div className="space-y-1.5">
        <span className={'inline-block rounded-md px-2 py-1 font-bold ' + (row.mode === 'unknown' ? 'bg-muted' : 'bg-amber-100 text-black')}>{modeLabel[row.mode]}</span>
        <p>{instructions[row.mode]}</p>
        {row.rule && <p className="font-semibold">{describePurchaseRule(row.rule)}</p>}
        {row.mode !== 'make' && byLine && lineReady && <p className="font-semibold">
          LINE 叫貨{contactIsLine ? '' : ' · 在 LINE 搜尋「' + row.vendor + '」'}
        </p>}
        {(needStock || row.balance) && <Link className="block py-1 underline underline-offset-2" href={'/inventory?q=' + query} prefetch={false}>{row.balance ?? '尚無主倉紀錄，查庫存'}</Link>}
        {row.counts ? <p>預估需求 {row.counts.reserved}g · 待收 {row.counts.incoming}g<br />
          <strong>到貨後預估仍缺 {row.counts.gap}g</strong><br />需求可能含未付款項目，請核對後再試算。</p>
          : stock && <p className="text-muted-foreground">請核對實盤、規格與在途量後再補貨。</p>}
        {row.rule && !editing && row.mode !== 'make' && <details>
          <summary className="cursor-pointer py-2 font-semibold underline underline-offset-2">試算叫貨量</summary>
          <PurchaseTrial rule={row.rule} direct={row.mode === 'direct'} />
        </details>}
        {row.hint && <p className="border-l-4 border-[#ffcf19] pl-2 font-semibold">{row.hint}</p>}
      </div>
      <div className="flex flex-wrap content-start items-center gap-2 lg:justify-end">
        {Boolean(row.pendingOrders) && <Button asChild className="min-h-11"><a href={'/inventory/supply?tab=orders&product=' + encodeURIComponent(row.id)}>查看待備貨訂單</a></Button>}
        {row.vendorId && row.mode !== 'make' && !row.draft && <Button asChild variant="outline" className="min-h-11">
          <a href={'/inventory/supply?tab=vendors&vendor=' + encodeURIComponent(row.vendorId)}>合併叫貨</a>
        </Button>}
        {row.mode !== 'make' && row.sheets?.order && <a href={row.sheets.order} target="_blank" rel="noopener noreferrer" className="p-2 font-semibold underline">訂貨表 ↗</a>}
        {row.mode !== 'make' && row.sheets?.dispatch && <a href={row.sheets.dispatch} target="_blank" rel="noopener noreferrer" className="p-2 font-semibold underline">寄貨明細 ↗</a>}
        {direct && <Button asChild variant={byLine || row.pendingOrders ? 'outline' : 'default'} className="min-h-11"><a href={direct} target="_blank" rel="noopener noreferrer">{byLine ? '商品參考頁' : '開啟訂購頁'}<ArrowUpRight size={16} aria-hidden /></a></Button>}
        {contact && contact !== direct && <Button asChild className="min-h-11" variant="outline"><a href={contact} target="_blank" rel="noopener noreferrer">{contactIsLine ? 'LINE 聯絡廠商' : '供應商連結'}<ArrowUpRight size={16} aria-hidden /></a></Button>}
        {matches(row, 'missing') && <span className="rounded-md bg-amber-50 px-2 py-1 text-amber-950">{byLine ? 'LINE 叫貨對象待補' : '訂貨資訊待補'}</span>}
        {row.fixed && <Button asChild variant="outline" className="min-h-11"><Link href="/dashboard?view=operations#production-demand">查看製作需求</Link></Button>}
        {editable && row.grams && !row.draft && (stock || row.mode === 'order') && <Button asChild variant="outline" className="min-h-11"><Link prefetch={false} href={'/inventory/purchase-orders/new?productId=' + row.id}>新增採購單</Link></Button>}
        {editable && !editing && <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditing(true)}>設定貨源</Button>}
      </div>
    </div>
    {editing && <div className="mt-4"><SupplyEditor row={row} reference={row.reference} onClose={saved => { setEditing(false); if (saved) onSaved(saved); }} /></div>}
  </li>;
}

export function SourceList({ rows, editable, single, focus, initialQuery = '' }: { rows: SourceRow[]; editable: boolean; single: boolean; focus?: string; initialQuery?: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<Filter>(focus === 'line' ? 'line' : 'all');
  const [pendingOnly, setPendingOnly] = useState(focus === 'pending');
  const priorityAvailable = rows.every(row => row.pendingOrders !== null);
  const [limit, setLimit] = useState(24);
  const [saved, setSaved] = useState('');
  // A delayed route refresh can render an older server snapshot after the save.
  // Prefer the confirmed version only until the server catches up, including filters.
  const [confirmed, setConfirmed] = useState<Map<string, SupplySettings>>(() => new Map());
  const current = rows.map(row => {
    const patch = confirmed.get(row.id);
    if (!patch || patch.version <= row.version) return row;
    return { ...row, ...patch, counts: patch.mode === row.mode ? row.counts : null };
  });
  const needle = query.trim().toLowerCase();
  const searched = needle ? current.filter(row => [row.name, row.vendor, row.codes, ...row.specs].some(value => value.toLowerCase().includes(needle))) : current;
  const waiting = searched.filter(row => (row.pendingOrders ?? 0) > 0);
  const found = pendingOnly && priorityAvailable ? waiting : searched;
  const visible = found.filter(row => matches(row, filter));
  return <section aria-label="商品貨源" className="rounded-2xl border bg-card">
    {single ? <Link className="block border-b p-4 text-sm font-semibold underline" href="/inventory/supply">← 查全部商品</Link>
      : <div className="space-y-3 border-b p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative min-w-0 flex-1">
            <Search size={18} className="absolute left-3 top-3.5 text-muted-foreground" aria-hidden />
            <Input type="search" aria-label="搜尋商品貨源" className="h-12 pl-10 text-base" placeholder="商品、SKU、規格或供應商"
              value={query} onChange={e => { setQuery(e.target.value); setLimit(24); setSaved(''); }} />
          </label>
          <span aria-live="polite" className="text-sm tabular-nums">{visible.length} 項</span>
        </div>
        {priorityAvailable ? <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm font-bold">
          <input className="size-5 accent-[#245744]" type="checkbox" checked={pendingOnly}
            onChange={event => { setPendingOnly(event.target.checked); setLimit(24); setSaved(''); }} />
          只看待備貨商品（{waiting.length}）
        </label> : <p role="status" className="text-sm">暫時無法核對待備貨數量，目前顯示完整商品目錄。</p>}
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(filters) as Filter[]).map(key => <button key={key} type="button" aria-pressed={key === filter}
            onClick={() => { setFilter(key); setLimit(24); setSaved(''); }}
            className="min-h-10 rounded-lg border px-2.5 text-sm font-semibold hover:bg-muted aria-pressed:bg-foreground aria-pressed:text-background">
            {filters[key]} <span className="text-xs tabular-nums opacity-75">{found.filter(row => matches(row, key)).length}</span>
          </button>)}
        </div>
        <p className="text-sm text-muted-foreground">寄賣是結算方式。請另確認由匠寵出貨，或由廠商直寄。{!editable && '如需補連結或更改供貨方式，請交給倉管或管理員。'}</p>
      </div>}
    {saved && <p role="status" className="break-words border-b p-4 font-medium">已儲存「{saved}」的供貨設定。</p>}
    <ul className="divide-y">
      {visible.slice(0, limit).map(row => <SourceCard key={row.id + row.version} row={row} editable={editable} onSaved={patch => {
        setConfirmed(previous => new Map(previous).set(row.id, patch));
        setSaved(row.name);
      }} />)}
    </ul>
    {!visible.length && <p role="status" className="p-6 text-center">{single ? '查無可設定貨源的商品，請確認是否停用或為特殊商品。' : pendingOnly && priorityAvailable && !needle && !waiting.length ? '目前沒有已付款、已審核且仍待備貨的一般商品。' : '沒有符合的商品，請調整關鍵字或篩選。'}</p>}
    {limit < visible.length && <div className="border-t p-4 text-center"><Button type="button" variant="outline" onClick={() => setLimit(limit + 24)}>再看 {Math.min(24, visible.length - limit)} 項</Button></div>}
  </section>;
}
