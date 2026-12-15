import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import Link from 'next/link';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { operationalOrderWhere } from '@/lib/orders/test-visibility';
import { labels, moves, stage, nextStage, lineKey, purchaseInfo } from '@/lib/orders/purchase-progress';
import { PurchaseButtons } from './purchase-buttons';

const entityType = 'hq_purchase_progress';
const eligible: Prisma.OrderWhereInput = {
  ...operationalOrderWhere, archivedAt: null, deletedAt: null,
  externalStore: { not: null }, externalOrderId: { not: null },
  status: { notIn: ['cancelled', 'completed', 'shipped'] },
  paymentStatus: 'paid', omsStatus: 'FULFILLMENT_PENDING',
};
const pending: Prisma.ShipmentItemWhereInput = {
  shipment: { status: 'pending', order: { is: eligible } },
};
const newest = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.StatusAuditLogOrderByWithRelationInput[];

async function manager() {
  const session = await getCurrentUser();
  if (!session) return null;
  return prisma.user.findFirst({ where: { id: session.userId, role: 'admin' }, select: { id: true } });
}

async function change(itemId: string, key: string, revision: string, orderId: string, next: string) {
  'use server';
  const user = await manager();
  if (!user) throw new Error('需要 HQ 管理員權限');
  const saved = await prisma.$transaction(async tx => {
    const item = await tx.shipmentItem.findFirst({
      where: { ...pending, id: itemId }, select: {
        id: true, productId: true, variantKey: true, quantity: true, shipment: { select: { orderId: true } },
      },
    });
    if (!item || item.shipment.orderId !== orderId || lineKey(item) !== key) return;
    const previous = await tx.statusAuditLog.findFirst({ where: { entityType, entityId: key }, orderBy: newest });
    const from = stage(previous?.newStatus);
    const to = nextStage(previous, revision, next);
    if (!to) return;
    // One successor per revision, including double clicks from different tabs.
    const id = createHash('sha256').update(entityType + key + revision).digest('hex');
    const inserted = await tx.statusAuditLog.createMany({ skipDuplicates: true, data: [{
      id, entityType, entityId: key, actorId: user.id, actorType: 'admin',
      previousStatus: from, newStatus: to, metadataJson: JSON.stringify({ orderId, itemId }),
    }] });
    return inserted.count === 1 ? { revision: id, state: to } : null;
  }, { isolationLevel: 'Serializable' });
  revalidatePath('/dashboard');
  revalidatePath('/shipments');
  revalidatePath('/orders/' + orderId);
  return saved ?? null;
}

export async function PurchaseWork({ orderIds, today = false }: { orderIds?: string[]; today?: boolean }) {
  try {
    if (orderIds && !orderIds.length) return null;
    if (!await manager()) return null;
    const items = await prisma.shipmentItem.findMany({
      where: { shipment: { status: 'pending', order: { is: {
        ...eligible, ...(orderIds ? { id: { in: orderIds } } : {}),
      } } } },
      orderBy: [{ shipment: { createdAt: 'asc' } }, { id: 'asc' }],
      select: {
        id: true, productId: true, productName: true, variantKey: true, quantity: true,
        shipment: { select: { order: { select: { id: true, externalOrderName: true, orderNumber: true } } } },
        product: { select: { notes: true, vendor: { select: { name: true, notes: true, status: true } },
          priceTiers: { select: { id: true, cost: true, status: true, variantName: true,
            shopifySku: true, unitQty: true, unit: true, weightGrams: true } } } },
      },
    });
    const logs = items.length ? await prisma.statusAuditLog.findMany({
      where: { entityType, entityId: { in: items.map(lineKey) } }, orderBy: newest,
      select: { id: true, entityId: true, newStatus: true },
    }) : [];
    const latest = new Map(logs.reverse().map(log => [log.entityId, log]));
    const lines = items.flatMap(item => {
      const order = item.shipment.order;
      if (!order) return [];
      const key = lineKey(item);
      const log = latest.get(key);
      const state = stage(log?.newStatus);
      const closed = state === 'received' || state === 'skip';
      if (today && closed) return [];
      return [{ item, order, key, revision: log?.id ?? '', state, closed, info: purchaseInfo(item.product, item.variantKey) }];
    });
    const missing = today ? await prisma.order.findMany({
      where: { ...eligible, omsStatus: { in: ['NEW', 'REVIEW'] },
        omsIssueFlags: { array_contains: [{ code: 'PRODUCT_UNMAPPED' }] } },
      select: { id: true, externalOrderName: true, orderNumber: true },
    }) : [];
    if (!lines.length && !missing.length) return null;
    const open = lines.filter(l => !l.closed);
    return <details className="my-3 rounded-xl border bg-card p-4" open={Boolean(orderIds?.length === 1 || today && lines.length <= 5)}>
      <summary className="cursor-pointer font-semibold">採購追蹤 · 待處理 {open.length} 項 · LINE 叫貨 {open.filter(l => l.info.isLine).length} 項 · 缺商品直連 {open.filter(l => l.info.missingSource).length} 項{missing.length ? ' · 待核對商品 ' + missing.length + ' 單' : ''}</summary>
      <p className="mt-2 text-sm text-muted-foreground">已付款的 Shopify 待出貨品項。先確認庫存及既有採購單，進度標記不會下單或入庫。</p>
      {missing.map(o => <Link className="block py-2 underline" key={o.id} href={'/orders/' + o.id}>{o.externalOrderName || o.orderNumber} · 核對待審商品對應</Link>)}
      <ul className="mt-2 divide-y">{lines.map(({ item, order, key, revision, state, info }) =>
        <li key={key} className="space-y-2 py-4 text-sm break-words">
          <div className="flex flex-wrap items-center gap-2">
            <Link className="underline" href={'/orders/' + order.id}>{order.externalOrderName || order.orderNumber}</Link>
            <strong>{item.productName} × {item.quantity}</strong>
          </div>
          <p>{info.spec} · {info.vendor} · {info.cost === null ? '成本待確認' : '每規格成本 NT$' + info.cost}</p>
          <div className="flex flex-wrap items-center gap-3">
            {info.url ? <a href={info.url} target="_blank" rel="noopener noreferrer" className="underline">{info.isLine ? '聯絡 LINE' : '前往採購'} ↗</a>
              : info.isLine ? <strong className="text-emerald-800">LINE 叫貨</strong>
              : <strong className="text-amber-800">缺商品直連</strong>}
            {info.contact && <a className="underline" href={info.contact} target="_blank" rel="noopener noreferrer">{info.isLine ? '聯絡 LINE' : '供應商連結'} ↗</a>}
            <Link className="underline" href={'/products/' + item.productId}>{info.missingSource ? '補貨源' : '核對商品'}</Link>
          </div>
          <PurchaseButtons key={revision} saveAction={change.bind(null, item.id, key)}
            initial={{ revision, state }} orderId={order.id} labels={labels} moves={moves} />
        </li>)}</ul>
    </details>;
  } catch {
    return <p role="alert">採購進度暫時無法載入，請重新整理後再核對，避免重複採購。</p>;
  }
}
