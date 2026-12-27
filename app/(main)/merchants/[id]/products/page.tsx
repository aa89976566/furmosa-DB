import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SectionCard } from '@/components/shared/section-card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCurrency, formatDate } from '@/lib/format';
import { commissionBadgeLabel } from '@/lib/merchant-stock-movement';
import { Package, PackagePlus, Pencil, AlertTriangle } from 'lucide-react';
import { MerchantProductDeleteButton } from '@/components/merchants/merchant-product-delete-button';
import { MerchantProductsStockCell } from '@/components/merchants/merchant-products-stock-cell';
import { AutoFillCommissionButton } from '@/components/merchants/auto-fill-commission-button';
import { loadMerchantProductListRows } from '@/lib/merchants/load-merchant-products';
import { MerchantProductsHistorySection } from '@/components/merchants/merchant-products-history-section';
import { getRefillRewardPolicyForStore } from '@/lib/coupons/store-discount';
import { merchantTierSaleQuotes, type MerchantTierSaleQuote } from '@/lib/merchant-tier-sale-quote';
import type { MerchantProductListRow } from '@/lib/merchants/load-merchant-products';

export const dynamic = 'force-dynamic';

function quotesForRow(r: MerchantProductListRow) {
  const rule = !r.programLabel && r.ruleId && r.suggestedPrice != null &&
    r.commissionMode != null && r.commissionValue != null
      ? { suggestedPrice: r.suggestedPrice, commissionMode: r.commissionMode, commissionValue: r.commissionValue }
      : null;
  return merchantTierSaleQuotes(r.priceTiers, r.tierStocks, rule);
}

const formatQuoteAmount = (value: number | null) => value == null
  ? '待核對'
  : new Intl.NumberFormat('zh-TW', { style: 'currency', currency: 'TWD', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value);

function QuoteLines({ quotes, field }: {
  quotes: MerchantTierSaleQuote[];
  field: 'unitPrice' | 'commissionPerUnit' | 'companyRevenuePerUnit';
}) {
  if (quotes.length === 0) return <span>—</span>;
  return <div className="space-y-1">
    {quotes.map(q => <div key={q.tierId || 'legacy'} className="text-xs whitespace-nowrap">
      <span className="font-normal text-muted-foreground">{q.label}　</span>
      <span className="tabular-nums">{formatQuoteAmount(q[field])}</span>
    </div>)}
  </div>;
}

export default async function MerchantProductsPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const data = await loadMerchantProductListRows(params.id);
  if (!data) notFound();

  const { merchantId, rows } = data;
  const rewardPolicy = getRefillRewardPolicyForStore(data.merchantCode, data.merchantName);
  const activeRows = rows.filter((r) => r.quantity > 0);
  const historyRows = rows.filter((r) => r.quantity <= 0);

  return (
    <div className="space-y-6 p-6">
      <SectionCard
        title="商品 × 庫存 × 合作方式"
        description="一般商品走寄賣分潤；換罐商品走獨立換罐結算。兩者不會重複計算。"
        action={
          <div className="flex flex-wrap gap-2">
            <AutoFillCommissionButton merchantId={merchantId} />
            <Button size="sm" variant="outline" asChild>
              <Link href="/jar-exchange/flavours">
                <Package className="mr-1 h-4 w-4" />
                換罐品項／庫存
              </Link>
            </Button>
            <Button size="sm" variant="outline" asChild>
              <Link href={`/merchants/${merchantId}/rule`}>
                <Pencil className="mr-1 h-3 w-3" />
                分潤規則
              </Link>
            </Button>
            <Button size="sm" asChild>
              <Link href={`/merchants/${merchantId}/restock`}>
                <PackagePlus className="mr-1 h-4 w-4" />
                新增進貨
              </Link>
            </Button>
          </div>
        }
      >
        <div className="mb-4 rounded-xl border bg-muted/20 px-4 py-3 text-sm">
          <p className="font-medium">
            此店換罐：集滿 {rewardPolicy.points} 點折 {formatCurrency(rewardPolicy.discountAmount)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            折抵由匠寵補給店家；換罐商品不套用凍乾 30%／其他 20%。
          </p>
        </div>
        {rows.length === 0 ? (
          <div className="space-y-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">這家店還沒有商品與庫存設定</p>
            <Button size="sm" variant="outline" asChild>
              <Link href={`/merchants/${merchantId}/restock`}>
                <PackagePlus className="mr-1 h-4 w-4" />
                建立第一筆進貨
              </Link>
            </Button>
          </div>
        ) : (
          <div className="space-y-6">
            {activeRows.length === 0 ? (
              <div className="rounded-lg border border-dashed bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
                目前沒有庫存中的商品。已無貨品項見下方歷史區。
              </div>
            ) : (
              <>
              <div className="space-y-3 md:hidden">
                {activeRows.map((r) => {
                  const badge = commissionBadgeLabel(r.commissionMode, r.commissionValue);
                  const quotes = quotesForRow(r);
                  return (
                    <article key={r.productInternalId} className="rounded-xl border bg-background p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <Link href={`/products/${r.productInternalId}`} className="font-medium hover:underline">
                            {r.productName}
                          </Link>
                          <p className="mt-1 font-mono text-xs text-muted-foreground">{r.sku}</p>
                        </div>
                        {r.programLabel ? (
                          <Badge variant="secondary">{r.programLabel}</Badge>
                        ) : badge ? (
                          <Badge variant={r.commissionValue === 30 ? 'success' : 'info'}>{badge}</Badge>
                        ) : r.commissionMode === 'amount' && r.commissionValue != null ? (
                          <Badge variant="secondary">固定分潤</Badge>
                        ) : (
                          <Badge variant="outline">寄賣未設定</Badge>
                        )}
                      </div>
                      <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                        <div>
                          <p className="text-xs text-muted-foreground">庫存</p>
                          <MerchantProductsStockCell
                            merchantId={merchantId}
                            productId={r.productInternalId}
                            productName={r.productName}
                            totalQuantity={r.quantity}
                            tierStocks={r.tierStocks}
                            tierQuotes={quotes}
                            commissionPercent={r.commissionMode === 'percent' ? r.commissionValue : null}
                            isRefill={Boolean(r.programLabel)}
                          />
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">合作結算</p>
                          <p className="mt-1 font-medium">
                            {r.programLabel
                              ? `${rewardPolicy.points} 點折 ${formatCurrency(rewardPolicy.discountAmount)}`
                              : badge ?? (r.commissionMode === 'amount' && r.commissionValue != null ? '固定分潤／件' : '尚未設定')}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {r.programLabel ? '匠寵換罐補貼' : '一般寄賣分潤'}
                          </p>
                        </div>
                      </div>
                      {!r.programLabel && (
                        <div className="mt-3 space-y-2 border-t pt-3 text-xs">
                          {quotes.map(q => (
                            <div key={q.tierId || 'legacy'} className="space-y-1">
                              <p className="font-medium">{q.label} · 售價 {formatQuoteAmount(q.unitPrice)}</p>
                              <p className="text-muted-foreground">
                                店家 {formatQuoteAmount(q.commissionPerUnit)} · 匠寵 {formatQuoteAmount(q.companyRevenuePerUnit)}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="mt-4 flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
                        <span>最近進貨 {r.lastRestockAt ? formatDate(r.lastRestockAt) : '-'}</span>
                        {r.programLabel ? (
                          <Button asChild variant="outline" size="sm">
                            <Link href="/jar-exchange/manage?tab=rewards">查看換罐</Link>
                          </Button>
                        ) : (
                          <Button asChild variant="outline" size="sm">
                            <Link href={`/merchants/${merchantId}/rule?productId=${r.productInternalId}`}>
                              {r.ruleId ? '編輯分潤' : '設定分潤'}
                            </Link>
                          </Button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
              <div className="hidden md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>商品</TableHead>
                    <TableHead className="text-right">店家庫存</TableHead>
                    <TableHead className="text-right">各規格售價</TableHead>
                    <TableHead className="text-center">合作方式／分潤</TableHead>
                    <TableHead className="text-right">公司實收</TableHead>
                    <TableHead className="text-right">最近進貨</TableHead>
                    <TableHead className="w-px"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeRows.map((r) => {
                    const badge = commissionBadgeLabel(r.commissionMode, r.commissionValue);
                    const quotes = quotesForRow(r);
                    return (
                      <TableRow key={r.productInternalId}>
                        <TableCell>
                          <Link
                            href={`/products/${r.productInternalId}`}
                            className="flex items-center gap-2 font-medium hover:underline"
                          >
                            <Package className="h-4 w-4 text-muted-foreground" />
                            {r.productName}
                          </Link>
                          <div className="ml-6 font-mono text-xs text-muted-foreground">
                            {r.sku}
                          </div>
                        </TableCell>
                        <TableCell className="text-right align-top">
                          <MerchantProductsStockCell
                            merchantId={merchantId}
                            productId={r.productInternalId}
                            productName={r.productName}
                            totalQuantity={r.quantity}
                            tierStocks={r.tierStocks}
                            tierQuotes={quotes}
                            commissionPercent={
                              r.commissionMode === 'percent' ? r.commissionValue : null
                            }
                            isRefill={Boolean(r.programLabel)}
                          />
                          {r.quantity > 0 && r.quantity <= 3 && (
                            <div className="flex items-center justify-end gap-1 text-[10px] text-warning">
                              <AlertTriangle className="h-3 w-3" />
                              待補
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-medium">
                          {r.programLabel ? '—' : <QuoteLines quotes={quotes} field="unitPrice" />}
                        </TableCell>
                        <TableCell className="text-center">
                          {r.programLabel ? (
                            <div className="space-y-0.5">
                              <Badge variant="secondary">{r.programLabel}</Badge>
                              <div className="text-[10px] text-muted-foreground">
                                {rewardPolicy.points} 點折 {formatCurrency(rewardPolicy.discountAmount)}
                              </div>
                            </div>
                          ) : badge ? (
                            <div className="space-y-0.5">
                              <Badge
                                variant={
                                  r.commissionValue === 30
                                    ? 'success'
                                    : r.commissionValue === 20
                                      ? 'info'
                                      : 'secondary'
                                }
                              >
                                {badge}
                              </Badge>
                              <QuoteLines quotes={quotes} field="commissionPerUnit" />
                            </div>
                          ) : r.commissionMode === 'amount' && r.commissionValue != null ? (
                            <div className="space-y-1">
                              <span className="text-xs text-muted-foreground">舊制固定分潤／件</span>
                              <QuoteLines quotes={quotes} field="commissionPerUnit" />
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">未設定</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-success">
                          {r.programLabel
                            ? '獨立結算'
                            : <QuoteLines quotes={quotes} field="companyRevenuePerUnit" />}
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground">
                          {r.lastRestockAt ? formatDate(r.lastRestockAt) : '-'}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <div className="flex items-center justify-end">
                            {r.programLabel ? (
                              <Button asChild variant="ghost" size="sm">
                                <Link href="/jar-exchange/manage?tab=rewards">換罐</Link>
                              </Button>
                            ) : (
                              <Button asChild variant="ghost" size="sm">
                                <Link href={`/merchants/${merchantId}/rule?productId=${r.productInternalId}`}>
                                  <Pencil className="mr-1 h-3 w-3" />
                                  {r.ruleId ? '編輯' : '設定'}
                                </Link>
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              </div>
              </>
            )}

            <MerchantProductsHistorySection merchantId={merchantId} rows={historyRows} />
          </div>
        )}
      </SectionCard>
    </div>
  );
}
