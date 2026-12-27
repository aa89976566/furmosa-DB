import React from 'react';
import { limitedDoublePack, limitedPickingTotal, type PickingItem } from '@/lib/shipment-picking-display';

export function ShipmentPickingSheet({ label, shipmentNumber, shipping, shippingFeeLabel, items, note }: {
  label: string;
  shipmentNumber: string;
  shipping?: string | null;
  shippingFeeLabel?: string | null;
  items: PickingItem[];
  note?: string | null;
}) {
  const total = limitedPickingTotal(items);
  return (
    <section aria-label="揀貨單內容" className="min-w-0 space-y-3 break-words">
      <h1 className="text-xl font-semibold">揀貨單 · {label}</h1>
      <p className="text-sm">{shipmentNumber} {shipping}</p>
      {shippingFeeLabel ? (
        <p className="text-sm font-semibold">
          {shippingFeeLabel === '免運' || shippingFeeLabel === '包郵'
            ? '買家運費：免運（NT$0）'
            : `運費：${shippingFeeLabel}`}
        </p>
      ) : null}
      {items.length === 0 ? <p>無出貨品項，請核對原始訂單。</p> : null}
      {items.map((item, i) => {
        const limited = limitedDoublePack(item);
        return (
          <p key={i} className="break-inside-avoid rounded border p-3">
            <strong>□ {item.productName}{item.giftPacking?.confirmedGift ? '（贈品）' : ''}</strong><br />
            SKU：{item.sku || '待核對'}<br />
            {limited ? (
              <><strong>限量雙片裝 · {limited.packs} 包</strong><br />50g／包</>
            ) : item.giftPacking ? (
              <>{item.variantLabel ? <>{item.variantLabel}<br /></> : null}<strong>{item.giftPacking.label}</strong></>
            ) : (<>{item.variantLabel || (item.weightGrams ? item.weightGrams + 'g' : '')} × {item.quantity}</>)}
            {item.contentsLabel ? <><br />{item.contentsLabel}</> : null}
          </p>
        );
      })}
      {total ? <p className="font-semibold">備貨合計：{total.packs} 包</p> : null}
      {note ? <p>{note}</p> : null}
    </section>
  );
}
