'use client';

import { useMemo, useState } from 'react';
import { ProductCover } from '@/components/pos/product-cover';
import { MerchantSection, MerchantStat, MerchantStatGrid } from '@/components/merchants/merchant-ui';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import type { InventoryProduct } from '@/lib/pos/load-inventory';
import {
  filterInventoryItems, INVENTORY_GROUPS, inventoryStockStatus,
  type InventoryFilterId,
} from '@/lib/pos/inventory-groups';
import { inventoryPriceLabel } from '@/lib/pos/inventory-price';

export function HqPosPreviewInventory({ items }: { items: InventoryProduct[] }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<InventoryFilterId>('all');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const visible = useMemo(() => filterInventoryItems(items, { query, group, lowStockOnly }), [items, query, group, lowStockOnly]);
  const total = items.reduce((sum, item) => sum + item.quantity, 0);
  return (
    <div className="space-y-4">
      <MerchantStatGrid>
        <MerchantStat label="POS 商品" value={items.length} suffix="項" />
        <MerchantStat label="POS 目前庫存" value={total} suffix="件" />
        <MerchantStat label="有庫存商品" value={items.filter(item => item.quantity > 0).length} suffix="項" />
      </MerchantStatGrid>
      <MerchantSection title="商品與庫存" description="POS 同一商品、售價、庫存與規格；只可搜尋及篩選。">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <Input aria-label="搜尋 POS 商品" placeholder="商品名稱或 SKU" value={query} onChange={(e) => setQuery(e.target.value)} />
          <label className="flex min-h-[44px] shrink-0 items-center gap-2 text-sm">
            <input type="checkbox" checked={lowStockOnly} onChange={e => setLowStockOnly(e.target.checked)} />
            僅缺貨／庫存偏低
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2" aria-label="商品分類">
          {INVENTORY_GROUPS.map(({ id, label }) => (
            <button type="button" key={id} aria-pressed={group === id}
              className={`min-h-[40px] rounded-lg border px-3 text-sm font-medium ${group === id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-foreground'}`}
              onClick={() => setGroup(id)}>{label}</button>
          ))}
        </div>
        <p className="my-3 text-xs text-muted-foreground">顯示 {visible.length} 項商品</p>
        {visible.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">沒有符合條件的商品。</p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {visible.map((item) => {
              const status = inventoryStockStatus(item.quantity);
              return (
                <li key={item.productId} className="rounded-xl border border-border bg-background p-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
                      <ProductCover name={item.name} imageUrl={item.imageUrl} imgClassName="h-full w-full object-contain" markClassName="text-xl text-muted-foreground" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-medium">{item.name}</p>
                      <p className="text-xs text-muted-foreground">{item.sku} · {inventoryPriceLabel(item)}</p>
                      {item.programLabel ? <p className="mt-1 text-xs text-muted-foreground">{item.programLabel}</p> : null}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-xl font-semibold tabular-nums">{item.quantity}</p>
                      <Badge variant={status.tone === 'sold_out' ? 'destructive' : status.tone === 'low' ? 'warning' : 'success'}>{status.label}</Badge>
                    </div>
                  </div>
                  {item.tiers?.length ? (
                    <ul className="mt-3 space-y-1 border-t border-border pt-2 text-sm">
                      {item.tiers.map(tier => (
                        <li key={tier.id} className="flex justify-between gap-2">
                          <span className="min-w-0 break-words">{tier.label}{tier.status === 'archived' ? '（停用）' : ''}</span>
                          <span className="shrink-0 tabular-nums">{tier.quantity} 件</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </MerchantSection>
    </div>
  );
}
