import { operationalOrderWhere } from '@/lib/orders/test-visibility';
import { cache } from 'react';
import { prisma } from '@/lib/prisma';
import { formatDate } from '@/lib/format';
import { APP_STATUS } from '@/lib/campaigns/jiba-two-piece/constants';
import { isMissingCampaignTableError } from '@/lib/campaigns/jiba-two-piece/missing-table';
import { activeOrderWhere } from '@/lib/order-list';
import { restockStatusLabelForHq } from '@/lib/restock-request/constants';
import { snapshotHash, string } from '@/lib/shopify/intake-policy';
import { snapshotView } from '@/lib/shopify/snapshot-view';
import { shopifyPaymentDisplay } from '@/lib/shopify/order-payment-display';
import { shipmentPaymentSummary } from '@/lib/orders/shipment-payment-summary';
import { paymentStatusLabel } from '@/lib/labels';
import { currentReviewDraft } from '@/lib/orders/review-display';
import { adjustedSnapshot } from '@/lib/orders/hq-adjustment';
import type { Snapshot } from '@/lib/shopify/intake-policy';

export const REVIEW_KINDS = ['shopify_order', 'ugc', 'restock', 'partner'] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

export type ReviewInboxItem = {
  id: string;
  kind: ReviewKind;
  kindLabel: string;
  title: string;
  subtitle: string;
  href: string;
  createdAt: Date;
  statusLabel: string;
  actionLabel: string;
  supportsOrderDeletion?: boolean;
  quickReview?: { sourceHash: string; reviewRevision: string };
  rejectionReason?: string;
  lines?: string[];
  moreLabel?: string;
  preview?: {
    reference?: string;
    adjusted?: boolean;
    paymentLabel?: string;
    paymentStatus?: string;
    shippingLabel?: string;
    paymentSummary?: { title: string; shipping: string; hqStatus: string; shopifyStatus?: string };
    customer?: string;
    amount?: string;
    phone?: string;
    address?: string;
    checks: Array<{ label: string; detail: string; tone: 'success' | 'warning' }>;
  };
};

const MAX_LINES = 6;

export type RestockReviewSummaryInput = {
  itemCount: number;
  requestType: string;
  merchantNote: string | null;
  items: { name: string; quantity: number | null }[];
};

export function restockReviewSummary(
  input: RestockReviewSummaryInput,
): {
  title: string;
  subtitleExtra?: string;
  lines?: string[];
  moreLabel?: string;
} {
  const validItems: { name: string; quantity: number | null }[] = [];
  for (const item of input.items) {
    const name = item.name.trim();
    if (!name) continue;
    validItems.push({ name, quantity: item.quantity });
  }

  const displayText = (item: { name: string; quantity: number | null }) =>
    item.quantity != null ? `${item.name} × ${item.quantity}` : item.name;

  const moreLabelFor = (lines: string[] | undefined) => {
    if (!lines) return undefined;
    if (input.itemCount > lines.length) return `…另 ${input.itemCount - lines.length} 項`;
    return undefined;
  };

  if (input.itemCount >= 1 && validItems.length >= 1) {
    if (input.itemCount === 1) {
      return { title: displayText(validItems[0]!) };
    }
    const lines = validItems.slice(0, MAX_LINES).map(displayText);
    return {
      title: `${validItems[0]!.name} 等 ${input.itemCount} 項`,
      lines,
      moreLabel: moreLabelFor(lines),
    };
  }

  if (input.itemCount >= 1) {
    return {
      title: input.itemCount === 1 ? '補貨申請' : `補貨申請 等 ${input.itemCount} 項`,
    };
  }

  if (input.requestType === 'AUTO_REPLENISH') {
    const cleaned = (input.merchantNote ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const lines = ['店家未列品項，請看店家備註'];
    return {
      title: '請幫我配',
      subtitleExtra: cleaned || undefined,
      lines,
      moreLabel: moreLabelFor(lines),
    };
  }

  const lines = ['此申請沒有品項，請開啟明細確認'];
  return {
    title: '補貨申請（無品項）',
    lines,
    moreLabel: moreLabelFor(lines),
  };
}

const KIND_LABEL: Record<ReviewKind, string> = {
  shopify_order: 'Shopify 訂單',
  ugc: 'UGC 審核',
  restock: '補貨申請',
  partner: '店家合作申請',
};

export function reviewKindLabel(kind: ReviewKind) {
  return KIND_LABEL[kind];
}

export function orderContentSummary(order: {
  items: { productName: string }[];
  shopifySnapshot?: unknown;
}) {
  const storedNames = order.items.map((item) => item.productName.trim()).filter(Boolean);
  const snapshotNames = snapshotView(order.shopifySnapshot)?.items
    .map((item) => item.title.trim())
    .filter(Boolean) ?? [];
  const names = storedNames.length > 0 ? storedNames : snapshotNames;
  if (names.length === 0) return '商品明細尚未同步';
  if (names.length === 1) return names[0]!;
  return `${names[0]} 等 ${names.length} 項`;
}

export function orderReferenceSummary(values: Array<string | null | undefined>) {
  return [...new Set(values.map((value) => value?.trim()).filter(Boolean) as string[])].join(' · ');
}

export function shopifyReviewTitle(order: {
  orderNumber: string;
  externalOrderName?: string | null;
  customerName?: string | null;
  orderedAt: Date;
  shopifySnapshot?: unknown;
}) {
  const snapshot = snapshotView(order.shopifySnapshot);
  const name = snapshot?.recipient.trim() || order.customerName?.trim() || '未提供客戶名稱';
  const reference = order.externalOrderName?.trim() || snapshot?.name.trim() || order.orderNumber.trim();
  return `${formatDate(order.orderedAt)} · ${name} · ${reference}`;
}

export function reviewSnapshotView(snapshot: unknown, adjustment: { id: string; metadataJson: string | null } | null) {
  try {
    const effective = snapshot && adjustment ? adjustedSnapshot(snapshot as Snapshot, adjustment) : snapshot;
    return { source: snapshotView(effective), effective, adjusted: Boolean(adjustment), conflict: false };
  } catch {
    return { source: snapshotView(snapshot), effective: snapshot, adjusted: false, conflict: true };
  }
}

const shopifyFinancialLabels: Record<string, string> = {
  paid: '已付款', pending: '付款待確認', authorized: '待請款', partially_paid: '部分付款',
  refunded: '已退款', partially_refunded: '部分退款', voided: '已作廢',
};

export function reviewPaymentSummary(
  order: { source: string; paymentStatus: string; status: string; shippingFeeType: string; shippingFee: number; total: number; shopifySnapshot: unknown },
  view: ReturnType<typeof reviewSnapshotView>,
) {
  const hqStatus = paymentStatusLabel[order.paymentStatus] ?? '待核對';
  if (order.source !== 'shopify') {
    const summary = shipmentPaymentSummary({
      ...order, shippingFee: String(order.shippingFee), total: String(order.total),
    }, 'pending', false);
    return { title: summary.title, shipping: summary.shipping, hqStatus };
  }
  const fee = view.source?.shippingFee ?? '';
  const currency = view.source?.currency || 'TWD';
  const shipping = /^\d+(?:\.\d+)?$/.test(fee)
    ? `${currency === 'TWD' ? 'NT$' : `${currency} `}${Number(fee).toLocaleString('zh-TW', { maximumFractionDigits: 2 })}`
    : '待核對';
  const state = shopifyPaymentDisplay({
    financialStatus: view.source?.financialStatus ?? '', hqPaymentStatus: order.paymentStatus,
    shippingFee: fee, active: true, adjusted: view.conflict, cod: order.paymentStatus === 'cod',
  });
  const title = {
    inactive: '訂單已取消', review: '先核對付款，暫停催款',
    pending: '付款待確認，請先核對入帳', cod: '貨到付款，請核對代收金額',
    free: '已付清，無須收運費', 'shipping-paid': '運費已付，無須補收',
    'paid-unknown-shipping': '訂單已付清，運費明細待核對',
  }[state];
  const original = snapshotView(order.shopifySnapshot)?.financialStatus ?? '';
  return { title, shipping, hqStatus, shopifyStatus: shopifyFinancialLabels[original] ?? '待核對' };
}

async function loadPendingOrders(): Promise<ReviewInboxItem[]> {
  const orders = await prisma.order.findMany({
    where: {
      ...activeOrderWhere, ...operationalOrderWhere,
      status: 'pending_review',
      OR: [{ omsStatus: null }, { omsStatus: { in: ['NEW', 'REVIEW', 'READY'] } }],
    },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      paymentStatus: true,
      shippingFeeType: true,
      shippingFee: true,
      total: true,
      externalOrderName: true,
      shopifySnapshot: true,
      source: true,
      orderedAt: true,
      createdAt: true,
      customer: { select: { name: true } },
      items: { select: { productName: true }, take: 4 },
      omsStatus: true,
      omsReviewedAt: true,
      _count: { select: { shipments: { where: { status: { not: 'cancelled' } } } } },
    },
    orderBy: { orderedAt: 'desc' },
    take: 80,
  });

  // Fetch the latest record of each kind in one round trip; never mix their revisions.
  const omsOrderIds = orders.filter(order => order.omsStatus).map(order => order.id);
  const history = omsOrderIds.length ? await prisma.statusAuditLog.findMany({
    where: { entityType: { in: ['hq_order_adjustment', 'oms_review_decision', 'oms_review'] }, entityId: { in: omsOrderIds } },
    distinct: ['entityId', 'entityType'],
    orderBy: [{ entityId: 'asc' }, { entityType: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, entityId: true, entityType: true, metadataJson: true },
  }) : [];
  const adjustments = history.filter(audit => audit.entityType === 'hq_order_adjustment');
  const decisions = history.filter(audit => audit.entityType === 'oms_review_decision');
  const reviewAudits = history.filter(audit => audit.entityType === 'oms_review');
  const reviewByOrder = new Map(reviewAudits.map(audit => [audit.entityId, audit]));
  const decisionByOrder = new Map(decisions.map(audit => [audit.entityId, audit.metadataJson]));
  const adjustmentByOrder = new Map(adjustments.map(audit => [audit.entityId, audit]));
  return orders.map((order) => {
    const view = reviewSnapshotView(order.shopifySnapshot, adjustmentByOrder.get(order.id) ?? null);
    const { source, effective, adjusted, conflict } = view;
    const fulfillment = currentReviewDraft(effective, reviewByOrder.get(order.id)?.metadataJson);
    let rejectionReason: string | undefined;
    try {
      const decision = JSON.parse(decisionByOrder.get(order.id) ?? '{}');
      if (!conflict && effective && !order.omsReviewedAt && decision.action === 'reject' && decision.sourceHash === snapshotHash(effective as Snapshot)) rejectionReason = decision.reason;
    } catch { /* Invalid decisions do not change order state. */ }
    const title = shopifyReviewTitle({
      orderNumber: order.orderNumber,
      externalOrderName: order.externalOrderName,
      customerName: order.customer?.name,
      orderedAt: order.orderedAt ?? order.createdAt,
      shopifySnapshot: order.shopifySnapshot,
    });
    return {
      id: order.id,
      kind: 'shopify_order' as const,
      rejectionReason,
      quickReview: order.source === 'shopify' && Boolean(order.omsStatus) && order._count.shipments === 0 && effective && !conflict ? { sourceHash: snapshotHash(effective as Snapshot), reviewRevision: reviewByOrder.get(order.id)?.id ?? '' } : undefined,
      supportsOrderDeletion: order.source === 'shopify' && Boolean(order.omsStatus),
      kindLabel: order.source === 'shopify' ? KIND_LABEL.shopify_order : '訂單待審核',
      title,
      subtitle: orderContentSummary(adjusted ? { ...order, items: [], shopifySnapshot: effective } : order),
      href: `/orders/${order.id}`,
      createdAt: order.orderedAt ?? order.createdAt,
      statusLabel: rejectionReason ? '不通過・待處理' :
        order.omsStatus === 'READY' && order._count.shipments === 0
          ? '已確認・待建出貨單'
          : '待審核',
      actionLabel: order.omsStatus === 'READY' && order._count.shipments === 0 ? '建立出貨單' : '審核訂單',
      lines: source?.items.slice(0, MAX_LINES).map((item) =>
        `${item.title}${item.variantTitle ? ` ${item.variantTitle}` : ''} × ${item.quantity ?? '—'}`,
      ),
      moreLabel:
        source && source.items.length > MAX_LINES
          ? `…另 ${source.items.length - MAX_LINES} 項`
          : undefined,
      preview: {
        adjusted,
        paymentSummary: reviewPaymentSummary(order, view),
        paymentStatus: string((effective as Snapshot | null)?.order.financial_status),
        paymentLabel: ({ paid: '已付款', pending: '未付款', authorized: '待請款', partially_paid: '部分付款', refunded: '已退款', partially_refunded: '部分退款', voided: '已作廢' } as Record<string, string>)[string((effective as Snapshot | null)?.order.financial_status)] || '付款待確認',
        reference: order.externalOrderName?.trim() || source?.name.trim() || order.orderNumber,
        shippingLabel: fulfillment?.method === 'convenience' ? `7-11 ${fulfillment.storeName}` : fulfillment?.method === 'home' ? '黑貓宅配' : undefined,
        customer: fulfillment?.recipient || source?.recipient.trim() || order.customer?.name?.trim() || undefined,
        amount: source?.total
          ? `${source.currency === 'TWD' || !source.currency ? 'NT$' : `${source.currency} `}${source.total}`
          : undefined,
        phone: fulfillment?.phone || source?.phone || undefined,
        address: fulfillment?.address || source?.address || undefined,
        checks: [
          ...(conflict ? [{ label: 'HQ 調整待重新核對', detail: '來源訂單已更新或調整紀錄無效，請開啟審核確認', tone: 'warning' as const }] : []),
          {
            label: source?.recipient ? '收件人完整' : '收件人待確認',
            detail: source?.recipient ? '已取得收件姓名' : '來源訂單沒有收件姓名',
            tone: source?.recipient ? 'success' : 'warning',
          },
          {
            label: source?.address ? '配送資料完整' : '配送資料待確認',
            detail: source?.address ? '地址已同步' : '請確認地址或取貨門市',
            tone: source?.address ? 'success' : 'warning',
          },
          {
            label: source?.items.length ? '商品明細已取得' : '商品明細待確認',
            detail: source?.items.length ? `${source.items.length} 項商品` : '請回 Shopify 核對',
            tone: source?.items.length ? 'success' : 'warning',
          },
        ],
      },
    };
  });
}

async function loadPendingRestocks(): Promise<ReviewInboxItem[]> {
  const rows = await prisma.restockRequest.findMany({
    where: { status: { in: ['submitted', 'under_review'] } },
    select: {
      id: true,
      status: true,
      createdAt: true,
      requestType: true,
      merchantNote: true,
      merchant: { select: { name: true } },
      // 顯示品項數只能來自 `_count.items`，禁止由截斷後的 `items.length` 推導。
      _count: { select: { items: true } },
      items: {
        select: { requestedQuantity: true, product: { select: { name: true } } },
        // 巢狀 items 必須有穩定 orderBy。
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 6,
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 40,
  });

  return rows.map((row) => {
    const summary = restockReviewSummary({
      itemCount: row._count.items,
      requestType: row.requestType,
      merchantNote: row.merchantNote,
      items: row.items.map((item) => ({
        name: item.product.name,
        quantity: item.requestedQuantity,
      })),
    });
    return {
      id: row.id,
      kind: 'restock',
      kindLabel: KIND_LABEL.restock,
      title: summary.title,
      subtitle: [row.merchant.name, summary.subtitleExtra]
        .filter(Boolean)
        .join(' · '),
      href: `/restock-requests/${row.id}`,
      createdAt: row.createdAt,
      statusLabel: restockStatusLabelForHq(row.status),
      actionLabel: '審核補貨',
      lines: summary.lines,
      moreLabel: summary.moreLabel,
    };
  });
}

async function loadPendingUgc(): Promise<ReviewInboxItem[]> {
  try {
    const apps = await prisma.campaignApplication.findMany({
      where: { status: APP_STATUS.PENDING_REVIEW },
      select: {
        id: true,
        createdAt: true,
        lineDisplayName: true,
        recipientName: true,
        storeName: true,
        petName: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    return apps.map((app) => ({
      id: app.id,
      kind: 'ugc',
      kindLabel: KIND_LABEL.ugc,
      title: app.petName ? `${app.recipientName || '開箱申請'} · ${app.petName}` : app.recipientName || '開箱申請',
      subtitle: [app.lineDisplayName, app.storeName].filter(Boolean).join(' · '),
      href: `/campaigns/jiba-two-piece/${app.id}`,
      createdAt: app.createdAt,
      statusLabel: '待審核',
      actionLabel: '審核 UGC',
    }));
  } catch (error) {
    if (isMissingCampaignTableError(error)) return [];
    throw error;
  }
}

function isMissingPartnerApplicationTableError(error: unknown) {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      ((error as { code?: string }).code === 'P2021' ||
        (error as { code?: string }).code === 'P2022'),
  );
}

function jsonArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object',
  );
}

async function loadPendingPartnerApplications(): Promise<ReviewInboxItem[]> {
  try {
    const applications = await prisma.partnerApplication.findMany({
      where: { status: 'pending_review' },
      select: {
        id: true,
        applicationNo: true,
        mode: true,
        storeName: true,
        contactName: true,
        email: true,
        items: true,
        summary: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });

    return applications.map((application) => {
      const lines = jsonArray(application.items)
        .map((item) => {
          const name = typeof item.name === 'string' ? item.name.trim() : '';
          const quantity = typeof item.quantity === 'number' ? item.quantity : null;
          if (!name) return '';
          return quantity == null ? name : `${name} × ${quantity}`;
        })
        .filter(Boolean)
        .slice(0, MAX_LINES);
      const modeLabel = application.mode === 'consign' ? '寄賣合作' : '店家進貨';
      return {
        id: application.id,
        kind: 'partner' as const,
        kindLabel: KIND_LABEL.partner,
        title: application.storeName || '店家合作申請',
        subtitle: [modeLabel, application.contactName, application.email]
          .filter(Boolean)
          .join(' · '),
        href: `/partner-applications/${application.id}`,
        createdAt: application.createdAt,
        statusLabel: '待審核',
        actionLabel: '查看申請',
        lines: lines.length ? lines : undefined,
        moreLabel:
          jsonArray(application.items).length > lines.length
            ? `…另 ${jsonArray(application.items).length - lines.length} 項`
            : application.summary || undefined,
      };
    });
  } catch (error) {
    if (isMissingPartnerApplicationTableError(error)) return [];
    throw error;
  }
}

async function countPendingUgc() {
  try {
    return await prisma.campaignApplication.count({
      where: { status: APP_STATUS.PENDING_REVIEW },
    });
  } catch (error) {
    if (isMissingCampaignTableError(error)) return 0;
    throw error;
  }
}

async function countPendingPartnerApplications() {
  try {
    return await prisma.partnerApplication.count({
      where: { status: 'pending_review' },
    });
  } catch (error) {
    if (isMissingPartnerApplicationTableError(error)) return 0;
    throw error;
  }
}

/** 側欄／首頁用的待審核筆數，不載入明細。 */
// React cache deduplicates sidebar, mobile navigation and page reads within one request only.
export const countReviewInbox = cache(async function countReviewInbox(): Promise<Record<ReviewKind, number>> {
  const [shopify_order, restock, ugc, partner] = await Promise.all([
    prisma.order.count({
      where: {
        ...activeOrderWhere, ...operationalOrderWhere,
        status: 'pending_review',
        OR: [{ omsStatus: null }, { omsStatus: { in: ['NEW', 'REVIEW', 'READY'] } }],
      },
    }),
    prisma.restockRequest.count({
      where: { status: { in: ['submitted', 'under_review'] } },
    }),
    countPendingUgc(),
    countPendingPartnerApplications(),
  ]);
  return { shopify_order, restock, ugc, partner };
});

export async function loadReviewInbox(): Promise<{
  items: ReviewInboxItem[];
  counts: Record<ReviewKind, number>;
}> {
  const [orders, restocks, ugc, partner, counts] = await Promise.all([
    loadPendingOrders(),
    loadPendingRestocks(),
    loadPendingUgc(),
    loadPendingPartnerApplications(),
    countReviewInbox(),
  ]);
  const items = [...orders, ...restocks, ...ugc, ...partner].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
  return { items, counts };
}

type ReviewInboxCounts =
  & Record<Exclude<ReviewKind, 'partner'>, number>
  & Partial<Pick<Record<ReviewKind, number>, 'partner'>>;

export function reviewInboxTotal(counts: ReviewInboxCounts) {
  return counts.shopify_order + counts.restock + counts.ugc + (counts.partner ?? 0);
}
