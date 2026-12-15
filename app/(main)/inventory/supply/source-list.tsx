'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { modeLabel, modes, instructions, type SupplyMode, type supplyLinks } from '@/lib/inventory/supply';
import { saveSupply } from './actions';

export type SourceRow = {
  id: string; name: string; sku: string; codes: string; version: string; specs: string[]; draft: boolean;
  pendingOrders: number | null; vendor: string; consigned: boolean; mode: SupplyMode; fixed: boolean; hint: string;
  links: ReturnType<typeof supplyLinks>; grams: boolean; balance: string | null;
  counts: { reserved: number; incoming: number; gap: number } | null;
};

type SavedSupply = Pick<SourceRow, 'version' | 'mode' | 'links' | 'hint'>;

function SupplyEditor({ row, onClose }: { row: SourceRow; onClose: (saved?: SavedSupply) => void }) {
  const [mode, setMode] = useState(row.mode);
  const [busy, start] = useTransition();
  const [error, setError] = useState('');
  return <form className="mt-4 grid gap-3 rounded-xl border bg-muted/40 p-4 text-sm sm:grid-cols-3"
    onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      setError('');
      start(async () => {
        try {
          const result = await saveSupply(row.id, row.version, mode, String(data.get('link')), String(data.get('hint')), String(data.get('channel')));
          if (typeof result === 'string') setError(result);
          else onClose(result);
        } catch { setError('無法確認儲存結果，請重新整理後再核對。'); }
      });
    }}>
    <label className="min-w-0 font-semibold">供貨方式
      <select aria-label="供貨方式" className="mt-1 h-11 w-full rounded-lg border bg-card px-2 text-base" value={mode}
        disabled={row.fixed || busy} onChange={event => setMode(event.target.value as SupplyMode)}>
        {modes.map(m => <option key={m} value={m}>{modeLabel[m]}</option>)}
      </select>
    </label>
    <label className="min-w-0 font-semibold">叫貨管道
      <select aria-label="叫貨管道" name="channel" defaultValue={row.links.channel} className="mt-1 h-11 w-full rounded-lg border bg-card px-2 text-base">
        <option value="auto">沿用商品或供應商紀錄</option>
        <option value="line">LINE 叫貨</option>
        <option value="web">網頁訂購</option>
      </select>
    </label>
    <label className="min-w-0 font-semibold">商品訂購網址或 LINE 連結
      <Input name="link" className="mt-1 h-11 text-base font-normal" type="url" maxLength={2048}
        defaultValue={row.links.direct ?? (row.links.line && row.links.contactIsLine ? row.links.contact ?? '' : '')}
        placeholder="https://…　留空保留原連結" />
    </label>
    <p className="text-muted-foreground sm:col-span-3">{row.fixed ? '已有現做規則，供貨方式固定。' : instructions[mode]} LINE 叫貨可保留商品頁作參考。設定套用到全部規格，不變更庫存及結算。</p>
    <label className="min-w-0 font-semibold sm:col-span-3">訂貨提醒
      <Input name="hint" maxLength={120} className="mt-1 h-11 text-base font-normal" defaultValue={row.hint}
        placeholder="例如：選 80 抽單包，先問交期。請勿填入密碼或客戶個資。" />
    </label>
    <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
      <Button type="submit" className="min-h-11" disabled={busy}>{busy ? '儲存中…' : '儲存設定'}</Button>
      <Button type="button" className="min-h-11" disabled={busy} variant="outline" onClick={() => onClose()}>取消</Button>
      <Link href={'/products/' + row.id} className="ml-auto py-2 underline">商品與供應商設定</Link>
    </div>
    {error && <p role="alert" className="text-destructive sm:col-span-3">{error}</p>}
  </form>;
}

const filters = { all: '全部', ...modeLabel, line: 'LINE 叫貨', consigned: '供應商寄賣', missing: '缺訂貨資訊' };
type Filter = keyof typeof filters;
function matches(row: SourceRow, filter: Filter) {
  if (filter === 'all') return true;
  if (filter === 'consigned') return row.consigned;
  if (filter === 'line') return row.mode !== 'make' && row.links.byLine;
  if (filter === 'missing') return row.mode !== 'make' && row.links.missing;
  return row.mode === filter;
}

function SourceCard({ row, editable, onSaved }: { row: SourceRow; editable: boolean; onSaved: (saved: SavedSupply) => void }) {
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
        {row.mode !== 'make' && byLine && lineReady && <p className="font-semibold">
          LINE 叫貨{contactIsLine ? '' : ' · 在 LINE 搜尋「' + row.vendor + '」'}
        </p>}
        {(needStock || row.balance) && <Link className="block py-1 underline underline-offset-2" href={'/inventory?q=' + query} prefetch={false}>{row.balance ?? '尚無主倉紀錄，查庫存'}</Link>}
        {row.counts ? <p>待出貨 {row.counts.reserved}g · 待收 {row.counts.incoming}g<br />
          <strong>到貨後預估仍缺 {row.counts.gap}g</strong></p>
          : stock && <p className="text-muted-foreground">請核對實盤、規格與在途量後再補貨。</p>}
        {row.hint && <p className="border-l-4 border-[#ffcf19] pl-2 font-semibold">{row.hint}</p>}
      </div>
      <div className="flex flex-wrap content-start items-center gap-2 lg:justify-end">
        {Boolean(row.pendingOrders) && <Button asChild className="min-h-11"><Link prefetch={false} href={'/inventory/supply?tab=orders&product=' + encodeURIComponent(row.id)}>查看待備貨訂單</Link></Button>}
        {direct && <Button asChild variant={byLine || row.pendingOrders ? 'outline' : 'default'} className="min-h-11"><a href={direct} target="_blank" rel="noopener noreferrer">{byLine ? '商品參考頁' : '開啟訂購頁'}<ArrowUpRight size={16} aria-hidden /></a></Button>}
        {contact && contact !== direct && <Button asChild className="min-h-11" variant="outline"><a href={contact} target="_blank" rel="noopener noreferrer">{contactIsLine ? 'LINE 聯絡廠商' : '供應商連結'}<ArrowUpRight size={16} aria-hidden /></a></Button>}
        {matches(row, 'missing') && <span className="rounded-md bg-amber-50 px-2 py-1 text-amber-950">{byLine ? 'LINE 叫貨對象待補' : '訂貨資訊待補'}</span>}
        {row.fixed && <Button asChild variant="outline" className="min-h-11"><Link href="/dashboard?view=operations#production-demand">查看製作需求</Link></Button>}
        {editable && row.grams && !row.draft && (stock || row.mode === 'order') && <Button asChild variant="outline" className="min-h-11"><Link prefetch={false} href={'/inventory/purchase-orders/new?productId=' + row.id}>新增採購單</Link></Button>}
        {editable && !editing && <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditing(true)}>設定貨源</Button>}
      </div>
    </div>
    {editing && <SupplyEditor row={row} onClose={saved => { setEditing(false); if (saved) onSaved(saved); }} />}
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
  const [confirmed, setConfirmed] = useState<Map<string, SavedSupply>>(() => new Map());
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
