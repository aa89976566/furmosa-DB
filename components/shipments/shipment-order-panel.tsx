'use client';

import { useEffect, useState, type ReactNode } from 'react';
import {
  fetchShipmentPanel,
  type ShipmentPanelData,
} from '@/app/(main)/shipments/actions';
import { fetchProductProgramLabels } from '@/app/(main)/shipments/product-program-actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { JIBA_PAYMENT_REVIEW_LABEL } from '@/lib/campaigns/jiba-two-piece/payment';
import { shipmentPaymentSummary } from '@/lib/orders/shipment-payment-summary';
import { formatPlanContents } from '@/lib/plan-contents';
import { productLabel } from '@/lib/product-label';
import { resolveLogisticsFromShipment } from '@/lib/logistics-display';
import {
  shipmentStatusLabel,
  shipmentDisplayStatus,
  shipmentStatusVariant,
  shipmentDetailTypeLabel,
} from '@/lib/shipment';
import { ClipboardList, Loader2, MapPin, Package, Pencil, Phone, StickyNote, Truck } from 'lucide-react';
import Link from 'next/link';

export function ShipmentOrderPanel({
  shipmentId,
  onTitleChange,
}: {
  shipmentId: string;
  onTitleChange?: (title: string) => void;
}) {
  const [data, setData] = useState<ShipmentPanelData | null>(null);
  const [programLabelsBySku, setProgramLabelsBySku] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setProgramLabelsBySku({});

    fetchShipmentPanel(shipmentId)
      .then(async (panel) => {
        if (cancelled) return;
        if (!panel) {
          setError('找不到這張出貨單');
          setData(null);
          return;
        }
        setData(panel);
        const orderLabel =
          panel.order?.displayOrderNumber ||
          panel.subscription?.subscriptionNo ||
          panel.shipmentNumber;
        const partyLabel =
          (panel.type === 'merchant_restock' ? panel.merchant?.name : null) ||
          panel.recipientName ||
          panel.customer?.name;
        onTitleChange?.(
          partyLabel ? `${orderLabel} · ${partyLabel}` : orderLabel,
        );

        const skus = panel.items.map((item) => item.sku).filter(Boolean);
        if (skus.length > 0) {
          try {
            const labels = await fetchProductProgramLabels(skus);
            if (!cancelled) setProgramLabelsBySku(labels);
          } catch {
            // 計劃標籤是輔助資訊；查詢失敗不可阻塞出貨主流程。
            if (!cancelled) setProgramLabelsBySku({});
          }
        }
      })
      .catch(() => {
        if (!cancelled) setError('載入失敗，請稍後再試');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [shipmentId, onTitleChange]);

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/20 p-12 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        載入出貨內容…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-lg border border-dashed bg-muted/20 p-12 text-center text-sm text-muted-foreground">
        {error ?? '找不到這張出貨單'}
      </div>
    );
  }

  const paymentReviewHold = data.paymentReviewHold;
  const payment = data.order
    ? shipmentPaymentSummary(data.order, data.status, paymentReviewHold)
    : null;
  const displayStatus = shipmentDisplayStatus(data.status, data.order?.status);
  const totalQty = data.items.reduce((sum, item) => sum + item.quantity, 0);
  const logistics = resolveLogisticsFromShipment({
    type: data.type,
    carrier: data.carrier,
    recipientName: data.recipientName,
    recipientPhone: data.recipientPhone,
    recipientAddress: data.recipientAddress,
    merchant: data.merchant,
    order: data.order,
  });
  const planContents = data.subscription?.planContents ?? [];
  const displayItems =
    data.items.length > 0
      ? data.items.map((item) => ({
          key: item.id,
          name: productLabel(item.productName, item.weightGrams),
          sku: item.sku,
          quantity: item.quantity,
          unit: item.unit,
          programLabel: programLabelsBySku[item.sku] ?? null,
        }))
      : planContents.map((item, index) => ({
          key: `plan-${index}`,
          name: item.weight ? `${item.name}（${item.weight}）` : item.name,
          sku: '-',
          quantity: 1,
          unit: '-',
          programLabel: null,
        }));
  const displayQty =
    data.items.length > 0 ? totalQty : planContents.length > 0 ? planContents.length : 0;
  const orderLabel =
    data.order?.displayOrderNumber || data.subscription?.subscriptionNo || data.shipmentNumber;
  const partyLabel =
    (data.type === 'merchant_restock' ? data.merchant?.name : null) ||
    data.recipientName ||
    data.customer?.name ||
    '姓名未設定';

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-card p-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">{orderLabel}</span>
          </div>
          <p className="text-sm font-medium text-foreground">{partyLabel}</p>
          <p className="font-mono text-[11px] text-muted-foreground">
            出貨單 {data.shipmentNumber}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">{shipmentDetailTypeLabel(data.type, data.order?.merchantOrderMode)}</Badge>
            <Badge variant={shipmentStatusVariant[displayStatus] ?? 'secondary'}>
              {shipmentStatusLabel[displayStatus] ?? displayStatus}
            </Badge>
            {paymentReviewHold ? (
              <Badge variant="warning">{JIBA_PAYMENT_REVIEW_LABEL}</Badge>
            ) : null}
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          {data.order?.editable ? (
            <Button variant="outline" size="sm" asChild>
              <Link
                href={`/orders/${data.order.id}/edit?returnTo=${encodeURIComponent(`/shipments?s=${data.id}`)}`}
              >
                <Pencil className="mr-1 h-4 w-4" />
                修改訂單
              </Link>
            </Button>
          ) : null}
          {data.carrier || data.trackingNumber ? (
            <div className="text-right text-xs text-muted-foreground">
              {data.carrier ? <div>{data.carrier}</div> : null}
              {data.trackingNumber ? (
                <div className="font-mono">{data.trackingNumber}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {payment && data.order ? (
        <section aria-label="付款與運費" className={`rounded-lg border p-4 ${payment.tone === 'paid' ? 'border-success/30 bg-success/5' : 'bg-card'}`}>
          <h3 className="text-lg font-semibold">{payment.title}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{payment.note}</p>
          <dl className="mt-3 space-y-3 text-sm">
            <PanelRow label="訂單總額" value={payment.total} />
            <PanelRow label="運費" value={data.fulfillmentFeeLabel ?? payment.shipping} />
          </dl>
          {payment.tone === 'review' && (
            <Button asChild size="sm" variant="outline" className="mt-3 min-h-11">
              <Link href={`/orders/${data.order.id}`}>在 HQ 訂單核對款項</Link>
            </Button>
          )}
        </section>
      ) : null}

      {data.order?.note ? (
        <section className="rounded-lg border border-amber-200 bg-amber-50 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-950">
            <StickyNote className="h-4 w-4" />
            送貨備註
          </h3>
          <p className="mt-3 whitespace-pre-line text-base font-medium leading-relaxed text-amber-950">
            {data.order.note}
          </p>
          <p className="mt-2 text-xs text-amber-800">來源：訂單備註</p>
        </section>
      ) : null}

      {data.internalNotes ? (
        <section className="rounded-lg border border-border/70 bg-muted/30 p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <ClipboardList className="h-4 w-4 text-muted-foreground" />
            內部備註
          </h3>
          <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-foreground">
            {data.internalNotes}
          </p>
        </section>
      ) : null}

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <section className="min-w-0 rounded-lg border bg-card p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Truck className="h-4 w-4 text-info" />
            運輸與收件
          </h3>
          {data.order?.editable ? (
            <p className="mt-2 text-xs text-muted-foreground">
              可修改商品、數量、金額與收件資料；儲存後會同步更新此出貨單。
            </p>
          ) : data.order?.editBlockedReason ? (
            <p className="mt-2 text-xs text-muted-foreground">{data.order.editBlockedReason}</p>
          ) : null}
          <dl className="mt-4 space-y-3 text-sm">
            <PanelRow label="物流" value={logistics.carrierLabel} />
            <PanelRow label="收件人" value={logistics.contactName} />
            {logistics.phone !== '—' ? (
              <PanelRow
                label="電話"
                value={
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                    {logistics.phone}
                  </span>
                }
              />
            ) : null}
            <PanelRow
              label="寄送地"
              value={
                <span className="flex items-start justify-end gap-1">
                  <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                    {logistics.destination}
                  </span>
                </span>
              }
            />
          </dl>
        </section>

        <section className="min-w-0 rounded-lg border bg-card p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <Package className="h-4 w-4 text-info" />
            出貨品項
            <span className="text-xs font-normal text-muted-foreground">
              {displayItems.length} 項 · 共 {displayQty} 件
            </span>
          </h3>
          {data.subscription && data.items.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">
              訂閱方案：{data.subscription.planName ?? '未命名方案'}
              {planContents.length > 0 ? ` · ${formatPlanContents(planContents)}` : ''}
            </p>
          ) : null}
          <ul className="mt-4 space-y-2 md:hidden">
            {displayItems.map((item) => (
              <li
                key={item.key}
                className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 font-medium break-words [overflow-wrap:anywhere]">{item.name}</p>
                  <span className="shrink-0 text-base font-semibold tabular-nums">×{item.quantity}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <span className="font-mono">{item.sku}</span>
                  {item.programLabel ? <Badge variant="outline">{item.programLabel}</Badge> : null}
                </div>
              </li>
            ))}
          </ul>
          <Table className="mt-4 hidden md:table">
            <TableHeader>
              <TableRow>
                <TableHead>商品</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead>計劃</TableHead>
                <TableHead className="text-right">數量</TableHead>
                <TableHead className="text-center">單位</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {displayItems.map((item) => (
                <TableRow key={item.key}>
                  <TableCell className="text-sm font-medium">{item.name}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">
                    {item.sku}
                  </TableCell>
                  <TableCell>
                    {item.programLabel ? <Badge variant="outline">{item.programLabel}</Badge> : '—'}
                  </TableCell>
                  <TableCell className="text-right font-mono font-semibold">
                    {item.quantity}
                  </TableCell>
                  <TableCell className="text-center text-sm text-muted-foreground">
                    {item.unit ?? '-'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      </div>

    </div>
  );
}

function PanelRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-b border-border/60 pb-2 last:border-0 last:pb-0 sm:flex-row sm:items-start sm:gap-4">
      <dt className="shrink-0 text-xs text-muted-foreground sm:w-14">{label}</dt>
      <dd className="min-w-0 flex-1 text-sm font-medium break-words [overflow-wrap:anywhere] sm:text-right">
        {value}
      </dd>
    </div>
  );
}
