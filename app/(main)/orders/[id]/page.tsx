import { legacyOrderCompletedByShipments } from '@/lib/order-list';
import { HqOrderHistory } from '@/components/orders/hq-order-history';
import { adjustedSnapshot } from '@/lib/orders/hq-adjustment';
import { repairShopifyShipment } from '../repair-shopify-shipment';
import { snapshotHash, type Snapshot } from '@/lib/shopify/intake-policy';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { PageHeader } from '@/components/shared/page-header';
import {
  HorizontalSectionBand,
  HorizontalSectionPane,
} from '@/components/shared/horizontal-sections';
import { SectionCard } from '@/components/shared/section-card';
import { StatusBadge } from '@/components/shared/status-badge';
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
import { formatCurrency, formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { shippingFeeTypeLabel } from '@/lib/labels';
import { shippingMethodLabel } from '@/lib/shipping-policy';
import { OrderAmountSummary } from '@/components/orders/order-amount-summary';
import { DetailBadgeRow, DetailStrip } from '@/components/shared/detail-fields';
import { LogisticsSummary } from '@/components/shared/logistics-summary';
import { resolveLogisticsForOrderList } from '@/lib/logistics-display';
import { isOrderEditable } from '@/lib/orders/build-edit-initial';
import { replaceJibaLegacyCatnipName } from '@/lib/campaigns/jiba-two-piece/constants';
import { canonicalProductName } from '@/lib/product-label';
import {
  loadJibaChargeSourcesByOrderIds,
  resolveShipmentFulfillmentFee,
} from '@/lib/campaigns/jiba-two-piece/shipment-charge';
import { shipmentStatusLabel, shipmentStatusVariant } from '@/lib/shipment';
import {
  ArrowLeft,
  AlertTriangle,
  MapPin,
  StickyNote,
  Truck,
  CreditCard,
  Package,
  ClipboardList,
  CheckCircle2,
  CopyPlus,
  Pencil,
  FileDown,
} from 'lucide-react';
import {
  OrderPaymentStatusToggles,
  OrderStatusToggles,
} from '@/components/orders/order-status-toggles';
import { updateOrderShippingFeeType } from '../actions';
import { approveOrderForShipment } from '../actions';
import { ShopifyIntakePanel } from '@/components/orders/shopify-intake-panel';
import { HqAdjustmentTrigger } from '@/components/orders/hq-adjustment-trigger';
import { OmsReviewPanel } from '@/components/orders/oms-review-panel';
import { snapshotView, omsShipmentNotice } from '@/lib/shopify/snapshot-view';
import { currentReviewDraft } from '@/lib/orders/review-display';
import { OMS_LABELS } from '@/lib/orders/oms';
import { OrderDeletionForm } from '@/components/orders/order-deletion-form';
import { OrderArchiveForm } from '@/components/orders/order-archive-form';
import { paymentCollectionSummary } from '@/lib/orders/payment-collection-summary';
import { normalizeStoredShopifyRecipient } from '@/lib/shopify/recipient-name';
import {
  businessTierLabel,
  commercialRuleSourceLabel,
  commercialTermValueLabel,
} from '@/lib/orders/merchant-commercial-term';
import { resolveKnownShopifySourceName, resolveShopifyProductSources } from '@/lib/orders/shopify-product-source';
import { merchantOrderDisplayLabel } from '@/lib/orders/merchant-order-mode';
import { CopyDeliveryButton } from '@/components/orders/copy-delivery-button';
import { OrderCancellationPanel } from '@/components/orders/order-cancellation-panel';
import { parseOrderCancellationRecord } from '@/lib/orders/cancellation-reasons';

export const dynamic = 'force-dynamic';

export default async function OrderDetailPage(props: { params: Promise<{ id: string }>; searchParams?: Promise<{ repair?: string; saved?: string }> }) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const repairMessage = searchParams?.repair;
  const order = await prisma.order.findUnique({
    where: { id: params.id },
    include: {
      customer: true,
      omsReviewedBy: { select: { name: true } },
      merchant: true,
      items: { include: { product: true, commercialOverrideBy: { select: { name: true } } } },
      shipments: { orderBy: { createdAt: 'desc' }, include: { items: true } },
    },
  });
  if (!order) notFound();

  const cancellationAudits = order.status === 'cancelled' ? await prisma.statusAuditLog.findMany({
    where: { entityType: 'order_cancellation_note', entityId: order.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, createdAt: true, metadataJson: true },
  }) : [];
  const cancellationRecords = cancellationAudits.flatMap((audit) => {
    const record = parseOrderCancellationRecord(audit.metadataJson);
    return record ? [{ ...record, id: audit.id, createdAt: audit.createdAt }] : [];
  });

  const savedNotice = searchParams?.saved === 'created'
    ? '訂單已建立。'
    : searchParams?.saved === 'updated'
      ? '訂單修改已儲存。'
      : null;

  const adjustmentAudit = order.omsStatus ? await prisma.statusAuditLog.findFirst({ where: { entityType: 'hq_order_adjustment', entityId: order.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }) : null;
  let effectiveSnapshot = order.shopifySnapshot;
  try { if (order.omsStatus && effectiveSnapshot) effectiveSnapshot = adjustedSnapshot(effectiveSnapshot as Snapshot, adjustmentAudit) as typeof effectiveSnapshot; } catch { /* The review panel displays the conflict and prevents approval. */ }
  const sourceView = order.omsStatus ? snapshotView(effectiveSnapshot) : null;
  const sourceCatalog = sourceView?.items.length
    ? await prisma.product.findMany({
        where: { status: 'active' },
        select: {
          id: true,
          sku: true,
          sourceSku: true,
          vendor: { select: { id: true, vendorId: true, name: true } },
          priceTiers: {
            select: {
              status: true,
              sku: true,
              shopifySku: true,
              shopifyVariantId: true,
            },
          },
        },
      })
    : [];
  const productSources = sourceView
    ? resolveShopifyProductSources(sourceView.items, sourceCatalog)
    : [];
  const completedByShipments = legacyOrderCompletedByShipments(order);
  const displayOrderStatus = completedByShipments ? 'completed' : order.status;
  const displayFulfillmentStatus = completedByShipments ? 'delivered' : order.fulfillmentStatus;
  const shipmentNotice = omsShipmentNotice(order.omsStatus, order.shipments.length);
  const reviewAudit = order.omsStatus ? await prisma.statusAuditLog.findFirst({
    where: { entityType: 'oms_review', entityId: order.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { metadataJson: true },
  }) : null;
  const savedReview = order.omsStatus ? currentReviewDraft(effectiveSnapshot, reviewAudit?.metadataJson) : null;

  const editable = isOrderEditable(order);
  const latestShipment = order.shipments[0];
  const recipientName =
    (order.omsStatus
      ? normalizeStoredShopifyRecipient(latestShipment?.recipientName, order.shopifySnapshot)
      : latestShipment?.recipientName?.trim()) ||
    order.customer?.name?.trim() ||
    order.merchant?.contactName?.trim() ||
    '';
  const recipientPhone =
    latestShipment?.recipientPhone?.trim() ||
    order.customer?.phone?.trim() ||
    order.merchant?.phone?.trim() ||
    '';
  const recipientAddress =
    latestShipment?.recipientAddress?.trim() || order.shippingAddress?.trim() || '';
  const recipientNameMissing = !recipientName || recipientName === 'Shopify 客戶';
  const shippingMissingFields = [
    ...(recipientNameMissing ? ['收件人'] : []),
    ...(!recipientPhone ? ['電話'] : []),
    ...(order.shippingMethod === 'home' && !recipientAddress ? ['地址'] : []),
    ...(order.shippingMethod === 'convenience' && !order.cvsBrand?.trim() ? ['超商'] : []),
    ...(order.shippingMethod === 'convenience' && !order.cvsStoreName?.trim()
      ? ['門市名稱']
      : []),
    ...(order.shippingMethod === 'convenience' && !recipientAddress
      ? ['門市所在地']
      : []),
  ];
  const shippingIncomplete = shippingMissingFields.length > 0;
  const logistics = resolveLogisticsForOrderList(order);
  const jibaSources = await loadJibaChargeSourcesByOrderIds([order.id]);
  const fulfillmentFee = resolveShipmentFulfillmentFee({
    orderStatus: order.status,
    shippingFeeType: order.shippingFeeType,
    jiba: jibaSources.get(order.id) ?? null,
  });
  const isMerchantRestock = Boolean(order.merchantId && !order.customerId);
  const requiresItemPrice = !isMerchantRestock;
  const paymentLabel = isMerchantRestock && Number(order.total) === 0 ? '無須付款' : null;
  const collection = paymentCollectionSummary(Number(order.total), order.paymentStatus);
  const merchantModeLabel = merchantOrderDisplayLabel(order.merchantOrderMode);

  const activeShipments = order.shipments.filter(shipment => shipment.status !== 'cancelled');
  const omsTask = order.deletedAt
    ? { label: '已刪除', message: '這張訂單已停止處理，不會進入審核或出貨流程。', tone: 'danger' as const }
    : order.archivedAt
      ? { label: '已封存', message: '這張訂單已移出目前工作清單。', tone: 'muted' as const }
      : order.status === 'cancelled'
        ? { label: '已取消', message: '這張訂單不需要任何出貨動作。', tone: 'danger' as const }
        : order.omsStatus === 'NEW' || order.omsStatus === 'REVIEW'
          ? { label: '需要核對', message: '請確認商品、收件資料與配送方式，完成後才能建立出貨。', tone: 'attention' as const }
          : order.omsStatus === 'READY'
            ? { label: '內容已核對', message: '訂單資料已完成核對，可以建立出貨。', tone: 'ready' as const }
            : order.omsStatus === 'FULFILLMENT_PENDING'
              ? { label: '準備出貨', message: activeShipments.length ? '出貨單已建立，請依下方內容完成揀貨與寄送。' : '請建立出貨單並完成寄送。', tone: 'ready' as const }
              : { label: '已完成', message: '這張訂單的出貨流程已完成。', tone: 'muted' as const };

  if (order.omsStatus) {
    const sourceItems = sourceView?.items ?? [];
    const currency = sourceView?.currency || 'TWD';
    const orderTotal = sourceView?.total || String(order.total);
    const displayAmount = (amount: string | null | undefined) =>
      amount == null || amount === '' ? '待確認' : `${currency === 'TWD' ? 'NT
    const sourceItemCount = sourceItems.length;
    const sourceQuantity = sourceItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
    const customerName = order.customer?.name || sourceView?.recipient || recipientName || '待補資料';
    const customerPhone = sourceView?.phone || order.customer?.phone || recipientPhone || '電話待補';
    const deliveryAddress = sourceView?.address || recipientAddress || '地址待補';
    return <>
      <header className="order-theme border-b border-primary/15 bg-card px-4 sm:px-6">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between">
          <Link href="/orders" className="inline-flex items-center gap-2 text-sm font-semibold hover:text-primary"><ArrowLeft className="h-4 w-4" />訂單列表</Link>
          <p className="text-sm font-semibold">訂單 {order.externalOrderName || order.orderNumber}</p>
          <span className="w-20" aria-hidden="true" />
        </div>
      </header>
      <main className="order-theme mx-auto max-w-[1440px] p-4 sm:p-7 lg:p-10">
        <section className="flex flex-col gap-3 pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold tracking-[0.2em] text-muted-foreground">SHOPIFY 訂單</p>
            {adjustmentAudit ? <p className="mt-2 text-sm font-semibold">以下為 HQ 人工調整內容 · Shopify 原單保留</p> : null}
            <h1 className="mt-3 text-2xl font-semibold tracking-tight">{customerName}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{formatDateTime(order.orderedAt)} · {order.paymentStatus === 'paid' ? '已付款' : '付款待確認'}</p>
          </div>
          <div className="sm:text-right">
            <p className="text-2xl font-semibold tabular-nums">{displayAmount(orderTotal)}</p>
            <p className={cn('mt-1 text-sm font-semibold', omsTask.tone === 'danger' ? 'text-[hsl(var(--coral))]' : 'text-muted-foreground')}>{omsTask.label}</p>
          </div>
        </section>

        <section className={cn('flex flex-col gap-4 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5', omsTask.tone === 'danger' && 'border-[hsl(var(--coral)/.28)] bg-[hsl(var(--coral)/.08)] text-[hsl(var(--coral))]', omsTask.tone === 'attention' && 'border-[hsl(38_70%_70%)] bg-[hsl(38_80%_95%)] text-[hsl(32_70%_28%)]', omsTask.tone === 'ready' && 'border-primary/20 bg-primary/5 text-primary', omsTask.tone === 'muted' && 'bg-muted/30')}>
          <div><p className="text-lg font-semibold">{order.status === 'cancelled' ? '此訂單已取消' : omsTask.label}</p><p className="mt-1 text-sm opacity-80">{order.status === 'cancelled' ? '不需要出貨，保留記錄供查核。' : omsTask.message}</p></div>
          {order.status === 'cancelled' ? <Button asChild variant="outline" className="shrink-0 border-[hsl(var(--coral)/.45)] bg-transparent text-[hsl(var(--coral))] hover:bg-[hsl(var(--coral)/.08)] hover:text-[hsl(var(--coral))]"><a href="#system-history">查看取消紀錄</a></Button> : <div className="shrink-0"><StatusBadge kind="payment" value={order.paymentStatus} /></div>}
        </section>

        <div className="mt-6 grid items-start gap-6 min-[850px]:grid-cols-[minmax(0,1.65fr)_minmax(300px,.95fr)]">
          <div className="space-y-5">
            <section className="overflow-hidden rounded-2xl border bg-card">
              <div className="flex items-center justify-between border-b px-4 py-3">
                <div><h2 className="text-lg font-semibold">商品與備貨</h2><p className="mt-1 text-sm text-muted-foreground">{sourceItemCount} 項商品 · {sourceQuantity} 件</p></div>
                <div className="flex shrink-0 flex-col items-end gap-2"><Badge variant="secondary" className="rounded-full px-2 py-1">{OMS_LABELS[order.omsStatus]}</Badge>{!order.deletedAt && !order.archivedAt && order.status !== 'cancelled' && ['NEW', 'REVIEW', 'READY'].includes(order.omsStatus ?? '') && !order.shipments.some(s => s.status !== 'cancelled') ? <HqAdjustmentTrigger orderId={order.id} add /> : null}</div>
              </div>
              <ul className="divide-y">
              {sourceItems.map((item, index) => {
                const productSource = productSources[index];
                const knownSource = resolveKnownShopifySourceName(item);
                const sourceName = productSource?.vendorName || item.vendor || knownSource?.name;
                return <li key={index} className="px-4 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0"><p className="font-semibold">{item.title}</p><p className="mt-1 text-xs text-muted-foreground">{item.variantTitle || '規格待確認'}</p></div>
                    <div className="flex shrink-0 flex-col items-end gap-2"><span className="text-lg font-semibold tabular-nums">× {item.quantity ?? '—'}</span>{!order.deletedAt && !order.archivedAt && order.status !== 'cancelled' && ['NEW', 'REVIEW', 'READY'].includes(order.omsStatus ?? '') && !order.shipments.some(s => s.status !== 'cancelled') ? <HqAdjustmentTrigger orderId={order.id} index={index} variant={item.title.includes('雞排加蠟')} /> : null}</div>
                  </div>
                  <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
                    <div className="flex gap-1"><dt className="text-muted-foreground">單價</dt><dd>{displayAmount(item.price)}</dd></div>
                    <div className="flex gap-1"><dt className="text-muted-foreground">品項小計（折扣前）</dt><dd className="font-medium">{displayAmount(item.lineTotal)}</dd></div>
                  </dl>
                  <details className="mt-2 text-xs text-muted-foreground"><summary className="w-fit cursor-pointer py-1">商品詳情</summary><p className="py-2">SKU：{item.sku || '待確認'}</p>                  {sourceName ? <div className="mt-3 inline-flex flex-wrap items-center gap-2 rounded-lg bg-primary/[0.08] px-3 py-2 text-sm text-primary"><Package className="h-4 w-4" aria-hidden="true" /><span className="text-xs opacity-70">貨源</span>{productSource ? <Link href={`/vendors/${productSource.vendorId}`} className="font-semibold underline underline-offset-4">{sourceName}</Link> : knownSource ? <a href={knownSource.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-4">{sourceName} ↗</a> : <span className="font-semibold">{sourceName}</span>}</div> : null}</details>
                  {item.giftCard ? <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950"><p className="font-semibold">贈禮小卡</p><p className="mt-1">收禮毛友：{item.giftCard.recipient || '待補'}</p><p className="mt-1 whitespace-pre-wrap break-words">{item.giftCard.message || '小卡內容待補'}</p></div> : null}
                </li>;
              })}
              </ul>
              <dl className="space-y-2 border-t bg-muted/30 px-4 py-4 text-sm tabular-nums">
                <div className="flex justify-between gap-3"><dt className="text-muted-foreground">商品小計</dt><dd>{displayAmount(sourceView?.subtotal)}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-muted-foreground">運費</dt><dd>{displayAmount(sourceView?.shippingFee)}</dd></div>
                <div className="flex justify-between gap-3 border-t pt-2 text-base font-semibold"><dt>訂單總額</dt><dd>{displayAmount(orderTotal)}</dd></div>
              </dl>
              {order.shipments.some(s => s.status !== 'cancelled') ? <p className="border-t px-5 py-3 text-sm text-muted-foreground">已有出貨單，商品調整需先處理既有出貨單。</p> : null}
              {order.status === 'cancelled' ? <p className="border-t bg-muted/30 px-5 py-3 text-sm text-muted-foreground">已取消訂單不會進入揀貨與出貨清單。</p> : null}
            </section>

            {sourceView?.giftCard ? <section className={cn('rounded-xl border p-4', sourceView.giftCard.warnings.length ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-sky-200 bg-sky-50 text-sky-950')}>
              <div className="flex items-start gap-3">
                <StickyNote className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <div>
                  <h2 className="font-semibold">這筆訂單需要處理贈禮小卡</h2>
                  <p className="mt-1 text-sm">包貨前請核對上方商品內容中的收禮毛友與小卡全文。</p>
                  {sourceView.giftCard.warnings.map(warning => <p key={warning} role="alert" className="mt-2 text-sm font-medium">{warning}</p>)}
                </div>
              </div>
            </section> : null}
            {!order.deletedAt && !order.archivedAt && order.status !== 'cancelled' ? <OmsReviewPanel issues={order.omsIssueFlags} externalStore={order.externalStore} orderId={order.id} snapshot={order.shopifySnapshot} status={order.omsStatus} needsReviewRecovery={order.omsStatus === 'FULFILLMENT_PENDING' && (!order.omsReviewedAt || !order.omsReviewedById)} /> : null}
            {order.status !== 'cancelled' ? <section id="oms-shipping" tabIndex={-1} aria-labelledby="oms-shipping-title" className="rounded-xl border bg-card p-5">
              <h2 id="oms-shipping-title" className="font-semibold">出貨作業</h2>
              {repairMessage ? <p role="status" className="mt-2 rounded border p-3 text-sm">{repairMessage}</p> : null}
              {!adjustmentAudit && order.omsStatus === 'FULFILLMENT_PENDING' && !order.deletedAt && !order.archivedAt && order.shipments.filter(s => s.status !== 'cancelled').length === 1 && order.shipments.some(s => s.status === 'pending') ? <form action={repairShopifyShipment} className="mt-3"><input type="hidden" name="orderId" value={order.id} /><input type="hidden" name="sourceHash" value={snapshotHash(order.shopifySnapshot as Snapshot)} /><Button type="submit" variant="outline" size="sm">核對並補齊漏掉的出貨品項</Button><p className="mt-1 text-xs text-muted-foreground">依已綁定的 Shopify 規格補齊尚未出貨的品項。</p></form> : null}
              {order.shipments.filter(shipment => shipment.status !== 'cancelled').map(shipment => <div key={shipment.id} className="mt-3 rounded-lg border p-3"><h3 className="text-sm font-semibold">HQ 實際出貨品項</h3><ul className="mt-2 space-y-3">{shipment.items.map(item => <li key={item.id} className="text-sm"><p className="font-medium">{item.productName} × {item.quantity} {item.unit || '件'}</p><p className="text-xs text-muted-foreground">SKU：{item.sku || '待核對'} · 每單位重量：{item.weightGrams ? `${item.weightGrams}g` : '未登記，請核對來源規格'}</p>{item.notes ? <p className="mt-1 whitespace-pre-line text-sm">揀貨內容：{item.notes}</p> : null}</li>)}</ul></div>)}

              {order.shipments.length > 0 ? (
                <ul className="mt-3 space-y-1.5">
                  {order.shipments.map((shipment) => (
                    <li key={shipment.id} className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-1.5">
                      {order.deletedAt ? (
                        <span className="min-w-0 font-mono text-xs">{shipment.shipmentNumber}</span>
                      ) : (
                        <Link href={`/shipments?s=${encodeURIComponent(shipment.id)}`} className="min-w-0 font-mono text-xs text-info hover:underline">
                          {shipment.shipmentNumber}
                        </Link>
                      )}
                      <Badge variant={shipmentStatusVariant[shipment.status] ?? 'secondary'} className="shrink-0">
                        {shipmentStatusLabel[shipment.status] ?? shipment.status}
                      </Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-muted-foreground">{omsShipmentNotice(order.omsStatus, 0)}</p>
              )}
            </section> : null}
          </div>

          <aside className="space-y-5 min-[850px]:sticky min-[850px]:top-5">
            <details className="rounded-2xl border bg-card p-6">
              <summary className="cursor-pointer text-lg font-semibold">收件與配送</summary><div className="mt-3 flex justify-end"><CopyDeliveryButton value={`${customerName} ${customerPhone}\n${shippingMethodLabel(order)}\n${deliveryAddress}`} /></div>
              <dl className="mt-7 grid grid-cols-[76px_minmax(0,1fr)] gap-x-3 gap-y-5 text-sm">
                <dt className="text-muted-foreground">收件人</dt><dd className="font-semibold">{customerName} · <span className="font-mono">{customerPhone}</span></dd>
                <dt className="text-muted-foreground">配送</dt><dd className="font-semibold">{shippingMethodLabel(order)}</dd>
                <dt className="text-muted-foreground">地址</dt><dd className="break-words font-medium leading-7">{deliveryAddress}</dd>
              </dl>
              <div className="mt-5 border-t pt-4">
                <p className="text-xs text-muted-foreground">運送單</p>
                {order.shipments.length ? <ul className="mt-2 space-y-2">{order.shipments.map(shipment => <li key={shipment.id} className="flex items-center justify-between gap-2"><span className="min-w-0 truncate font-mono text-xs">{shipment.shipmentNumber}</span><Badge variant={shipmentStatusVariant[shipment.status] ?? 'secondary'}>{shipmentStatusLabel[shipment.status] ?? shipment.status}</Badge></li>)}</ul> : <p className="mt-1 text-sm text-muted-foreground">尚未建立</p>}
              </div>
            </details>
          </aside>
        </div>

        <section aria-label="訂單管理" className="mt-5 space-y-3">
          <h2 className="text-lg font-semibold">訂單管理</h2>
          <div className="space-y-3">
            <OrderDeletionForm key={String(order.deletedAt)} orderId={order.id} orderNumber={order.orderNumber} deleted={Boolean(order.deletedAt)} />
            {!order.deletedAt && (Boolean(order.archivedAt) || (order.status === 'pending_review' && ['NEW', 'REVIEW'].includes(order.omsStatus))) ? <OrderArchiveForm orderId={order.id} archived={Boolean(order.archivedAt)} /> : null}
          </div>
        </section>

        <div className="mt-5"><HqOrderHistory orderId={order.id} /></div>
        <details id="system-history" className="group mt-5 rounded-xl border bg-card">
          <summary className="cursor-pointer list-none px-5 py-4 font-semibold sm:px-6">系統與歷程 <span className="ml-2 text-xs font-normal text-muted-foreground">訂單來源、系統狀態與管理工具</span></summary>
          <div className="space-y-4 border-t p-4 sm:p-6">
            <ShopifyIntakePanel snapshot={order.shopifySnapshot} status={order.omsStatus} issues={order.omsIssueFlags} />
            <dl className="grid gap-4 rounded-xl border p-4 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-muted-foreground">系統訂單編號</dt><dd className="mt-1 break-all font-mono text-xs">{order.orderNumber}</dd></div>
              <div><dt className="text-xs text-muted-foreground">下單時間</dt><dd className="mt-1">{formatDateTime(order.orderedAt)}</dd></div>
              {order.omsReviewedAt ? <div><dt className="text-xs text-muted-foreground">審核紀錄</dt><dd className="mt-1">{order.omsReviewedBy?.name || '原審核者帳號已不存在'} · {formatDateTime(order.omsReviewedAt)}</dd></div> : null}
            </dl>
          </div>
        </details>
        {order.status === 'cancelled' ? <div className="mt-5"><OrderCancellationPanel orderId={order.id} records={cancellationRecords} /></div> : null}
      </main>
    </>;
  }

  return (
    <>
      <PageHeader
        tone="orders"
        title={order.merchant?.name || order.customer?.name || '訂單詳情'}
        description={order.merchant ? '店家訂單' : '客戶訂單'}
        actions={
          <div className="flex flex-wrap gap-2">
            {editable.ok && !order.omsStatus ? (
              <Button variant="default" size="sm" asChild>
                <Link href={`/orders/${order.id}/edit`}>
                  <Pencil className="mr-1 h-4 w-4" />
                  修改訂單
                </Link>
              </Button>
            ) : null}
            {order.merchantId &&
            order.merchantOrderMode === 'wholesale' &&
            order.status === 'confirmed' &&
            !order.deletedAt &&
            !order.archivedAt ? (
              <Button variant="outline" size="sm" asChild>
                <Link href={`/orders/${order.id}/quotation?download=1`}>
                  <FileDown className="mr-1 h-4 w-4" />
                  下載報價單 PDF
                </Link>
              </Button>
            ) : null}
            {!order.omsStatus ? (
              <Button variant="outline" size="sm" asChild>
                <Link href={`/orders/new?copyFrom=${encodeURIComponent(order.id)}`}>
                  <CopyPlus className="mr-1 h-4 w-4" />
                  複製訂單
                </Link>
              </Button>
            ) : null}
            <Button variant="outline" size="sm" asChild>
              <Link href="/orders">
                <ArrowLeft className="mr-1 h-4 w-4" />
                返回列表
              </Link>
            </Button>
          </div>
        }
      />

      <div className="flex flex-col gap-6 p-6">
        {savedNotice ? <p role="status" className="rounded-md border px-4 py-3 text-sm">{savedNotice}</p> : null}
        {order.archivedAt && <p className="rounded border bg-muted/40 p-4 text-sm">這是歷史訂單，不會出現在待審核或目前工作清單。</p>}
        {order.deletedAt && <p className="rounded border border-destructive p-4 text-sm">此訂單已從 HQ 刪除，不會出現在一般清單或待審核。原因：{order.deletionReason}</p>}
        {order.status === 'cancelled' ? <OrderCancellationPanel orderId={order.id} records={cancellationRecords} /> : null}

        <SectionCard tone="logistics" icon={Truck} title="1. 店家與配送資料">
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div className="rounded-lg border bg-muted/10 p-4">
              <p className="text-xs font-medium text-muted-foreground">
                {order.merchant ? '店家' : '客戶'}
              </p>
              {order.merchant ? (
                <Link href={`/merchants/${order.merchant.id}`} className="mt-1 inline-block text-base font-semibold underline-offset-4 hover:underline">
                  {order.merchant.name}
                </Link>
              ) : order.customer ? (
                <Link href={`/customers/${order.customer.id}`} className="mt-1 inline-block text-base font-semibold underline-offset-4 hover:underline">
                  {order.customer.name}
                </Link>
              ) : (
                <p className="mt-1 text-base font-semibold">待補資料</p>
              )}
              <dl className="mt-3 space-y-2 text-sm">
                <div><dt className="text-xs text-muted-foreground">聯絡人</dt><dd>{recipientName || '待補'}</dd></div>
                <div><dt className="text-xs text-muted-foreground">電話</dt><dd className="font-mono">{recipientPhone || '待補'}</dd></div>
              </dl>
              <Button className="mt-4" variant="outline" size="sm" asChild>
                <Link href={order.merchant ? `/merchants/${order.merchant.id}` : `/orders/${order.id}/edit`}>
                  修改聯絡資料
                </Link>
              </Button>
            </div>
            <div className="rounded-lg border bg-muted/10 p-4">
              <p className="mb-3 text-xs font-medium text-muted-foreground">配送方式與收件地點</p>
              <LogisticsSummary logistics={logistics} />
              {recipientAddress ? <p className="mt-3 flex items-start gap-1.5 text-sm text-muted-foreground"><MapPin className="mt-0.5 h-4 w-4 shrink-0" /><span className="whitespace-pre-line">{recipientAddress}</span></p> : null}
              {shippingIncomplete ? (
                <div className="mt-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                  <div><p className="font-medium">配送資料尚未完整</p><p className="mt-0.5 text-muted-foreground">缺少{shippingMissingFields.join('、')}</p></div>
                </div>
              ) : null}
            </div>
          </div>
        </SectionCard>

        <section className="space-y-3" aria-labelledby="order-next-step">
          <div>
            <p className="text-xs font-medium text-muted-foreground">2. 訂單處理</p>
            <h2 id="order-next-step" className="mt-1 text-xl font-semibold">下一步</h2>
          </div>
          {order.omsStatus ? (
            <>
              <ShopifyIntakePanel snapshot={order.shopifySnapshot} status={order.omsStatus} issues={order.omsIssueFlags} />
              {!order.deletedAt && <OmsReviewPanel issues={order.omsIssueFlags} externalStore={order.externalStore} orderId={order.id} snapshot={order.shopifySnapshot} status={order.omsStatus} />}
            </>
          ) : (
            <div className="rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge kind="order" value={displayOrderStatus} />
                <StatusBadge kind="payment" value={order.paymentStatus} />
                <StatusBadge kind="fulfillment" value={displayFulfillmentStatus} />
              </div>
              <p className="mt-3 text-sm font-medium">
                {completedByShipments ? '此訂單的出貨單均已驗收或送達'
                  : order.status === 'completed' || order.fulfillmentStatus === 'delivered'
                  ? '此訂單已完成'
                  : !paymentLabel && order.paymentStatus !== 'paid'
                    ? '等待付款'
                    : shippingIncomplete
                      ? `請補齊${shippingMissingFields.join('、')}`
                      : order.status === 'pending_review' || order.status === 'draft'
                        ? '請確認訂單內容'
                        : '請查看出貨進度'}
              </p>
            </div>
          )}
        </section>
        {!order.deletedAt && (Boolean(order.archivedAt) || (order.status === 'pending_review' && (!order.omsStatus || ['NEW', 'REVIEW'].includes(order.omsStatus)))) ? <div className="ml-auto w-full max-w-sm"><OrderArchiveForm orderId={order.id} archived={Boolean(order.archivedAt)} /></div> : null}
        {order.omsStatus && <div className="ml-auto max-w-sm"><OrderDeletionForm key={String(order.deletedAt)} orderId={order.id} orderNumber={order.orderNumber} deleted={Boolean(order.deletedAt)} /></div>}
        <SecondaryInformation>
        <HorizontalSectionBand>
          <HorizontalSectionPane tone="orders" icon={ClipboardList} title="訂單摘要">
            <DetailBadgeRow className="mb-3">
              <StatusBadge kind="orderSource" value={order.source} />
              {order.omsStatus ? <Badge variant="secondary">{OMS_LABELS[order.omsStatus]}</Badge>
                : <StatusBadge kind="order" value={displayOrderStatus} />}
              <StatusBadge kind="payment" value={order.paymentStatus} />
              {shipmentNotice ? <span className="text-xs text-muted-foreground">{shipmentNotice}</span>
                : <StatusBadge kind="fulfillment" value={displayFulfillmentStatus} />}
            </DetailBadgeRow>

            <div className="mb-3 rounded-lg border bg-muted/20 p-3">
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">{order.omsStatus ? 'OMS 審核進度' : '訂單狀態（可調整）'}</p>
              {order.omsStatus ? (
                <p className="text-xs text-muted-foreground">目前：{OMS_LABELS[order.omsStatus]}。請使用上方訂單審核區操作；確認訂單與建立出貨單是兩個不同步驟。</p>
              ) : order.status === 'pending_review' ? (
                <p className="text-xs text-muted-foreground">
                  待審核訂單必須使用下方的專用核准按鈕，不能直接變更狀態。
                </p>
              ) : (
                <OrderStatusToggles
                  orderId={order.id}
                  status={order.status}
                  hasActiveShipment={order.shipments.some((shipment) => shipment.status !== 'cancelled')}
                />
              )}
              {order.status === 'cancelled' ? (
                <p className="mt-2 text-[11px] text-muted-foreground">
                  此訂單目前為「已取消」，不會出現在訂單列表。改為其他狀態即可回到列表。
                </p>
              ) : null}
            </div>

            {order.status === 'pending_review' && !order.omsStatus ? (
              <div className="mb-3 rounded-lg border border-warning/40 bg-warning/10 p-3">
                <p className="text-sm font-medium">
                  {order.paymentStatus === 'paid' ? '待客服審核' : '等待顧客付款'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {shippingIncomplete
                    ? `配送資料不完整：缺少${shippingMissingFields.join('、')}。補齊前不會建立出貨單。`
                    : order.paymentStatus === 'paid'
                    ? '款項已確認；審核通過後才會建立出貨單並進入出貨隊列。'
                    : '此訂單尚未付款。收到 Shopify 付款通知後，才能審核並建立出貨單。'}
                </p>
                {shippingIncomplete ? (
                  <Button className="mt-3" type="button" size="sm" variant="outline" asChild>
                    <Link href={`/orders/${order.id}/edit`}>
                      <MapPin className="mr-1 h-4 w-4" />
                      補齊配送資料
                    </Link>
                  </Button>
                ) : order.paymentStatus === 'paid' ? (
                  <form action={approveOrderForShipment} className="mt-3">
                    <input type="hidden" name="orderId" value={order.id} />
                    <Button type="submit" size="sm">
                      <CheckCircle2 className="mr-1 h-4 w-4" />
                      審核通過並建立出貨單
                    </Button>
                  </form>
                ) : null}
              </div>
            ) : null}

            <DetailStrip
              columns={1}
              items={[
                {
                  label: '訂單編號',
                  value: <span className="font-mono">{order.orderNumber}</span>,
                },
                {
                  label: '客戶',
                  value: order.customer ? (
                    <span className="block min-w-0">
                      <Link
                        href={`/customers/${order.customer.id}`}
                        className="text-info hover:underline"
                      >
                        {order.customer.name}
                      </Link>
                      {order.customer.phone ? (
                        <span className="mt-0.5 block font-mono text-xs font-normal text-muted-foreground">
                          {order.customer.phone}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                },
                {
                  label: '合作店家',
                  value: order.merchant ? (
                    <Link
                      href={`/merchants/${order.merchant.id}`}
                      className="text-info hover:underline"
                    >
                      {order.merchant.name}
                    </Link>
                  ) : (
                    <span className="font-normal text-muted-foreground">—</span>
                  ),
                },
                ...(order.completedAt
                  ? [{ label: '完成時間', value: formatDateTime(order.completedAt) }]
                  : []),
              ]}
            />

            {order.note ? (
              <div className="mt-3 flex gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                <StickyNote className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-pre-line">{replaceJibaLegacyCatnipName(order.note)}</span>
              </div>
            ) : null}
          </HorizontalSectionPane>

          <HorizontalSectionPane tone="logistics" icon={Truck} title="運輸資訊">
            {order.omsStatus ? (
              savedReview ? <div className="space-y-2 text-sm break-words">
                <p className="text-xs text-muted-foreground">目前來源版本已儲存的審核資料（尚未儲存的表單修改不會顯示於此）</p>
                <p>配送：{savedReview.method === 'home' ? '黑貓宅配' : savedReview.method === 'convenience' ? '7-11 取貨' : '待確認'} · 溫層：{({ ambient: '常溫', chilled: '冷藏', frozen: '冷凍' } as Record<string, string>)[savedReview.temperature] || '待確認'}</p>
                <p>收件人：{savedReview.recipient || '待補'} · 電話：{savedReview.phone || '待補'}</p>
                <p>地址：{savedReview.address || '待補'}</p>
                {savedReview.method === 'convenience' && <p>門市：{savedReview.storeId || '店號待補'} · {savedReview.storeName || '名稱待補'}</p>}
                <p className="text-xs text-muted-foreground">是否可出貨仍以系統檢查與人工審核結果為準；資料顯示完整不代表物流已接單。</p>
              </div> : <p className="text-sm text-warning">目前來源版本尚無有效審核資料，請在上方填寫並「儲存並檢查」。</p>
            ) : <>
            <LogisticsSummary logistics={logistics} />
            {shippingIncomplete ? (
              <div className="mt-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                <div>
                  <p className="font-medium">待補配送資料</p>
                  <p className="mt-0.5 text-muted-foreground">
                    缺少{shippingMissingFields.join('、')}，目前不能建立出貨單。
                  </p>
                </div>
              </div>
            ) : null}
            {order.shippingAddress &&
            order.shippingMethod === 'convenience' &&
            !logistics.destination.includes(order.shippingAddress.trim()) ? (
              <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-pre-line">{order.shippingAddress}</span>
              </p>
            ) : null}
            {order.merchant && !order.shippingMethod ? (
              <p className="mt-2 text-xs text-muted-foreground">
                顯示合作店家檔案中的預設運輸資料。
                <Link
                  href={`/merchants/${order.merchant.id}`}
                  className="ml-1 text-info hover:underline"
                >
                  編輯店家運輸
                </Link>
              </p>
            ) : null}

            </>}
            <div className="mt-3 border-t pt-3">
              <p className="mb-2 text-xs font-medium text-muted-foreground">出貨單</p>
              {order.shipments.length === 0 ? (
                <p className="text-xs text-muted-foreground">尚未建立出貨單</p>
              ) : (
                <>
                  <ul className="space-y-1.5">
                    {order.shipments.map((s) => (
                      <li
                        key={s.id}
                        className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-1.5"
                      >
                        <Link
                          href={
                            isMerchantRestock
                              ? `/shipments?type=consignment&s=${encodeURIComponent(s.id)}`
                              : `/shipments?s=${encodeURIComponent(s.id)}`
                          }
                          className="min-w-0 font-mono text-xs text-info hover:underline"
                        >
                          {s.shipmentNumber}
                        </Link>
                        <Badge
                          variant={shipmentStatusVariant[s.status] ?? 'secondary'}
                          className="shrink-0"
                        >
                          {order.status === 'cancelled' ? '訂單已取消' : shipmentStatusLabel[s.status] ?? s.status}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                  {isMerchantRestock ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      此為店家補貨單，請至出貨隊列{' '}
                      <Link
                        href={`/shipments?type=consignment&s=${encodeURIComponent(order.shipments[0]!.id)}`}
                        className="text-info hover:underline"
                      >
                        「店家補貨」分類
                      </Link>{' '}
                      查看（不在「直客訂單」）。
                    </p>
                  ) : null}
                </>
              )}
            </div>
          </HorizontalSectionPane>

          <HorizontalSectionPane
            tone="finance"
            icon={CreditCard}
            title="付款與運費"
            description={order.omsStatus ? '付款與金額由 Shopify 同步' : '可隨時調整'}
          >
            {order.omsStatus ? (
              <div className="space-y-3">
                <StatusBadge kind="payment" value={order.paymentStatus} />
                <p className="text-sm">Shopify 原始總額：{sourceView?.currency} {sourceView?.total || '待重新同步'}</p>
                <p className="text-xs text-muted-foreground">請在 Shopify 處理付款或金額變更後重新同步；HQ 不套用手動訂單運費試算。</p>
              </div>
            ) : isMerchantRestock && order.merchantOrderMode === 'jar_exchange' ? (
              <p className="text-sm">換罐補貨不計費，本單無須付款。</p>
            ) : (
            <div className="space-y-3">
              <div>
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">付款狀態</p>
                <OrderPaymentStatusToggles
                  orderId={order.id}
                  paymentStatus={order.paymentStatus}
                />
              </div>

              <div>
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">運費類型</p>
                <div className="flex flex-wrap gap-1.5">
                  {(['free', 'prepaid', 'unpaid', 'cod'] as const).map((s) => (
                    <form key={s} action={updateOrderShippingFeeType}>
                      <input type="hidden" name="orderId" value={order.id} />
                      <input type="hidden" name="shippingFeeType" value={s} />
                      <button
                        type="submit"
                        disabled={order.shippingFeeType === s}
                        className={toggleButtonClass(order.shippingFeeType === s, false)}
                      >
                        {shippingFeeTypeLabel[s]}
                      </button>
                    </form>
                  ))}
                </div>
                {fulfillmentFee.isJiba ? (
                  <p className="mt-2 text-sm font-medium">
                    開箱運費：{fulfillmentFee.fulfillmentFeeLabel}
                  </p>
                ) : null}
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {fulfillmentFee.isJiba
                    ? '開箱單依申報／核帳狀態顯示，不把未付或待核帳寫成包郵。'
                    : `${shippingMethodLabel(order)}。合計為買家應付；包郵時公司運費成本另列、不計入合計。`}
                </p>
              </div>
            </div>
            )}
          </HorizontalSectionPane>
        </HorizontalSectionBand>
        </SecondaryInformation>

        <SectionCard
          tone="orders"
          icon={Package}
          title="3. 商品內容"
          description={order.omsStatus && !order.items.length
            ? `Shopify 原始品項 ${sourceView?.items.length ?? 0} 項；尚未建立 HQ 出貨品項`
            : `${order.items.length} 項 · 共 ${order.items.reduce((s, i) => s + i.quantity, 0)} 件`}
        >
          {(() => {
            const incomplete = order.items
              .filter((it) => !it.isGift)
              .map((it) => ({
                item: it,
                missing: [
                  ...(!it.sku?.trim() ? ['SKU'] : []),
                  ...(requiresItemPrice && Number(it.unitPrice) <= 0 ? ['單價'] : []),
                  ...(!it.weightGrams || Number(it.weightGrams) <= 0 ? ['重量'] : []),
                ],
              }))
              .filter(({ missing }) => missing.length > 0);
            return incomplete.length > 0 ? (
              <div className="mb-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-xs">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                <div>
                  <p className="font-medium">
                    有 <span className="font-semibold">{incomplete.length}</span> 個品項資料未完整
                  </p>
                  <ul className="mt-1 space-y-0.5 text-muted-foreground">
                    {incomplete.map(({ item, missing }) => (
                      <li key={item.id}>
                        {canonicalProductName(replaceJibaLegacyCatnipName(item.productName))}：缺少
                        {missing.join('、')}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-muted-foreground">請在出貨前補齊商品資料。</p>
                </div>
              </div>
            ) : null;
          })()}

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>商品</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead className="text-right">重量</TableHead>
                <TableHead className="text-center">單位</TableHead>
                <TableHead className="text-right">數量</TableHead>
                <TableHead className="text-right">單價</TableHead>
                <TableHead className="text-right">小計</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.omsStatus && !order.items.length && sourceView?.items.map((item, index) => (
                <TableRow key={`source-${index}`}>
                  <TableCell>{item.title}</TableCell><TableCell>{item.sku || '待對應 SKU'}</TableCell>
                  <TableCell>待確認</TableCell><TableCell>—</TableCell><TableCell>{item.quantity ?? '待確認'}</TableCell>
                  <TableCell>{sourceView.currency} {item.price || '待確認'}</TableCell>
                  <TableCell>{sourceView.currency} {item.lineTotal ?? '待確認'}</TableCell>
                </TableRow>
              ))}
              {order.items.map((it) => {
                const skuMissing = !it.sku?.trim();
                const priceMissing = !it.isGift && requiresItemPrice && Number(it.unitPrice) <= 0;
                const weightMissing = !it.isGift && (!it.weightGrams || Number(it.weightGrams) <= 0);
                return (
                  <TableRow key={it.id}>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/products/${it.productId}`}
                          className="font-medium hover:underline"
                        >
                          {order.merchantOrderMode === 'jar_exchange'
                            ? `換罐計畫｜${canonicalProductName(replaceJibaLegacyCatnipName(it.productName))}`
                            : canonicalProductName(replaceJibaLegacyCatnipName(it.productName))}
                        </Link>
                        {it.isGift ? (
                          <Badge variant="secondary" className="text-[10px] font-normal">
                            贈品
                          </Badge>
                        ) : null}
                      </div>
                      {order.merchant && !it.isGift ? (
                        order.merchantOrderMode === 'jar_exchange' ? (
                          <div className="mt-2 space-y-1">
                            <Badge variant="secondary" className="text-[10px] font-medium">
                              換罐計畫
                            </Badge>
                            <p className="text-xs text-muted-foreground">
                              換罐計畫 · 無須佣金
                            </p>
                            <p className="text-xs text-muted-foreground">
                              庫存扣除品項 · 非一般銷售
                            </p>
                          </div>
                        ) : (
                          <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                          <p>
                            {businessTierLabel(it.businessTierSnapshot)}
                            {' · '}
                            {commercialRuleSourceLabel(
                              it.commercialRuleSource as Parameters<typeof commercialRuleSourceLabel>[0],
                            )}
                          </p>
                          {it.appliedCommercialMode ? (
                            <p>
                              套用條件：
                              <span className="font-medium text-foreground">
                                {commercialTermValueLabel(
                                  it.appliedCommercialMode as Parameters<typeof commercialTermValueLabel>[0],
                                  it.appliedCommercialValue,
                                )}
                              </span>
                              {it.commercialRuleSource === 'order_override' ? (
                                <>
                                  {' '}（原預設{' '}
                                  {commercialTermValueLabel(
                                    it.defaultCommercialMode as Parameters<typeof commercialTermValueLabel>[0],
                                    it.defaultCommercialValue,
                                  )}）
                                </>
                              ) : null}
                            </p>
                          ) : null}
                          {it.commercialOverrideReason ? (
                            <p>
                              調整原因：{it.commercialOverrideReason}
                              {it.commercialOverrideBy?.name ? ` · ${it.commercialOverrideBy.name}` : ''}
                              {it.commercialOverrideAt ? ` · ${formatDateTime(it.commercialOverrideAt)}` : ''}
                            </p>
                          ) : null}
                          </div>
                        )
                      ) : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {skuMissing ? (
                        <span className="inline-flex items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-warning">
                          <AlertTriangle className="h-3 w-3" />
                          {it.sku || '未填'}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{it.sku}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono text-sm">
                      {weightMissing ? (
                        <span className="inline-flex items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-xs text-warning">
                          <AlertTriangle className="h-3 w-3" />
                          未填
                        </span>
                      ) : it.weightGrams ? (
                        `${it.weightGrams}g`
                      ) : (
                        '-'
                      )}
                    </TableCell>
                    <TableCell className="text-center text-sm text-muted-foreground">
                      {it.unit ?? '-'}
                    </TableCell>
                    <TableCell className="text-right font-mono">{it.quantity}</TableCell>
                    <TableCell className="text-right">
                      {it.isGift ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : priceMissing ? (
                        <span className="inline-flex items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-xs text-warning">
                          <AlertTriangle className="h-3 w-3" />
                          未填
                        </span>
                      ) : isMerchantRestock && Number(it.unitPrice) <= 0 ? (
                        <span className="text-xs text-muted-foreground">無須計價</span>
                      ) : (
                        formatCurrency(Number(it.unitPrice))
                      )}
                    </TableCell>
                    <TableCell className="text-right font-medium">
                      {it.isGift ? (
                        <span className="text-xs text-warning">
                          成本 {formatCurrency(Number(it.unitCost ?? 0) * it.quantity)}
                        </span>
                      ) : priceMissing ? (
                        <span className="text-muted-foreground">-</span>
                      ) : (
                        formatCurrency(Number(it.subtotal))
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          <div className="mt-6 ml-auto w-full max-w-xs">
            {order.omsStatus ? (
              <div className="space-y-2 text-sm">
                <p className="font-semibold">Shopify 原始總額：{sourceView?.currency} {sourceView?.total || '待重新同步'}</p>
                <p className="text-xs text-muted-foreground">以來源訂單金額為準，不重新計算運費或稅費。</p>
              </div>
            ) : isMerchantRestock && order.merchantOrderMode === 'jar_exchange' ? (
              <div className="space-y-2 text-sm">
                <p className="font-semibold">換罐補貨不計費</p>
                <p>本單應付 {formatCurrency(Number(order.total))}</p>
              </div>
            ) : (
            <OrderAmountSummary
              order={{
                subtotal: Number(order.subtotal),
                discount: Number(order.discount),
                shippingFee: Number(order.shippingFee),
                shippingFeeType: order.shippingFeeType,
                shippingMethod: order.shippingMethod,
                cvsBrand: order.cvsBrand,
                companyShippingCost: Number(order.companyShippingCost),
                giftCost: Number(order.giftCost ?? 0),
                total: Number(order.total),
              }}
            />
            )}
          </div>
        </SectionCard>

        <SectionCard tone="finance" icon={CreditCard} title="4. 訂單資訊與處理紀錄">
          <div className="grid gap-5 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <div className="rounded-lg border bg-muted/10 p-4">
              <p className="text-xs font-medium text-muted-foreground">合計</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatCurrency(Number(order.total))}</p>
              <dl className="mt-4 grid grid-cols-2 gap-3 border-t pt-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">實際已收</dt>
                  <dd className="mt-1 font-semibold tabular-nums">
                    {collection.receivedAmount == null ? '尚未登記' : formatCurrency(collection.receivedAmount)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">未收尾款</dt>
                  <dd className="mt-1 font-semibold tabular-nums">
                    {collection.outstandingAmount == null ? '尚未登記' : formatCurrency(collection.outstandingAmount)}
                  </dd>
                </div>
              </dl>
              {collection.note ? <p className="mt-2 text-xs text-warning">{collection.note}</p> : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {paymentLabel ? <Badge variant="secondary">{paymentLabel}</Badge> : <StatusBadge kind="payment" value={order.paymentStatus} />}
                {order.omsStatus ? <Badge variant="secondary">{OMS_LABELS[order.omsStatus]}</Badge>
                  : <StatusBadge kind="order" value={displayOrderStatus} />}
                {merchantModeLabel
                  ? <Badge variant="secondary">{merchantModeLabel}</Badge>
                  : <StatusBadge kind="orderSource" value={order.source} />}
                <StatusBadge kind="fulfillment" value={displayFulfillmentStatus} />
              </div>
              <dl className="mt-4 space-y-2 border-t pt-3 text-sm">
                <div className="flex justify-between gap-4"><dt className="text-muted-foreground">訂單編號</dt><dd className="font-mono">{order.orderNumber}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-muted-foreground">下單時間</dt><dd>{formatDateTime(order.orderedAt)}</dd></div>
              </dl>
              <p className="mt-3 text-xs text-muted-foreground">匠寵訂單固定以新台幣顯示。</p>
            </div>
          <ol className="relative ml-3 mt-4 space-y-4 border-l pl-6">
            <TimelineItem
              time={order.orderedAt}
              title="訂單建立"
              description={merchantModeLabel ? `合作方式：${merchantModeLabel}` : `來源：${order.source}`}
            />
            {order.omsStatus && order.omsReviewedAt ? (
              <TimelineItem time={order.omsReviewedAt} title="OMS 人工確認"
                description={`審核者：${order.omsReviewedBy?.name || '原審核者帳號已不存在'}；確認不代表已出貨`} />
            ) : null}
            {!order.omsStatus && order.status !== 'draft' ? (
              <TimelineItem
                time={order.orderedAt}
                title="訂單確認"
                description={`付款狀態：${order.paymentStatus}`}
              />
            ) : null}
            {['shipped', 'delivered', 'completed'].includes(order.status) ? (
              <TimelineItem
                time={order.shippedAt ?? order.orderedAt}
                title="已出貨"
                description="運送中"
              />
            ) : null}
            {order.completedAt ? (
              <TimelineItem time={order.completedAt} title="訂單完成" description="交易完成" />
            ) : null}
          </ol>
          </div>
        </SectionCard>
      </div>
    </>
  );
}

function SecondaryInformation({ children }: { children: ReactNode }) {
  return <details className="order-last rounded-xl border bg-muted/10 p-4">
    <summary className="cursor-pointer font-medium">更多管理工具</summary>
    <p className="mt-2 text-xs text-muted-foreground">修改舊流程狀態、運費或核對完整物流資料時再展開。</p>
    <div className="mt-4">{children}</div>
  </details>;
}

function toggleButtonClass(selected: boolean, fullWidth = false, destructive = false) {
  return cn(
    'rounded-md border px-2.5 py-1 text-xs whitespace-nowrap transition disabled:cursor-not-allowed',
    fullWidth && 'w-full text-left',
    selected
      ? destructive
        ? 'border-destructive/40 bg-destructive/10 font-medium text-destructive'
        : 'border-primary/40 bg-primary/10 font-medium text-primary'
      : destructive
        ? 'border-destructive/30 bg-background text-destructive hover:bg-destructive/10'
        : 'border-border bg-background hover:bg-muted',
  );
}

function TimelineItem({
  time,
  title,
  description,
}: {
  time: Date;
  title: string;
  description?: string;
}) {
  return (
    <li className="relative">
      <span className="absolute -left-[31px] top-1 flex h-3 w-3 rounded-full bg-primary ring-4 ring-background" />
      <p className="text-sm font-medium">{title}</p>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      <p className="text-xs text-muted-foreground">{formatDateTime(time)}</p>
    </li>
  );
}
 : currency} ${amount}`;
    const sourceItemCount = sourceItems.length;
    const sourceQuantity = sourceItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
    const customerName = order.customer?.name || sourceView?.recipient || recipientName || '待補資料';
    const customerPhone = sourceView?.phone || order.customer?.phone || recipientPhone || '電話待補';
    const deliveryAddress = sourceView?.address || recipientAddress || '地址待補';
    return <>
      <header className="order-theme border-b border-primary/15 bg-card px-4 sm:px-6">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between">
          <Link href="/orders" className="inline-flex items-center gap-2 text-sm font-semibold hover:text-primary"><ArrowLeft className="h-4 w-4" />訂單列表</Link>
          <p className="text-sm font-semibold">訂單 {order.externalOrderName || order.orderNumber}</p>
          <span className="w-20" aria-hidden="true" />
        </div>
      </header>
      <main className="order-theme mx-auto max-w-[1440px] p-4 sm:p-7 lg:p-10">
        <section className="flex flex-col gap-3 pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold tracking-[0.2em] text-muted-foreground">SHOPIFY 訂單</p>
            {adjustmentAudit ? <p className="mt-2 text-sm font-semibold">以下為 HQ 人工調整內容 · Shopify 原單保留</p> : null}
            <h1 className="mt-3 text-2xl font-semibold tracking-tight">{customerName}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{formatDateTime(order.orderedAt)} · {order.paymentStatus === 'paid' ? '已付款' : '付款待確認'}</p>
          </div>
          <div className="sm:text-right">
            <p className="text-2xl font-semibold tabular-nums">{formatCurrency(Number(sourceView?.total ?? order.total))}</p>
            <p className={cn('mt-1 text-sm font-semibold', omsTask.tone === 'danger' ? 'text-[hsl(var(--coral))]' : 'text-muted-foreground')}>{omsTask.label}</p>
          </div>
        </section>

        <section className={cn('flex flex-col gap-4 rounded-xl border px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5', omsTask.tone === 'danger' && 'border-[hsl(var(--coral)/.28)] bg-[hsl(var(--coral)/.08)] text-[hsl(var(--coral))]', omsTask.tone === 'attention' && 'border-[hsl(38_70%_70%)] bg-[hsl(38_80%_95%)] text-[hsl(32_70%_28%)]', omsTask.tone === 'ready' && 'border-primary/20 bg-primary/5 text-primary', omsTask.tone === 'muted' && 'bg-muted/30')}>
          <div><p className="text-lg font-semibold">{order.status === 'cancelled' ? '此訂單已取消' : omsTask.label}</p><p className="mt-1 text-sm opacity-80">{order.status === 'cancelled' ? '不需要出貨，保留記錄供查核。' : omsTask.message}</p></div>
          {order.status === 'cancelled' ? <Button asChild variant="outline" className="shrink-0 border-[hsl(var(--coral)/.45)] bg-transparent text-[hsl(var(--coral))] hover:bg-[hsl(var(--coral)/.08)] hover:text-[hsl(var(--coral))]"><a href="#system-history">查看取消紀錄</a></Button> : <div className="shrink-0"><StatusBadge kind="payment" value={order.paymentStatus} /></div>}
        </section>

        <div className="mt-6 grid items-start gap-6 min-[850px]:grid-cols-[minmax(0,1.65fr)_minmax(300px,.95fr)]">
          <div className="space-y-5">
            <section className="overflow-hidden rounded-2xl border bg-card">
              <div className="flex items-center justify-between border-b px-4 py-3">
                <div><h2 className="text-lg font-semibold">商品與備貨</h2><p className="mt-1 text-sm text-muted-foreground">{sourceItemCount} 項商品 · {sourceQuantity} 件</p></div>
                <div className="flex shrink-0 flex-col items-end gap-2"><Badge variant="secondary" className="rounded-full px-2 py-1">{OMS_LABELS[order.omsStatus]}</Badge>{!order.deletedAt && !order.archivedAt && order.status !== 'cancelled' && ['NEW', 'REVIEW', 'READY'].includes(order.omsStatus ?? '') && !order.shipments.some(s => s.status !== 'cancelled') ? <HqAdjustmentTrigger orderId={order.id} add /> : null}</div>
              </div>
              <ul className="divide-y">
              {sourceItems.map((item, index) => {
                const productSource = productSources[index];
                const knownSource = resolveKnownShopifySourceName(item);
                const sourceName = productSource?.vendorName || item.vendor || knownSource?.name;
                return <li key={index} className="px-4 py-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0"><p className="font-semibold">{item.title}</p><p className="mt-1 text-xs text-muted-foreground">{item.variantTitle || '規格待確認'}</p></div>
                    <div className="flex shrink-0 flex-col items-end gap-2"><span className="text-lg font-semibold tabular-nums">× {item.quantity ?? '—'}</span>{!order.deletedAt && !order.archivedAt && order.status !== 'cancelled' && ['NEW', 'REVIEW', 'READY'].includes(order.omsStatus ?? '') && !order.shipments.some(s => s.status !== 'cancelled') ? <HqAdjustmentTrigger orderId={order.id} index={index} variant={item.title.includes('雞排加蠟')} /> : null}</div>
                  </div>
                  <details className="mt-2 text-xs text-muted-foreground"><summary className="w-fit cursor-pointer py-1">商品詳情</summary><p className="py-2">SKU：{item.sku || '待確認'}</p>                  {sourceName ? <div className="mt-3 inline-flex flex-wrap items-center gap-2 rounded-lg bg-primary/[0.08] px-3 py-2 text-sm text-primary"><Package className="h-4 w-4" aria-hidden="true" /><span className="text-xs opacity-70">貨源</span>{productSource ? <Link href={`/vendors/${productSource.vendorId}`} className="font-semibold underline underline-offset-4">{sourceName}</Link> : knownSource ? <a href={knownSource.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-4">{sourceName} ↗</a> : <span className="font-semibold">{sourceName}</span>}</div> : null}</details>
                  {item.giftCard ? <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950"><p className="font-semibold">贈禮小卡</p><p className="mt-1">收禮毛友：{item.giftCard.recipient || '待補'}</p><p className="mt-1 whitespace-pre-wrap break-words">{item.giftCard.message || '小卡內容待補'}</p></div> : null}
                </li>;
              })}
              </ul>
              {order.shipments.some(s => s.status !== 'cancelled') ? <p className="border-t px-5 py-3 text-sm text-muted-foreground">已有出貨單，商品調整需先處理既有出貨單。</p> : null}
              {order.status === 'cancelled' ? <p className="border-t bg-muted/30 px-5 py-3 text-sm text-muted-foreground">已取消訂單不會進入揀貨與出貨清單。</p> : null}
            </section>

            {sourceView?.giftCard ? <section className={cn('rounded-xl border p-4', sourceView.giftCard.warnings.length ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-sky-200 bg-sky-50 text-sky-950')}>
              <div className="flex items-start gap-3">
                <StickyNote className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <div>
                  <h2 className="font-semibold">這筆訂單需要處理贈禮小卡</h2>
                  <p className="mt-1 text-sm">包貨前請核對上方商品內容中的收禮毛友與小卡全文。</p>
                  {sourceView.giftCard.warnings.map(warning => <p key={warning} role="alert" className="mt-2 text-sm font-medium">{warning}</p>)}
                </div>
              </div>
            </section> : null}
            {!order.deletedAt && !order.archivedAt && order.status !== 'cancelled' ? <OmsReviewPanel issues={order.omsIssueFlags} externalStore={order.externalStore} orderId={order.id} snapshot={order.shopifySnapshot} status={order.omsStatus} needsReviewRecovery={order.omsStatus === 'FULFILLMENT_PENDING' && (!order.omsReviewedAt || !order.omsReviewedById)} /> : null}
            {order.status !== 'cancelled' ? <section id="oms-shipping" tabIndex={-1} aria-labelledby="oms-shipping-title" className="rounded-xl border bg-card p-5">
              <h2 id="oms-shipping-title" className="font-semibold">出貨作業</h2>
              {repairMessage ? <p role="status" className="mt-2 rounded border p-3 text-sm">{repairMessage}</p> : null}
              {!adjustmentAudit && order.omsStatus === 'FULFILLMENT_PENDING' && !order.deletedAt && !order.archivedAt && order.shipments.filter(s => s.status !== 'cancelled').length === 1 && order.shipments.some(s => s.status === 'pending') ? <form action={repairShopifyShipment} className="mt-3"><input type="hidden" name="orderId" value={order.id} /><input type="hidden" name="sourceHash" value={snapshotHash(order.shopifySnapshot as Snapshot)} /><Button type="submit" variant="outline" size="sm">核對並補齊漏掉的出貨品項</Button><p className="mt-1 text-xs text-muted-foreground">依已綁定的 Shopify 規格補齊尚未出貨的品項。</p></form> : null}
              {order.shipments.filter(shipment => shipment.status !== 'cancelled').map(shipment => <div key={shipment.id} className="mt-3 rounded-lg border p-3"><h3 className="text-sm font-semibold">HQ 實際出貨品項</h3><ul className="mt-2 space-y-3">{shipment.items.map(item => <li key={item.id} className="text-sm"><p className="font-medium">{item.productName} × {item.quantity} {item.unit || '件'}</p><p className="text-xs text-muted-foreground">SKU：{item.sku || '待核對'} · 每單位重量：{item.weightGrams ? `${item.weightGrams}g` : '未登記，請核對來源規格'}</p>{item.notes ? <p className="mt-1 whitespace-pre-line text-sm">揀貨內容：{item.notes}</p> : null}</li>)}</ul></div>)}

              {order.shipments.length > 0 ? (
                <ul className="mt-3 space-y-1.5">
                  {order.shipments.map((shipment) => (
                    <li key={shipment.id} className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-1.5">
                      {order.deletedAt ? (
                        <span className="min-w-0 font-mono text-xs">{shipment.shipmentNumber}</span>
                      ) : (
                        <Link href={`/shipments?s=${encodeURIComponent(shipment.id)}`} className="min-w-0 font-mono text-xs text-info hover:underline">
                          {shipment.shipmentNumber}
                        </Link>
                      )}
                      <Badge variant={shipmentStatusVariant[shipment.status] ?? 'secondary'} className="shrink-0">
                        {shipmentStatusLabel[shipment.status] ?? shipment.status}
                      </Badge>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-sm text-muted-foreground">{omsShipmentNotice(order.omsStatus, 0)}</p>
              )}
            </section> : null}
          </div>

          <aside className="space-y-5 min-[850px]:sticky min-[850px]:top-5">
            <details className="rounded-2xl border bg-card p-6">
              <summary className="cursor-pointer text-lg font-semibold">收件與配送</summary><div className="mt-3 flex justify-end"><CopyDeliveryButton value={`${customerName} ${customerPhone}\n${shippingMethodLabel(order)}\n${deliveryAddress}`} /></div>
              <dl className="mt-7 grid grid-cols-[76px_minmax(0,1fr)] gap-x-3 gap-y-5 text-sm">
                <dt className="text-muted-foreground">收件人</dt><dd className="font-semibold">{customerName} · <span className="font-mono">{customerPhone}</span></dd>
                <dt className="text-muted-foreground">配送</dt><dd className="font-semibold">{shippingMethodLabel(order)}</dd>
                <dt className="text-muted-foreground">地址</dt><dd className="break-words font-medium leading-7">{deliveryAddress}</dd>
              </dl>
              <div className="mt-5 border-t pt-4">
                <p className="text-xs text-muted-foreground">運送單</p>
                {order.shipments.length ? <ul className="mt-2 space-y-2">{order.shipments.map(shipment => <li key={shipment.id} className="flex items-center justify-between gap-2"><span className="min-w-0 truncate font-mono text-xs">{shipment.shipmentNumber}</span><Badge variant={shipmentStatusVariant[shipment.status] ?? 'secondary'}>{shipmentStatusLabel[shipment.status] ?? shipment.status}</Badge></li>)}</ul> : <p className="mt-1 text-sm text-muted-foreground">尚未建立</p>}
              </div>
            </details>
          </aside>
        </div>

        <section aria-label="訂單管理" className="mt-5 space-y-3">
          <h2 className="text-lg font-semibold">訂單管理</h2>
          <div className="space-y-3">
            <OrderDeletionForm key={String(order.deletedAt)} orderId={order.id} orderNumber={order.orderNumber} deleted={Boolean(order.deletedAt)} />
            {!order.deletedAt && (Boolean(order.archivedAt) || (order.status === 'pending_review' && ['NEW', 'REVIEW'].includes(order.omsStatus))) ? <OrderArchiveForm orderId={order.id} archived={Boolean(order.archivedAt)} /> : null}
          </div>
        </section>

        <div className="mt-5"><HqOrderHistory orderId={order.id} /></div>
        <details id="system-history" className="group mt-5 rounded-xl border bg-card">
          <summary className="cursor-pointer list-none px-5 py-4 font-semibold sm:px-6">系統與歷程 <span className="ml-2 text-xs font-normal text-muted-foreground">訂單來源、系統狀態與管理工具</span></summary>
          <div className="space-y-4 border-t p-4 sm:p-6">
            <ShopifyIntakePanel snapshot={order.shopifySnapshot} status={order.omsStatus} issues={order.omsIssueFlags} />
            <dl className="grid gap-4 rounded-xl border p-4 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-muted-foreground">系統訂單編號</dt><dd className="mt-1 break-all font-mono text-xs">{order.orderNumber}</dd></div>
              <div><dt className="text-xs text-muted-foreground">下單時間</dt><dd className="mt-1">{formatDateTime(order.orderedAt)}</dd></div>
              {order.omsReviewedAt ? <div><dt className="text-xs text-muted-foreground">審核紀錄</dt><dd className="mt-1">{order.omsReviewedBy?.name || '原審核者帳號已不存在'} · {formatDateTime(order.omsReviewedAt)}</dd></div> : null}
            </dl>
          </div>
        </details>
        {order.status === 'cancelled' ? <div className="mt-5"><OrderCancellationPanel orderId={order.id} records={cancellationRecords} /></div> : null}
      </main>
    </>;
  }

  return (
    <>
      <PageHeader
        tone="orders"
        title={order.merchant?.name || order.customer?.name || '訂單詳情'}
        description={order.merchant ? '店家訂單' : '客戶訂單'}
        actions={
          <div className="flex flex-wrap gap-2">
            {editable.ok && !order.omsStatus ? (
              <Button variant="default" size="sm" asChild>
                <Link href={`/orders/${order.id}/edit`}>
                  <Pencil className="mr-1 h-4 w-4" />
                  修改訂單
                </Link>
              </Button>
            ) : null}
            {order.merchantId &&
            order.merchantOrderMode === 'wholesale' &&
            order.status === 'confirmed' &&
            !order.deletedAt &&
            !order.archivedAt ? (
              <Button variant="outline" size="sm" asChild>
                <Link href={`/orders/${order.id}/quotation?download=1`}>
                  <FileDown className="mr-1 h-4 w-4" />
                  下載報價單 PDF
                </Link>
              </Button>
            ) : null}
            {!order.omsStatus ? (
              <Button variant="outline" size="sm" asChild>
                <Link href={`/orders/new?copyFrom=${encodeURIComponent(order.id)}`}>
                  <CopyPlus className="mr-1 h-4 w-4" />
                  複製訂單
                </Link>
              </Button>
            ) : null}
            <Button variant="outline" size="sm" asChild>
              <Link href="/orders">
                <ArrowLeft className="mr-1 h-4 w-4" />
                返回列表
              </Link>
            </Button>
          </div>
        }
      />

      <div className="flex flex-col gap-6 p-6">
        {savedNotice ? <p role="status" className="rounded-md border px-4 py-3 text-sm">{savedNotice}</p> : null}
        {order.archivedAt && <p className="rounded border bg-muted/40 p-4 text-sm">這是歷史訂單，不會出現在待審核或目前工作清單。</p>}
        {order.deletedAt && <p className="rounded border border-destructive p-4 text-sm">此訂單已從 HQ 刪除，不會出現在一般清單或待審核。原因：{order.deletionReason}</p>}
        {order.status === 'cancelled' ? <OrderCancellationPanel orderId={order.id} records={cancellationRecords} /> : null}

        <SectionCard tone="logistics" icon={Truck} title="1. 店家與配送資料">
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div className="rounded-lg border bg-muted/10 p-4">
              <p className="text-xs font-medium text-muted-foreground">
                {order.merchant ? '店家' : '客戶'}
              </p>
              {order.merchant ? (
                <Link href={`/merchants/${order.merchant.id}`} className="mt-1 inline-block text-base font-semibold underline-offset-4 hover:underline">
                  {order.merchant.name}
                </Link>
              ) : order.customer ? (
                <Link href={`/customers/${order.customer.id}`} className="mt-1 inline-block text-base font-semibold underline-offset-4 hover:underline">
                  {order.customer.name}
                </Link>
              ) : (
                <p className="mt-1 text-base font-semibold">待補資料</p>
              )}
              <dl className="mt-3 space-y-2 text-sm">
                <div><dt className="text-xs text-muted-foreground">聯絡人</dt><dd>{recipientName || '待補'}</dd></div>
                <div><dt className="text-xs text-muted-foreground">電話</dt><dd className="font-mono">{recipientPhone || '待補'}</dd></div>
              </dl>
              <Button className="mt-4" variant="outline" size="sm" asChild>
                <Link href={order.merchant ? `/merchants/${order.merchant.id}` : `/orders/${order.id}/edit`}>
                  修改聯絡資料
                </Link>
              </Button>
            </div>
            <div className="rounded-lg border bg-muted/10 p-4">
              <p className="mb-3 text-xs font-medium text-muted-foreground">配送方式與收件地點</p>
              <LogisticsSummary logistics={logistics} />
              {recipientAddress ? <p className="mt-3 flex items-start gap-1.5 text-sm text-muted-foreground"><MapPin className="mt-0.5 h-4 w-4 shrink-0" /><span className="whitespace-pre-line">{recipientAddress}</span></p> : null}
              {shippingIncomplete ? (
                <div className="mt-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                  <div><p className="font-medium">配送資料尚未完整</p><p className="mt-0.5 text-muted-foreground">缺少{shippingMissingFields.join('、')}</p></div>
                </div>
              ) : null}
            </div>
          </div>
        </SectionCard>

        <section className="space-y-3" aria-labelledby="order-next-step">
          <div>
            <p className="text-xs font-medium text-muted-foreground">2. 訂單處理</p>
            <h2 id="order-next-step" className="mt-1 text-xl font-semibold">下一步</h2>
          </div>
          {order.omsStatus ? (
            <>
              <ShopifyIntakePanel snapshot={order.shopifySnapshot} status={order.omsStatus} issues={order.omsIssueFlags} />
              {!order.deletedAt && <OmsReviewPanel issues={order.omsIssueFlags} externalStore={order.externalStore} orderId={order.id} snapshot={order.shopifySnapshot} status={order.omsStatus} />}
            </>
          ) : (
            <div className="rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge kind="order" value={displayOrderStatus} />
                <StatusBadge kind="payment" value={order.paymentStatus} />
                <StatusBadge kind="fulfillment" value={displayFulfillmentStatus} />
              </div>
              <p className="mt-3 text-sm font-medium">
                {completedByShipments ? '此訂單的出貨單均已驗收或送達'
                  : order.status === 'completed' || order.fulfillmentStatus === 'delivered'
                  ? '此訂單已完成'
                  : !paymentLabel && order.paymentStatus !== 'paid'
                    ? '等待付款'
                    : shippingIncomplete
                      ? `請補齊${shippingMissingFields.join('、')}`
                      : order.status === 'pending_review' || order.status === 'draft'
                        ? '請確認訂單內容'
                        : '請查看出貨進度'}
              </p>
            </div>
          )}
        </section>
        {!order.deletedAt && (Boolean(order.archivedAt) || (order.status === 'pending_review' && (!order.omsStatus || ['NEW', 'REVIEW'].includes(order.omsStatus)))) ? <div className="ml-auto w-full max-w-sm"><OrderArchiveForm orderId={order.id} archived={Boolean(order.archivedAt)} /></div> : null}
        {order.omsStatus && <div className="ml-auto max-w-sm"><OrderDeletionForm key={String(order.deletedAt)} orderId={order.id} orderNumber={order.orderNumber} deleted={Boolean(order.deletedAt)} /></div>}
        <SecondaryInformation>
        <HorizontalSectionBand>
          <HorizontalSectionPane tone="orders" icon={ClipboardList} title="訂單摘要">
            <DetailBadgeRow className="mb-3">
              <StatusBadge kind="orderSource" value={order.source} />
              {order.omsStatus ? <Badge variant="secondary">{OMS_LABELS[order.omsStatus]}</Badge>
                : <StatusBadge kind="order" value={displayOrderStatus} />}
              <StatusBadge kind="payment" value={order.paymentStatus} />
              {shipmentNotice ? <span className="text-xs text-muted-foreground">{shipmentNotice}</span>
                : <StatusBadge kind="fulfillment" value={displayFulfillmentStatus} />}
            </DetailBadgeRow>

            <div className="mb-3 rounded-lg border bg-muted/20 p-3">
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">{order.omsStatus ? 'OMS 審核進度' : '訂單狀態（可調整）'}</p>
              {order.omsStatus ? (
                <p className="text-xs text-muted-foreground">目前：{OMS_LABELS[order.omsStatus]}。請使用上方訂單審核區操作；確認訂單與建立出貨單是兩個不同步驟。</p>
              ) : order.status === 'pending_review' ? (
                <p className="text-xs text-muted-foreground">
                  待審核訂單必須使用下方的專用核准按鈕，不能直接變更狀態。
                </p>
              ) : (
                <OrderStatusToggles
                  orderId={order.id}
                  status={order.status}
                  hasActiveShipment={order.shipments.some((shipment) => shipment.status !== 'cancelled')}
                />
              )}
              {order.status === 'cancelled' ? (
                <p className="mt-2 text-[11px] text-muted-foreground">
                  此訂單目前為「已取消」，不會出現在訂單列表。改為其他狀態即可回到列表。
                </p>
              ) : null}
            </div>

            {order.status === 'pending_review' && !order.omsStatus ? (
              <div className="mb-3 rounded-lg border border-warning/40 bg-warning/10 p-3">
                <p className="text-sm font-medium">
                  {order.paymentStatus === 'paid' ? '待客服審核' : '等待顧客付款'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {shippingIncomplete
                    ? `配送資料不完整：缺少${shippingMissingFields.join('、')}。補齊前不會建立出貨單。`
                    : order.paymentStatus === 'paid'
                    ? '款項已確認；審核通過後才會建立出貨單並進入出貨隊列。'
                    : '此訂單尚未付款。收到 Shopify 付款通知後，才能審核並建立出貨單。'}
                </p>
                {shippingIncomplete ? (
                  <Button className="mt-3" type="button" size="sm" variant="outline" asChild>
                    <Link href={`/orders/${order.id}/edit`}>
                      <MapPin className="mr-1 h-4 w-4" />
                      補齊配送資料
                    </Link>
                  </Button>
                ) : order.paymentStatus === 'paid' ? (
                  <form action={approveOrderForShipment} className="mt-3">
                    <input type="hidden" name="orderId" value={order.id} />
                    <Button type="submit" size="sm">
                      <CheckCircle2 className="mr-1 h-4 w-4" />
                      審核通過並建立出貨單
                    </Button>
                  </form>
                ) : null}
              </div>
            ) : null}

            <DetailStrip
              columns={1}
              items={[
                {
                  label: '訂單編號',
                  value: <span className="font-mono">{order.orderNumber}</span>,
                },
                {
                  label: '客戶',
                  value: order.customer ? (
                    <span className="block min-w-0">
                      <Link
                        href={`/customers/${order.customer.id}`}
                        className="text-info hover:underline"
                      >
                        {order.customer.name}
                      </Link>
                      {order.customer.phone ? (
                        <span className="mt-0.5 block font-mono text-xs font-normal text-muted-foreground">
                          {order.customer.phone}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  ),
                },
                {
                  label: '合作店家',
                  value: order.merchant ? (
                    <Link
                      href={`/merchants/${order.merchant.id}`}
                      className="text-info hover:underline"
                    >
                      {order.merchant.name}
                    </Link>
                  ) : (
                    <span className="font-normal text-muted-foreground">—</span>
                  ),
                },
                ...(order.completedAt
                  ? [{ label: '完成時間', value: formatDateTime(order.completedAt) }]
                  : []),
              ]}
            />

            {order.note ? (
              <div className="mt-3 flex gap-2 rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                <StickyNote className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-pre-line">{replaceJibaLegacyCatnipName(order.note)}</span>
              </div>
            ) : null}
          </HorizontalSectionPane>

          <HorizontalSectionPane tone="logistics" icon={Truck} title="運輸資訊">
            {order.omsStatus ? (
              savedReview ? <div className="space-y-2 text-sm break-words">
                <p className="text-xs text-muted-foreground">目前來源版本已儲存的審核資料（尚未儲存的表單修改不會顯示於此）</p>
                <p>配送：{savedReview.method === 'home' ? '黑貓宅配' : savedReview.method === 'convenience' ? '7-11 取貨' : '待確認'} · 溫層：{({ ambient: '常溫', chilled: '冷藏', frozen: '冷凍' } as Record<string, string>)[savedReview.temperature] || '待確認'}</p>
                <p>收件人：{savedReview.recipient || '待補'} · 電話：{savedReview.phone || '待補'}</p>
                <p>地址：{savedReview.address || '待補'}</p>
                {savedReview.method === 'convenience' && <p>門市：{savedReview.storeId || '店號待補'} · {savedReview.storeName || '名稱待補'}</p>}
                <p className="text-xs text-muted-foreground">是否可出貨仍以系統檢查與人工審核結果為準；資料顯示完整不代表物流已接單。</p>
              </div> : <p className="text-sm text-warning">目前來源版本尚無有效審核資料，請在上方填寫並「儲存並檢查」。</p>
            ) : <>
            <LogisticsSummary logistics={logistics} />
            {shippingIncomplete ? (
              <div className="mt-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                <div>
                  <p className="font-medium">待補配送資料</p>
                  <p className="mt-0.5 text-muted-foreground">
                    缺少{shippingMissingFields.join('、')}，目前不能建立出貨單。
                  </p>
                </div>
              </div>
            ) : null}
            {order.shippingAddress &&
            order.shippingMethod === 'convenience' &&
            !logistics.destination.includes(order.shippingAddress.trim()) ? (
              <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-pre-line">{order.shippingAddress}</span>
              </p>
            ) : null}
            {order.merchant && !order.shippingMethod ? (
              <p className="mt-2 text-xs text-muted-foreground">
                顯示合作店家檔案中的預設運輸資料。
                <Link
                  href={`/merchants/${order.merchant.id}`}
                  className="ml-1 text-info hover:underline"
                >
                  編輯店家運輸
                </Link>
              </p>
            ) : null}

            </>}
            <div className="mt-3 border-t pt-3">
              <p className="mb-2 text-xs font-medium text-muted-foreground">出貨單</p>
              {order.shipments.length === 0 ? (
                <p className="text-xs text-muted-foreground">尚未建立出貨單</p>
              ) : (
                <>
                  <ul className="space-y-1.5">
                    {order.shipments.map((s) => (
                      <li
                        key={s.id}
                        className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-1.5"
                      >
                        <Link
                          href={
                            isMerchantRestock
                              ? `/shipments?type=consignment&s=${encodeURIComponent(s.id)}`
                              : `/shipments?s=${encodeURIComponent(s.id)}`
                          }
                          className="min-w-0 font-mono text-xs text-info hover:underline"
                        >
                          {s.shipmentNumber}
                        </Link>
                        <Badge
                          variant={shipmentStatusVariant[s.status] ?? 'secondary'}
                          className="shrink-0"
                        >
                          {order.status === 'cancelled' ? '訂單已取消' : shipmentStatusLabel[s.status] ?? s.status}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                  {isMerchantRestock ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      此為店家補貨單，請至出貨隊列{' '}
                      <Link
                        href={`/shipments?type=consignment&s=${encodeURIComponent(order.shipments[0]!.id)}`}
                        className="text-info hover:underline"
                      >
                        「店家補貨」分類
                      </Link>{' '}
                      查看（不在「直客訂單」）。
                    </p>
                  ) : null}
                </>
              )}
            </div>
          </HorizontalSectionPane>

          <HorizontalSectionPane
            tone="finance"
            icon={CreditCard}
            title="付款與運費"
            description={order.omsStatus ? '付款與金額由 Shopify 同步' : '可隨時調整'}
          >
            {order.omsStatus ? (
              <div className="space-y-3">
                <StatusBadge kind="payment" value={order.paymentStatus} />
                <p className="text-sm">Shopify 原始總額：{sourceView?.currency} {sourceView?.total || '待重新同步'}</p>
                <p className="text-xs text-muted-foreground">請在 Shopify 處理付款或金額變更後重新同步；HQ 不套用手動訂單運費試算。</p>
              </div>
            ) : isMerchantRestock && order.merchantOrderMode === 'jar_exchange' ? (
              <p className="text-sm">換罐補貨不計費，本單無須付款。</p>
            ) : (
            <div className="space-y-3">
              <div>
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">付款狀態</p>
                <OrderPaymentStatusToggles
                  orderId={order.id}
                  paymentStatus={order.paymentStatus}
                />
              </div>

              <div>
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">運費類型</p>
                <div className="flex flex-wrap gap-1.5">
                  {(['free', 'prepaid', 'unpaid', 'cod'] as const).map((s) => (
                    <form key={s} action={updateOrderShippingFeeType}>
                      <input type="hidden" name="orderId" value={order.id} />
                      <input type="hidden" name="shippingFeeType" value={s} />
                      <button
                        type="submit"
                        disabled={order.shippingFeeType === s}
                        className={toggleButtonClass(order.shippingFeeType === s, false)}
                      >
                        {shippingFeeTypeLabel[s]}
                      </button>
                    </form>
                  ))}
                </div>
                {fulfillmentFee.isJiba ? (
                  <p className="mt-2 text-sm font-medium">
                    開箱運費：{fulfillmentFee.fulfillmentFeeLabel}
                  </p>
                ) : null}
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {fulfillmentFee.isJiba
                    ? '開箱單依申報／核帳狀態顯示，不把未付或待核帳寫成包郵。'
                    : `${shippingMethodLabel(order)}。合計為買家應付；包郵時公司運費成本另列、不計入合計。`}
                </p>
              </div>
            </div>
            )}
          </HorizontalSectionPane>
        </HorizontalSectionBand>
        </SecondaryInformation>

        <SectionCard
          tone="orders"
          icon={Package}
          title="3. 商品內容"
          description={order.omsStatus && !order.items.length
            ? `Shopify 原始品項 ${sourceView?.items.length ?? 0} 項；尚未建立 HQ 出貨品項`
            : `${order.items.length} 項 · 共 ${order.items.reduce((s, i) => s + i.quantity, 0)} 件`}
        >
          {(() => {
            const incomplete = order.items
              .filter((it) => !it.isGift)
              .map((it) => ({
                item: it,
                missing: [
                  ...(!it.sku?.trim() ? ['SKU'] : []),
                  ...(requiresItemPrice && Number(it.unitPrice) <= 0 ? ['單價'] : []),
                  ...(!it.weightGrams || Number(it.weightGrams) <= 0 ? ['重量'] : []),
                ],
              }))
              .filter(({ missing }) => missing.length > 0);
            return incomplete.length > 0 ? (
              <div className="mb-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-xs">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                <div>
                  <p className="font-medium">
                    有 <span className="font-semibold">{incomplete.length}</span> 個品項資料未完整
                  </p>
                  <ul className="mt-1 space-y-0.5 text-muted-foreground">
                    {incomplete.map(({ item, missing }) => (
                      <li key={item.id}>
                        {canonicalProductName(replaceJibaLegacyCatnipName(item.productName))}：缺少
                        {missing.join('、')}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-muted-foreground">請在出貨前補齊商品資料。</p>
                </div>
              </div>
            ) : null;
          })()}

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>商品</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead className="text-right">重量</TableHead>
                <TableHead className="text-center">單位</TableHead>
                <TableHead className="text-right">數量</TableHead>
                <TableHead className="text-right">單價</TableHead>
                <TableHead className="text-right">小計</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.omsStatus && !order.items.length && sourceView?.items.map((item, index) => (
                <TableRow key={`source-${index}`}>
                  <TableCell>{item.title}</TableCell><TableCell>{item.sku || '待對應 SKU'}</TableCell>
                  <TableCell>待確認</TableCell><TableCell>—</TableCell><TableCell>{item.quantity ?? '待確認'}</TableCell>
                  <TableCell>{sourceView.currency} {item.price || '待確認'}</TableCell>
                  <TableCell>{sourceView.currency} {item.lineTotal ?? '待確認'}</TableCell>
                </TableRow>
              ))}
              {order.items.map((it) => {
                const skuMissing = !it.sku?.trim();
                const priceMissing = !it.isGift && requiresItemPrice && Number(it.unitPrice) <= 0;
                const weightMissing = !it.isGift && (!it.weightGrams || Number(it.weightGrams) <= 0);
                return (
                  <TableRow key={it.id}>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/products/${it.productId}`}
                          className="font-medium hover:underline"
                        >
                          {order.merchantOrderMode === 'jar_exchange'
                            ? `換罐計畫｜${canonicalProductName(replaceJibaLegacyCatnipName(it.productName))}`
                            : canonicalProductName(replaceJibaLegacyCatnipName(it.productName))}
                        </Link>
                        {it.isGift ? (
                          <Badge variant="secondary" className="text-[10px] font-normal">
                            贈品
                          </Badge>
                        ) : null}
                      </div>
                      {order.merchant && !it.isGift ? (
                        order.merchantOrderMode === 'jar_exchange' ? (
                          <div className="mt-2 space-y-1">
                            <Badge variant="secondary" className="text-[10px] font-medium">
                              換罐計畫
                            </Badge>
                            <p className="text-xs text-muted-foreground">
                              換罐計畫 · 無須佣金
                            </p>
                            <p className="text-xs text-muted-foreground">
                              庫存扣除品項 · 非一般銷售
                            </p>
                          </div>
                        ) : (
                          <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                          <p>
                            {businessTierLabel(it.businessTierSnapshot)}
                            {' · '}
                            {commercialRuleSourceLabel(
                              it.commercialRuleSource as Parameters<typeof commercialRuleSourceLabel>[0],
                            )}
                          </p>
                          {it.appliedCommercialMode ? (
                            <p>
                              套用條件：
                              <span className="font-medium text-foreground">
                                {commercialTermValueLabel(
                                  it.appliedCommercialMode as Parameters<typeof commercialTermValueLabel>[0],
                                  it.appliedCommercialValue,
                                )}
                              </span>
                              {it.commercialRuleSource === 'order_override' ? (
                                <>
                                  {' '}（原預設{' '}
                                  {commercialTermValueLabel(
                                    it.defaultCommercialMode as Parameters<typeof commercialTermValueLabel>[0],
                                    it.defaultCommercialValue,
                                  )}）
                                </>
                              ) : null}
                            </p>
                          ) : null}
                          {it.commercialOverrideReason ? (
                            <p>
                              調整原因：{it.commercialOverrideReason}
                              {it.commercialOverrideBy?.name ? ` · ${it.commercialOverrideBy.name}` : ''}
                              {it.commercialOverrideAt ? ` · ${formatDateTime(it.commercialOverrideAt)}` : ''}
                            </p>
                          ) : null}
                          </div>
                        )
                      ) : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {skuMissing ? (
                        <span className="inline-flex items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-warning">
                          <AlertTriangle className="h-3 w-3" />
                          {it.sku || '未填'}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{it.sku}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono text-sm">
                      {weightMissing ? (
                        <span className="inline-flex items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-xs text-warning">
                          <AlertTriangle className="h-3 w-3" />
                          未填
                        </span>
                      ) : it.weightGrams ? (
                        `${it.weightGrams}g`
                      ) : (
                        '-'
                      )}
                    </TableCell>
                    <TableCell className="text-center text-sm text-muted-foreground">
                      {it.unit ?? '-'}
                    </TableCell>
                    <TableCell className="text-right font-mono">{it.quantity}</TableCell>
                    <TableCell className="text-right">
                      {it.isGift ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : priceMissing ? (
                        <span className="inline-flex items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-xs text-warning">
                          <AlertTriangle className="h-3 w-3" />
                          未填
                        </span>
                      ) : isMerchantRestock && Number(it.unitPrice) <= 0 ? (
                        <span className="text-xs text-muted-foreground">無須計價</span>
                      ) : (
                        formatCurrency(Number(it.unitPrice))
                      )}
                    </TableCell>
                    <TableCell className="text-right font-medium">
                      {it.isGift ? (
                        <span className="text-xs text-warning">
                          成本 {formatCurrency(Number(it.unitCost ?? 0) * it.quantity)}
                        </span>
                      ) : priceMissing ? (
                        <span className="text-muted-foreground">-</span>
                      ) : (
                        formatCurrency(Number(it.subtotal))
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          <div className="mt-6 ml-auto w-full max-w-xs">
            {order.omsStatus ? (
              <div className="space-y-2 text-sm">
                <p className="font-semibold">Shopify 原始總額：{sourceView?.currency} {sourceView?.total || '待重新同步'}</p>
                <p className="text-xs text-muted-foreground">以來源訂單金額為準，不重新計算運費或稅費。</p>
              </div>
            ) : isMerchantRestock && order.merchantOrderMode === 'jar_exchange' ? (
              <div className="space-y-2 text-sm">
                <p className="font-semibold">換罐補貨不計費</p>
                <p>本單應付 {formatCurrency(Number(order.total))}</p>
              </div>
            ) : (
            <OrderAmountSummary
              order={{
                subtotal: Number(order.subtotal),
                discount: Number(order.discount),
                shippingFee: Number(order.shippingFee),
                shippingFeeType: order.shippingFeeType,
                shippingMethod: order.shippingMethod,
                cvsBrand: order.cvsBrand,
                companyShippingCost: Number(order.companyShippingCost),
                giftCost: Number(order.giftCost ?? 0),
                total: Number(order.total),
              }}
            />
            )}
          </div>
        </SectionCard>

        <SectionCard tone="finance" icon={CreditCard} title="4. 訂單資訊與處理紀錄">
          <div className="grid gap-5 md:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <div className="rounded-lg border bg-muted/10 p-4">
              <p className="text-xs font-medium text-muted-foreground">合計</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatCurrency(Number(order.total))}</p>
              <dl className="mt-4 grid grid-cols-2 gap-3 border-t pt-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">實際已收</dt>
                  <dd className="mt-1 font-semibold tabular-nums">
                    {collection.receivedAmount == null ? '尚未登記' : formatCurrency(collection.receivedAmount)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">未收尾款</dt>
                  <dd className="mt-1 font-semibold tabular-nums">
                    {collection.outstandingAmount == null ? '尚未登記' : formatCurrency(collection.outstandingAmount)}
                  </dd>
                </div>
              </dl>
              {collection.note ? <p className="mt-2 text-xs text-warning">{collection.note}</p> : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {paymentLabel ? <Badge variant="secondary">{paymentLabel}</Badge> : <StatusBadge kind="payment" value={order.paymentStatus} />}
                {order.omsStatus ? <Badge variant="secondary">{OMS_LABELS[order.omsStatus]}</Badge>
                  : <StatusBadge kind="order" value={displayOrderStatus} />}
                {merchantModeLabel
                  ? <Badge variant="secondary">{merchantModeLabel}</Badge>
                  : <StatusBadge kind="orderSource" value={order.source} />}
                <StatusBadge kind="fulfillment" value={displayFulfillmentStatus} />
              </div>
              <dl className="mt-4 space-y-2 border-t pt-3 text-sm">
                <div className="flex justify-between gap-4"><dt className="text-muted-foreground">訂單編號</dt><dd className="font-mono">{order.orderNumber}</dd></div>
                <div className="flex justify-between gap-4"><dt className="text-muted-foreground">下單時間</dt><dd>{formatDateTime(order.orderedAt)}</dd></div>
              </dl>
              <p className="mt-3 text-xs text-muted-foreground">匠寵訂單固定以新台幣顯示。</p>
            </div>
          <ol className="relative ml-3 mt-4 space-y-4 border-l pl-6">
            <TimelineItem
              time={order.orderedAt}
              title="訂單建立"
              description={merchantModeLabel ? `合作方式：${merchantModeLabel}` : `來源：${order.source}`}
            />
            {order.omsStatus && order.omsReviewedAt ? (
              <TimelineItem time={order.omsReviewedAt} title="OMS 人工確認"
                description={`審核者：${order.omsReviewedBy?.name || '原審核者帳號已不存在'}；確認不代表已出貨`} />
            ) : null}
            {!order.omsStatus && order.status !== 'draft' ? (
              <TimelineItem
                time={order.orderedAt}
                title="訂單確認"
                description={`付款狀態：${order.paymentStatus}`}
              />
            ) : null}
            {['shipped', 'delivered', 'completed'].includes(order.status) ? (
              <TimelineItem
                time={order.shippedAt ?? order.orderedAt}
                title="已出貨"
                description="運送中"
              />
            ) : null}
            {order.completedAt ? (
              <TimelineItem time={order.completedAt} title="訂單完成" description="交易完成" />
            ) : null}
          </ol>
          </div>
        </SectionCard>
      </div>
    </>
  );
}

function SecondaryInformation({ children }: { children: ReactNode }) {
  return <details className="order-last rounded-xl border bg-muted/10 p-4">
    <summary className="cursor-pointer font-medium">更多管理工具</summary>
    <p className="mt-2 text-xs text-muted-foreground">修改舊流程狀態、運費或核對完整物流資料時再展開。</p>
    <div className="mt-4">{children}</div>
  </details>;
}

function toggleButtonClass(selected: boolean, fullWidth = false, destructive = false) {
  return cn(
    'rounded-md border px-2.5 py-1 text-xs whitespace-nowrap transition disabled:cursor-not-allowed',
    fullWidth && 'w-full text-left',
    selected
      ? destructive
        ? 'border-destructive/40 bg-destructive/10 font-medium text-destructive'
        : 'border-primary/40 bg-primary/10 font-medium text-primary'
      : destructive
        ? 'border-destructive/30 bg-background text-destructive hover:bg-destructive/10'
        : 'border-border bg-background hover:bg-muted',
  );
}

function TimelineItem({
  time,
  title,
  description,
}: {
  time: Date;
  title: string;
  description?: string;
}) {
  return (
    <li className="relative">
      <span className="absolute -left-[31px] top-1 flex h-3 w-3 rounded-full bg-primary ring-4 ring-background" />
      <p className="text-sm font-medium">{title}</p>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      <p className="text-xs text-muted-foreground">{formatDateTime(time)}</p>
    </li>
  );
}
