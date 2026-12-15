'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Copy, History, MessageCircle, Package, Plus, Store } from 'lucide-react';
import { inventoryStateLabels, inventoryStockState, inventoryPackEstimates, type InventoryRow } from '@/lib/inventory/workbench';
import { linePeers, restockGap, type SupplyInfo } from '@/lib/inventory/restock-card';

const clean = (row: InventoryRow) => row.name.replace(/[◈◇◆]/g, '').replace(/\s+/g,' ').trim();
const format = (n: number | null) => n === null ? '—' : n.toLocaleString('zh-TW');

export function RestockDetail({ row, rows, supply, canEdit }: {
  row: InventoryRow; rows: InventoryRow[]; supply: Record<string, SupplyInfo>; canEdit: boolean;
}) {
  const info = supply[row.id];
  const state = inventoryStockState(row);
  const gap = restockGap(row, info.incoming);
  const [values, setValues] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState('');
  const [fallback, setFallback] = useState(false);
  const peers = linePeers(row, rows, supply);
  const selected = [row, ...peers.filter(p => values[p.id] !== undefined)];
  const amount = (p: InventoryRow) => values[p.id] ?? String(restockGap(p, supply[p.id].incoming) || '');
  const valid = selected.every(p => /^[1-9]\d{0,9}$/.test(amount(p)) && Number(amount(p)) <= 2147483647);
  const message = '您好，想追加以下商品，請協助確認庫存及到貨日，謝謝！\n' +
    selected.map(p => clean(p) + ' × ' + (amount(p) || '＿＿') + ' ' + p.unit).join('\n');
  const channel = info.isLine ? 'LINE 叫貨' : info.url ? '前往採購' : '待確認';
  const estimates = inventoryPackEstimates(row);
  const params = new URLSearchParams({ productId: row.id });
  const first = amount(row);
  if (/^[1-9]\d{0,9}$/.test(first)) params.set(row.unit === '隻' ? 'pieces' : 'quantityGrams', first);
  const line = canEdit && info.isLine && row.vendorId && row.canCount && row.vendorName;
  return <div className="restock-detail">
    <article>
      <div className="stock-intro">
        <div className="stock-photo">{row.imageUrl ? <img src={row.imageUrl} alt={clean(row)} /> : <Package size={40}/>}</div>
        <div className="stock-title">
          <div><h2><Link href={'/products/' + row.id}>{clean(row)}</Link></h2>
          <p>{row.hqSku}{row.sku !== row.hqSku && ' · ' + row.sku}</p></div>
          <span data-stock-badge={state}>{state === 'low' ? '庫存偏低' : inventoryStateLabels[state]}</span>
        </div>
        <dl>{([['帳面庫存',row.quantity],['待到貨',info.incoming],['建議補貨',gap]] as const).map(([label,n]) =>
          <div key={label}><dt>{label}</dt><dd>{format(n)}{n !== null && <small>{row.unit}</small>}</dd></div>)}</dl>
      </div>
      <div className="stock-meta">
        <span><Store size={18}/>供應商 <b>{row.vendorName || '待確認'}</b></span>
        <span><MessageCircle size={18}/>叫貨方式 {info.url ? <a href={info.url} target="_blank" rel="noopener noreferrer">{channel} ↗</a> : <b>{channel}</b>}</span>
      </div>
      <p className="stock-hint">{info.incoming === null ? '待到貨數量需核對，請先查看待收貨清單。' :
        gap === null ? (!row.lastCountedAt ? '尚無盤點紀錄，請先盤點。' : '請先核對庫存與供貨方式。') :
        '依補貨點 ' + format(row.reorderPoint ?? null) + row.unit + ' 扣除帳面庫存及待到貨量估算。'}
        {estimates.length > 0 && ' 約可裝 ' + estimates.slice(0,2).map(p=>p.weight+'g × '+p.packs+'包').join(' 或 ')}
      </p>
      <div className="stock-actions">
        {info.purchasable && canEdit && <Link className="stock-primary" href={'/inventory/purchase-orders/new?' + params}><Plus size={19}/>{selected.length > 1 ? '建立單品補貨單' : '建立補貨單'}</Link>}
        <Link href={'/inventory/transactions?product=' + encodeURIComponent(row.id)}><History size={18}/>異動紀錄</Link>
      </div>
    </article>
    {line && <article>
      <div className="stock-draft-head"><h3><MessageCircle size={20}/>供應商合併叫貨</h3><b>{row.vendorName}</b></div>
      <div className="stock-message">
        <p>您好，想追加以下商品，請協助確認庫存及到貨日，謝謝！</p>
        {selected.map(p => <label key={p.id}>{clean(p)} ×
          <input aria-label={clean(p)+'叫貨數量'} inputMode="numeric" placeholder="數量" value={amount(p)}
            onChange={e => setValues({...values, [p.id]:e.target.value})}/>{p.unit}
          {p.id !== row.id && <button type="button" onClick={()=>{const next={...values}; delete next[p.id]; setValues(next);}}>移除</button>}
        </label>)}
      </div>
      {peers.length > 0 && <details><summary>同廠商其他待補貨商品（{peers.length}）</summary>
        {peers.map(p => <button key={p.id} type="button" disabled={values[p.id] !== undefined}
          onClick={()=>setValues({...values,[p.id]:amount(p)})}>{values[p.id] === undefined ? '＋ 加入' : '已加入'} {clean(p)} · {amount(p)}{p.unit}</button>)}
      </details>}
      <div className="stock-copy"><span role="status">{!valid ? '請填寫正整數數量' : copied === message ? '已複製・尚未送出' : '草稿・尚未送出'}</span>
        <button type="button" disabled={!valid} onClick={async()=>{
          try { await navigator.clipboard.writeText(message); setCopied(message); setFallback(false); }
          catch { setCopied(''); setFallback(true); }
        }}><Copy size={17}/>複製 LINE 叫貨內容</button>
      </div>
      {fallback && valid && <label>無法自動複製，請手動複製<textarea readOnly onFocus={e=>e.target.select()} value={message}/></label>}
    </article>}
  </div>;
}
