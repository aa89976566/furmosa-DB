import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import Link from 'next/link';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { entityType, eligible, pending, newest } from '@/lib/inventory/supply-priority';
import { stage, nextStage, lineKey, purchaseInfo, purchaseInquiry, purchaseAccess, progress } from '@/lib/orders/purchase-progress';
import { modeLabel, supplyHint, supplyMode, type SupplyMode } from '@/lib/inventory/supply';
import { PurchaseButtons } from './purchase-buttons';

async function actor(db: Pick<Prisma.TransactionClient, 'user'>, userId?: string) {
  if (!userId) return null;
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
  const access = purchaseAccess(user?.role);
  return user && access ? { ...user, access } : null;
}

async function change(itemId: string, key: string, expectedMode: SupplyMode, revision: string, orderId: string, next: string) {
  'use server';
  const session = await getCurrentUser();
  if (!session) throw new Error('請登入 HQ');
  const saved = await prisma.$transaction(async tx => {
    const user = await actor(tx, session.userId);
    if (!user) throw new Error('目前帳號沒有登記備貨進度的權限');
    const item = await tx.shipmentItem.findFirst({
      where: { ...pending, id: itemId }, select: {
        id: true, productId: true, variantKey: true, quantity: true, shipment: { select: { orderId: true } },
        product: { select: { sku: true, notes: true } },
      },
    });
    if (!item || item.shipment.orderId !== orderId || lineKey(item) !== key) return;
    const mode = supplyMode(item.product.sku, item.product.notes);
    if (mode !== expectedMode) return;
    const previous = await tx.statusAuditLog.findFirst({ where: { entityType, entityId: key }, orderBy: newest });
    const from = stage(previous?.newStatus);
    const to = nextStage(previous, revision, next, mode);
    if (!to) return;
    // One successor per revision, including double clicks from different tabs.
    const id = createHash('sha256').update(entityType + key + revision).digest('hex');
    const inserted = await tx.statusAuditLog.createMany({ skipDuplicates: true, data: [{
      id, entityType, entityId: key, actorId: user.id, actorType: user.role,
      previousStatus: from, newStatus: to, metadataJson: JSON.stringify({ orderId, itemId, mode }),
    }] });
    return inserted.count === 1 ? { revision: id, ...progress(mode, to) } : null;
  }, { isolationLevel: 'Serializable' });
  if (!saved) return null;
  revalidatePath('/dashboard');
  revalidatePath('/inventory/supply');
  revalidatePath('/shipments');
  revalidatePath('/orders/' + orderId);
  return saved;
}

export async function PurchaseWork({ orderIds, productId, today = false, standalone = false }: {
  orderIds?: string[]; productId?: string; today?: boolean; standalone?: boolean;
}) {
  const empty = standalone
    ? <p role="status" className="rounded-xl border bg-card p-5 text-sm">目前沒有待處理的已付款 Shopify 備貨項目。</p>
    : null;
  try {
    const session = await getCurrentUser();
    const user = await actor(prisma, session?.userId);
    if (!user) return standalone ? <p role="alert">目前帳號沒有查看備貨清單的權限。</p> : null;
    if (orderIds && !orderIds.length) return empty;
    const admin = user.access === 'manager';
    // Keep the financial panel in the original workspaces restricted to managers.
    if (!admin && !standalone) return <Link href="/inventory/supply?tab=orders"
      className="my-3 inline-flex min-h-11 items-center gap-2 rounded-xl border bg-card px-4 font-medium hover:bg-muted">
      查訂貨方式及登記備貨進度
    </Link>;
    const items = await prisma.shipmentItem.findMany({
      where: { productId, shipment: { status: 'pending', order: { is: {
        ...eligible, ...(orderIds ? { id: { in: orderIds } } : {}),
      } } } },
      orderBy: [{ shipment: { createdAt: 'asc' } }, { id: 'asc' }],
      select: {
        id: true, productId: true, productName: true, variantKey: true, quantity: true,
        shipment: { select: { order: { select: { id: true, externalOrderName: true, orderNumber: true } } } },
        product: { select: { sku: true, notes: true, vendor: { select: { id: true, name: true, notes: true, status: true } },
          priceTiers: { select: { id: true, cost: admin, status: true, variantName: true,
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
      const mode = supplyMode(item.product.sku, item.product.notes);
      const initial = { revision: log?.id ?? '', ...progress(mode, state) };
      if (today && !standalone && initial.closed) return [];
      const info = purchaseInfo(item.product, item.variantKey);
      const hint = supplyHint(item.product.notes);
      const needsUrl = !info.byLine && info.missingSource && (mode === 'unknown' || mode === 'order' || (mode === 'stock' && state === 'needed'));
      const inquiry = initial.canInquire ? purchaseInquiry(mode, item, info) : null;
      return [{ item, order, key, mode, initial, info, hint, needsUrl, inquiry }];
    });
    const missing = today && admin && !productId ? await prisma.order.findMany({
      where: { ...eligible, omsStatus: { in: ['NEW', 'REVIEW'] },
        omsIssueFlags: { array_contains: [{ code: 'PRODUCT_UNMAPPED' }] } },
      select: { id: true, externalOrderName: true, orderNumber: true },
    }) : [];
    if (!lines.length && !missing.length) return empty;
    const open = lines.filter(l => !l.initial.closed);
    const done = standalone ? lines.filter(l => l.initial.closed) : [];
    const title = <>待處理 {open.length} 項 · 可用 LINE 詢貨 {open.filter(l => l.inquiry).length} 項 · 缺商品直連 {open.filter(l => l.needsUrl).length} 項{missing.length ? ' · 待核對商品 ' + missing.length + ' 單' : ''}</>;
    const renderLines = (rows: typeof lines) =>
      <ul className="mt-2 divide-y">{rows.map(({ item, order, key, mode, initial, info, hint, needsUrl, inquiry }) =>
        <li key={key} className="space-y-2 py-4 text-sm [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-amber-100 px-2 py-1 font-semibold text-black">{modeLabel[mode]}</span>
            <strong>{item.productName} × {item.quantity} 份</strong>
            {admin ? <Link className="underline" href={'/orders/' + order.id}>{order.externalOrderName || order.orderNumber}</Link>
              : <span className="text-muted-foreground">{order.externalOrderName || order.orderNumber}</span>}
          </div>
          <p>客訂規格　{info.spec}{mode !== 'make' && <> · {info.vendor}
            {info.byLine && <> · <strong>{info.lineReady ? 'LINE 叫貨' : 'LINE 叫貨對象待補'}</strong></>}
          </>}{admin && <> · {info.cost === null ? '成本待確認' : '每規格成本 NT$' + info.cost}</>}</p>
          {mode !== 'make' && info.purchaseSpec && <p className="font-semibold">進貨規格　{info.purchaseSpec}</p>}
          {mode !== 'make' && info.invalidRule && <p className="font-semibold text-amber-800">進貨設定異常，請先核對商品規格。</p>}
          {hint && <p className="whitespace-pre-line text-muted-foreground">備貨提醒　{hint}</p>}
          <div className="flex flex-wrap items-center gap-3">
            {info.url && <a href={info.url} target="_blank" rel="noopener noreferrer" className="underline">{info.byLine ? '商品參考頁' : '商品訂購連結'} ↗</a>}
            {mode !== 'make' && info.sheets.order && <a className="underline" href={info.sheets.order} target="_blank" rel="noopener noreferrer">訂貨表 ↗</a>}
            {mode !== 'make' && info.sheets.dispatch && <a className="underline" href={info.sheets.dispatch} target="_blank" rel="noopener noreferrer">寄貨明細 ↗</a>}
            {mode !== 'make' && info.vendorId && <a className="font-semibold underline" href={'/inventory/supply?tab=vendors&vendor=' + encodeURIComponent(info.vendorId)}>合併叫貨</a>}
            {needsUrl && <strong className="text-amber-800">缺商品直連</strong>}
            {info.contact && <a className="underline" href={info.contact} target="_blank" rel="noopener noreferrer">
              {info.isLine ? 'LINE 聯絡廠商' : '供應商連結'} ↗
            </a>}
            {mode === 'direct' && !info.sheets.order && !info.contact && !info.url && !info.byLine && <span>廠商聯絡方式待補</span>}
            {/* Progress saves revalidate this same route. A document navigation cannot be cancelled by its pending RSC refresh. */}
            <a className="font-semibold underline" href={'/inventory/supply?product=' + encodeURIComponent(item.productId)}>查訂貨方式</a>
            {admin && <Link className="underline" href={'/products/' + item.productId}>{needsUrl ? '補貨源' : '核對商品'}</Link>}
          </div>
          <PurchaseButtons key={mode + ':' + initial.revision} saveAction={change.bind(null, item.id, key, mode)}
            initial={initial} orderId={order.id} inquiry={inquiry} />
        </li>)}</ul>;
    const body = <>
      <p className="mt-2 text-sm text-muted-foreground">每份按訂單規格計算，例如五支裝 × 2 份共十支。詢貨前請先扣除可用現貨及在途採購。登記進度不會代為下單、通知廠商、入庫或正式出貨。</p>
      {missing.map(o => <Link className="block py-2 underline" key={o.id} href={'/orders/' + o.id}>{o.externalOrderName || o.orderNumber} · 核對待審商品對應</Link>)}
      {standalone && !open.length && !missing.length && <p role="status" className="py-4 text-sm">目前沒有待處理的備貨項目。</p>}
      {renderLines(standalone ? open : lines)}
      {done.length > 0 && <details className="mt-2 border-t pt-3">
        <summary className="cursor-pointer font-semibold">已處理、尚未正式出貨 {done.length} 項 · 查看或更正</summary>
        {renderLines(done)}
      </details>}
    </>;
    if (standalone) return <section className="rounded-xl border bg-card p-4">
      <h2 className="font-semibold">訂單備貨 · {title}</h2>
      {body}
    </section>;
    return <details className="my-3 rounded-xl border bg-card p-4" open={Boolean(orderIds?.length === 1 || today && lines.length <= 5)}>
      <summary className="cursor-pointer font-semibold">採購追蹤 · {title}</summary>
      {body}
    </details>;
  } catch {
    return <p role="alert">採購進度暫時無法載入，請重新整理後再核對，避免重複採購。</p>;
  }
}
