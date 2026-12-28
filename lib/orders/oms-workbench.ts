import { operationalOrderWhere } from '@/lib/orders/test-visibility';
import { Prisma } from '@prisma/client';
import { OMS_STATUSES, OMS_LABELS, type OmsStatus } from './oms';
import { activeOrderWhere, completedOrderShipmentsWhere, legacyReadyOrderWhere } from '../order-list';
import { hrefWithPage } from '../list-pagination';

export const OMS_FILTERS = [
  { key: '', label: '所有訂單' },
  ...OMS_STATUSES.slice(0, 2).map(key => ({ key, label: OMS_LABELS[key] })),
  { key: 'issues', label: '需要處理' },
  ...OMS_STATUSES.slice(2).map(key => ({ key, label: OMS_LABELS[key] })),
];

export const ORDER_WORK_FILTERS = [
  { key: 'ready', label: '待出貨' },
  { key: 'all', label: '全部訂單' },
  { key: 'now', label: '待處理' },
  { key: 'waiting', label: '待付款' },
  { key: 'shipping', label: '運送中' },
  { key: 'done', label: '已完成' },
  { key: 'cancelled', label: '已取消' },
] as const;

export function orderWorkSort(work: string): Prisma.OrderOrderByWithRelationInput[] {
  const direction = work === 'ready' || work === 'all' || work === 'done' ? 'desc' : 'asc';
  return [{ orderedAt: direction }, { id: direction }];
}

/**
 * Mutually exclusive staff-facing buckets.
 * NEW / REVIEW are always work, regardless of payment.
 * A payment wait only exists after human review, represented by READY + unpaid/partial.
 */
export function orderWorkWhere(value?: string): Prisma.OrderWhereInput {
  if (value === 'cancelled') return { status: 'cancelled' };
  if (value === 'now') return {
    OR: [
      { omsStatus: { in: ['NEW', 'REVIEW'] } },
      { omsStatus: 'READY', paymentStatus: { notIn: ['paid', 'cod', 'unpaid', 'partial'] } },
      {
        omsStatus: 'FULFILLMENT_PENDING',
        shipments: { none: { status: { in: ['pending', 'packed', 'shipped', 'delivered', 'received'] } } },
      },
      {
        omsStatus: 'FULFILLED',
        shipments: { none: { status: { in: ['shipped', 'delivered', 'received'] } } },
      },
      { omsStatus: null, status: { in: ['draft', 'pending_review'] } },
    ],
  };
  if (value === 'waiting') return {
    omsStatus: 'READY',
    paymentStatus: { in: ['unpaid', 'partial'] },
  };
  if (value === 'ready') return {
    OR: [
      { omsStatus: 'READY', paymentStatus: { in: ['paid', 'cod'] } },
      {
        omsStatus: 'FULFILLMENT_PENDING',
        shipments: { some: { status: { in: ['pending', 'packed'] } } },
      },
      {
        ...legacyReadyOrderWhere,
        NOT: completedOrderShipmentsWhere,
      },
    ],
  };
  if (value === 'shipping') return {
    OR: [
      {
        omsStatus: 'FULFILLED',
        shipments: { some: { status: 'shipped' } },
      },
      { omsStatus: null, OR: [{ status: 'shipped' }, { fulfillmentStatus: 'shipped' }] },
    ],
  };
  if (value === 'done') return {
    OR: [
      {
        omsStatus: 'FULFILLED',
        shipments: { some: { status: { in: ['delivered', 'received'] } } },
      },
      {
        omsStatus: null,
        OR: [
          { status: { in: ['delivered', 'completed'] } },
          { fulfillmentStatus: 'delivered' },
        ],
      },
      { ...legacyReadyOrderWhere, ...completedOrderShipmentsWhere },
    ],
  };
  return {};
}

/** 全部營運紀錄：包含已取消，但不包含封存或軟刪除資料。 */
export const orderListVisibleWhere: Prisma.OrderWhereInput = {
  deletedAt: null,
  archivedAt: null,
  ...operationalOrderWhere,
};

/** Every enrolled order stays visible, including cancelled/refunded exceptions. Legacy behavior is unchanged. */
export const workbenchVisibleWhere: Prisma.OrderWhereInput = {
  deletedAt: null,
  archivedAt: null,
  ...operationalOrderWhere,
  OR: [{ omsStatus: { not: null } }, { AND: [{ omsStatus: null }, activeOrderWhere] }],
};
/** Conservative problem bucket includes warnings and incomplete checks, not only red blockers. */
export const omsProblemsWhere: Prisma.OrderWhereInput = {
  deletedAt: null,
  archivedAt: null,
  ...operationalOrderWhere,
  omsStatus: { not: null },
  OR: [ { omsCheckedAt: null }, { omsIssueFlags: { equals: Prisma.DbNull } },
    { omsIssueFlags: { equals: Prisma.JsonNull } }, { NOT: { omsIssueFlags: { equals: [] } } } ],
};

export function omsFilterWhere(value?: string): Prisma.OrderWhereInput {
  if (value === 'issues') return omsProblemsWhere;
  if ((OMS_STATUSES as readonly string[]).includes(value ?? '')) return { omsStatus: value as OmsStatus };
  return {};
}

/** Taiwan business day, independent of server/user timezone. Taiwan has no DST. */
export function taiwanToday(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 3600000);
  const start = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - 8 * 3600000);
  return { gte: start, lt: new Date(start.getTime() + 86400000) };
}

export function workbenchHref(current: Record<string, string | undefined>, changes: Record<string, string | undefined>) {
  return hrefWithPage('/orders', { ...current, ...changes, page: undefined }, 1);
}

export function omsSourceSearchWhere(query: string): Prisma.OrderWhereInput {
  return { omsStatus: { not: null }, OR: [
    { externalOrderName: { contains: query, mode: 'insensitive' } },
    ...[['order', 'shipping_address', 'name'], ['order', 'shipping_address', 'phone'],
      ['order', 'customer', 'first_name'], ['order', 'customer', 'last_name'], ['order', 'email']]
      .map(path => ({ shopifySnapshot: { path, string_contains: query } })),
  ] };
}
