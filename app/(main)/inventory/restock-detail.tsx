'use client';
import Link from 'next/link';
import { History, MessageCircle, Package, Plus, Store } from 'lucide-react';
import { inventoryStateLabels, inventoryStockState, inventoryPackEstimates, type InventoryRow } from '@/lib/inventory/workbench';
import { restockGap, type SupplyInfo } from '@/lib/inventory/restock-card';

const clean = (row: InventoryRow) => row.name.replace(/[◈◇◆]/g, '').replace(/\s+/g,' ').trim();
const format = (n: number | null) => n === null ? '—' : n.toLocaleString('zh-TW');

export function RestockDetail({ row, supply, canEdit }: {
  row: InventoryRow; supply: Record<string, SupplyInfo>; canEdit: boolean;
}) {
  const info = supply[row.id];
  const state = inventoryStockState(row);
  const gap = restockGap(row, info.incoming);
  const channel = info.isLine ? 'LINE 叫貨' : info.url ? '前往採購' : '待確認';
  const estimates = inventoryPackEstimates(row);
  const params = new URLSearchParams({ productId: row.id });
  if (gap && gap > 0) params.set(row.unit === '隻' ? 'pieces' : 'quantityGrams', String(gap));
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
        {info.purchasable && canEdit && <Link className="stock-primary" href={'/inventory/purchase-orders/new?' + params}><Plus size={19}/>建立補貨單</Link>}
        <Link href={'/inventory/transactions?product=' + encodeURIComponent(row.id)}><History size={18}/>異動紀錄</Link>
      </div>
    </article>
  </div>;
}
