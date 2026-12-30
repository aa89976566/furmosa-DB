import { adjustedSnapshot } from './hq-adjustment';
import { checkShopifySource, mergeShopifyFulfillmentDraft, shopifySourceDraft, shopifyShippingLabel, SOURCE_REVIEW_VERSION } from './shopify-source-review';
import { bulkConsumption } from '../inventory/bulk';
import type { Prisma, PrismaClient } from '@prisma/client';
import { record, snapshotHash, sourceFulfillmentLines, string, type Snapshot } from '../shopify/intake-policy';
import { fulfillmentPlanHash, parseFrozenFulfillmentPlan } from './fulfillment-plan';
import { PROMOTION_GIFT_SKU } from './promotion-resolver';
import { checkReview, reviewDraft, type ReviewDraft } from './review-policy';
import { omsApprovalBlockers, parseOmsIssues, type OmsIssue, type OmsStatus } from './oms';

export type ReviewAction = 'check' | 'approve' | 'ship' | 'reject';
export type ReviewResultKind = 'success' | 'blocked' | 'error' | null;
export type ReviewResult = {
  ok: boolean | null;
  action: ReviewAction | null;
  message: string;
  omsStatus: OmsStatus | null;
  blockers: string[];
  issues?: OmsIssue[];
  kind: ReviewResultKind;
  next: { label: string; href: string } | null;
  uncertain?: boolean;
  confirmedPaymentSourceHash?: string;
  paymentRecordedNeedsReload?: boolean;
};

export function emptyReviewResult(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    ok: null, action: null, message: '', omsStatus: null, blockers: [], kind: null, next: null,
    ...overrides,
  };
}

export class ReviewError extends Error {
  readonly blockers: string[];
  readonly kind: 'blocked' | 'error';
  constructor(message: string, extras?: { blockers?: string[]; kind?: 'blocked' | 'error' }) {
    super(message);
    this.name = 'ReviewError';
    this.blockers = extras?.blockers ?? [];
    this.kind = extras?.kind ?? 'error';
  }
}
export type ReviewCommand = { orderId: string; actorId: string; sourceHash: string;
  action: ReviewAction; draft?: ReviewDraft; sourceOnly?: boolean; pendingShipmentReview?: boolean; quickApprove?: boolean; reviewRevision?: string; reason?: string };

// The existing OMS writes one delivery address and carrier for a whole order and
// marks the entire order shipped when that shipment is shipped. Until group-level
// fulfillment/address and status are supported, never put Cat's Home into that queue.
const CATSHOME_DIRECT_VARIANTS = new Set(['68622234321273', '68622234354041']);
const CATSHOME_HQ_PRODUCT_ID = '3dfdef78-57e2-4753-9fb4-645393800c2d';

function catshomeDirectReviewIssue(snapshot: Snapshot, items: ReadonlyArray<{ productId: string }> = []): OmsIssue | null {
  const rows = sourceFulfillmentLines(snapshot);
  const targetRows = rows.filter(row => CATSHOME_DIRECT_VARIANTS.has(String(row.variant_id ?? '')));
  // Fallback for older snapshots whose IDs were not captured but the mapped
  // HQ product identity is known. Never infer identity from display titles.
  const mappedDirect = items.some(item => item.productId === CATSHOME_HQ_PRODUCT_ID);
  if (!targetRows.length && !mappedDirect) return null;
  const mixed = (targetRows.length > 0 && rows.length > targetRows.length)
    || (mappedDirect && items.some(item => item.productId !== CATSHOME_HQ_PRODUCT_ID));
  return {
    code: 'VENDOR_DIRECT_REVIEW_REQUIRED',
    severity: 'blocking',
    message: mixed
      ? '貓的娘家廠商直寄混單：請人工核對 Shopify 各配送分組及本島宅配地址，貓砂與其他品項分流處理。不可合併建立 HQ 一般出貨單或沿用超商、黑貓。'
      : '貓的娘家廠商直寄：款項入帳後人工核對 Shopify 本島宅配地址，由廠商直寄免運；不可建立 HQ 一般出貨單或倉庫揀貨。',
  };
}

const shippingNext = (label: string) => ({ label, href: '#oms-shipping' });
const paymentPendingNotes = [
  '等待 Shopify 付款完成',
  'Shopify 付款完成後訂單會回到待審核，需重新檢查並確認',
];
function approveSuccess(awaitingPayment: boolean): ReviewResult {
  return emptyReviewResult({
    ok: true, action: 'approve', message: '已確認訂單', omsStatus: 'READY',
    blockers: awaitingPayment ? [...paymentPendingNotes] : [], kind: 'success',
    next: shippingNext('前往運送資訊'),
  });
}

/** Shared order lock with intake: review cannot race an incoming Shopify update. */
export async function runReview(db: PrismaClient, command: ReviewCommand) {
  const quickApprove = command.quickApprove === true && command.action === 'approve' && command.sourceOnly === true;
  return db.$transaction(async tx => {
    const actor = await tx.user.findUnique({ where: { id: command.actorId } });
    if (!actor || !['admin', 'staff', 'inventory_reviewer'].includes(actor.role)) throw new ReviewError('需要有審核權限的 HQ 人員操作', { kind: 'error' });
    const key = await tx.order.findUnique({ where: { id: command.orderId } });
    if (!key?.externalStore || !key.externalOrderId || !key.omsStatus) throw new ReviewError('此訂單不適用 Shopify OMS', { kind: 'error' });
    // Lightweight test transactions do not implement raw SQL; production Prisma always does.
    const [sourceLock] = typeof tx.$queryRaw === 'function'
      ? await tx.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`shopify:${key.externalStore}:${key.externalOrderId}`}, 0)) AS acquired`
      : [{ acquired: true }];
    if (!sourceLock?.acquired) {
      throw new ReviewError('訂單正在處理，請稍後重新整理確認結果', { kind: 'blocked' });
    }
    const order = await tx.order.findUniqueOrThrow({
      where: { id: key.id },
      include: {
        shipments: true,
        items: {
          select: {
            productId: true,
            variantKey: true,
            supplierVendorIdSnapshot: true,
            supplierFurmosaShareBpsSnapshot: true,
          },
        },
      },
    });
    const adjustment = await tx.statusAuditLog.findFirst({ where: { entityType: 'hq_order_adjustment', entityId: order.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    let snapshot: Snapshot | null;
    try { snapshot = order.shopifySnapshot ? adjustedSnapshot(order.shopifySnapshot as Snapshot, adjustment) : null; }
    catch (error) { throw new ReviewError(error instanceof Error ? error.message : 'HQ 調整資料無效', { kind: 'blocked' }); }
    if (order.deletedAt) throw new ReviewError('訂單已從 HQ 刪除，請先還原後重新審核', { kind: 'error' });
    if (!snapshot || snapshotHash(snapshot) !== command.sourceHash) throw new ReviewError('訂單已更新，請重新整理後再審核', { kind: 'error' });
    if ((command.sourceOnly || command.action === 'reject') && order.archivedAt) throw new ReviewError('訂單已封存，請先還原後再審核', { kind: 'blocked' });
    // Check both the immutable source and effective review snapshot. HQ edits must
    // not silently remove the direct-shipment guard from the source order.
    const sourceDirectIssue = catshomeDirectReviewIssue(order.shopifySnapshot as Snapshot)
      ?? catshomeDirectReviewIssue(snapshot);
    if (sourceDirectIssue && (command.action === 'ship' || command.action === 'approve')) {
      throw new ReviewError(sourceDirectIssue.message, { blockers: [sourceDirectIssue.message], kind: 'blocked' });
    }
    const shipmentBase = `OMS-${order.id}`;
    const activeShipments = order.shipments.filter(s => s.status !== 'cancelled');
    const existingOmsShipment = activeShipments.find(
      s => s.shipmentNumber === shipmentBase || s.shipmentNumber.startsWith(`${shipmentBase}-R`),
    );
    const recoveringPending = Boolean(command.pendingShipmentReview && command.sourceOnly &&
      order.omsStatus === 'FULFILLMENT_PENDING' && order.status === 'confirmed' && !order.archivedAt &&
      (!order.omsReviewedAt || !order.omsReviewedById) && activeShipments.length === 1 &&
      activeShipments[0].status === 'pending' && (command.action === 'check' || command.action === 'approve'));
    const recoveryShipment = recoveringPending ? activeShipments[0] : null;
    if (command.pendingShipmentReview && !recoveringPending) throw new ReviewError('僅能重新核對審核紀錄缺失、尚未寄出的單一出貨單', { kind: 'blocked' });
    if (recoveryShipment && typeof tx.$queryRaw === 'function') {
      const rows = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM "Shipment" WHERE id = ${recoveryShipment.id} FOR UPDATE`;
      if (rows[0]?.status !== 'pending') throw new ReviewError('出貨狀態已變更，請重新整理', { kind: 'blocked' });
    }
    if (
      !recoveringPending && existingOmsShipment &&
      order.omsStatus === 'FULFILLMENT_PENDING' &&
      (command.action === 'ship' || command.action === 'approve')
    ) {
      return emptyReviewResult({
        ok: true,
        action: 'ship',
        message: '訂單已確認並已有出貨單',
        omsStatus: 'FULFILLMENT_PENDING',
        kind: 'success',
        next: { label: '查看待出貨單', href: `/shipments?s=${encodeURIComponent(existingOmsShipment.id)}` },
      });
    }
    if (quickApprove && activeShipments.length) throw new ReviewError('已有出貨單，請至出貨區處理', { kind: 'blocked' });
    if (!recoveringPending && (!['NEW', 'REVIEW', 'READY'].includes(order.omsStatus ?? '') ||
      ['cancelled', 'packed', 'shipped', 'delivered', 'completed'].includes(order.status) || activeShipments.length)) {
      throw new ReviewError('訂單已取消或已進入出貨流程，不能變更審核', { kind: 'error' });
    }
    // Conflicting same-version payload must be reconciled at source, not cleared by a reviewer.
    if (parseOmsIssues(order.omsIssueFlags)?.some(i => i.code === 'SOURCE_VERSION_UNKNOWN')) throw new ReviewError('來源版本不明或衝突，需先重新同步 Shopify', { kind: 'error' });
    if (command.action === 'reject') {
      const reason = command.reason?.trim();
      if (!reason || reason.length > 500) throw new ReviewError('請選擇不通過原因，最多 500 字', { kind: 'blocked' });
      await tx.order.update({ where: { id: order.id }, data: { omsStatus: 'REVIEW', status: 'pending_review', omsReviewedAt: null, omsReviewedById: null, omsCheckedAt: null } });
      await tx.statusAuditLog.create({ data: { entityType: 'oms_review_decision', entityId: order.id,
        previousStatus: order.omsStatus, newStatus: 'REVIEW', actorType: 'user', actorId: actor.id,
        metadataJson: JSON.stringify({ action: 'reject', sourceHash: command.sourceHash, reason }) } });
      return emptyReviewResult({ ok: true, action: 'reject', message: '已記錄不通過原因，可修改後重新送審', omsStatus: 'REVIEW', kind: 'success' });
    }
    let audit = await tx.statusAuditLog.findFirst({ where: { entityType: 'oms_review', entityId: order.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    if (quickApprove && command.reviewRevision !== undefined && command.reviewRevision !== (audit?.id ?? '')) throw new ReviewError('審核資料已修改，請重新整理後再通過', { kind: 'blocked' });
    let saved: Record<string, unknown> = {};
    try { saved = JSON.parse(audit?.metadataJson ?? '{}'); } catch { /* fail closed below */ }
    // A checked HQ correction is authoritative for fulfillment only while it belongs
    // to the current source revision and review policy. A later Shopify revision
    // must not inherit the previous pickup/home address or delivery choice.
    const currentSavedSourceReview = saved.schemaVersion === 1 &&
      saved.sourceHash === command.sourceHash && saved.reviewMode === SOURCE_REVIEW_VERSION;
    const preferSourceMethod = quickApprove && !currentSavedSourceReview;
    let draft = command.action === 'check' ? reviewDraft(command.draft) : reviewDraft(saved.draft);
    if (command.sourceOnly) {
      const override = quickApprove ? reviewDraft(currentSavedSourceReview ? saved.draft : undefined) : command.action === 'check' ? reviewDraft(command.draft) : reviewDraft(saved.draft);
      draft = mergeShopifyFulfillmentDraft(shopifySourceDraft(snapshot), override, { preferSourceMethod });
      if (!quickApprove && command.action !== 'check' && saved.reviewMode !== SOURCE_REVIEW_VERSION) throw new ReviewError('審核規則已更新，請先儲存並檢查', { kind: 'blocked' });
    }
    if (!quickApprove && command.action !== 'check' && saved.sourceHash !== command.sourceHash) throw new ReviewError('請先儲存並檢查目前版本', { kind: 'blocked' });
    if (command.action !== 'check' && !command.sourceOnly &&
      JSON.stringify(reviewDraft(command.draft)) !== JSON.stringify(draft)) {
      throw new ReviewError('表單內容已修改，請先儲存並檢查', { kind: 'blocked' });
    }
    if (command.action === 'ship') {
      if (order.omsStatus !== 'READY' || !order.omsReviewedAt || !order.omsReviewedById) throw new ReviewError('需要先由人員確認訂單');
      // Serializes new OMS reservations; legacy fulfillment still requires its own final stock check.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'oms:stock-allocation'}, 0))`;
    }
    const draftIds = draft.lines.map(l => l.productId).filter(Boolean);
    const products = await tx.product.findMany({
      where: command.sourceOnly ? { status: 'active' } : { OR: [
        ...(draftIds.length ? [{ id: { in: draftIds } }] : []),
        { sku: PROMOTION_GIFT_SKU }, { sourceSku: PROMOTION_GIFT_SKU },
      ] },
      include: {
        inventoryBalances: { include: { warehouse: true } },
        priceTiers: { select: {
          id: true, weightGrams: true, unit: true, unitQty: true, price: true, cost: true,
          notes: true, sku: true, shopifyVariantId: true, shopifySku: true, status: true,
          defaultWholesaleUnitPrice: true, defaultConsignmentCommissionMode: true,
          defaultConsignmentCommissionValue: true,
        } },
        vendor: {
          select: { id: true, supplierConsignmentEnabled: true, furmosaShareBps: true },
        },
      },
    });
    if (command.sourceOnly) {
      const sourceWithProducts = shopifySourceDraft(
        snapshot,
        products.map(p => ({ ...p, available: null })),
        draft.duplicateConfirmed,
      );
      draft = mergeShopifyFulfillmentDraft(sourceWithProducts, draft, { preferSourceMethod });

      if (command.action !== 'check' && !quickApprove) {
        const submitted = mergeShopifyFulfillmentDraft(
          sourceWithProducts,
          reviewDraft(command.draft),
        );
        const pickEditable = (value: ReturnType<typeof reviewDraft>) => ({
          method: value.method,
          temperature: value.temperature,
          recipient: value.recipient,
          phone: value.phone,
          address: value.address,
          storeId: value.storeId,
          storeName: value.storeName,
          duplicateConfirmed: value.duplicateConfirmed,
        });
        if (JSON.stringify(pickEditable(submitted)) !== JSON.stringify(pickEditable(draft))) {
          throw new ReviewError('表單內容已修改，請先儲存並檢查', { kind: 'blocked' });
        }
      }
    }
    const reservations = await tx.shipmentItem.findMany({ where: {
      productId: { in: products.map(p => p.id) }, shipment: { status: { in: ['pending', 'packed'] }, OR: [{ orderId: null }, { orderId: { not: order.id } }] },
    } });
    const reserved = new Map<string, number>();
    for (const line of reservations) {
      const product = products.find(p => p.id === line.productId)!;
      let amount = line.quantity;
      if (['staple_food', 'treats', 'freeze_dried', 'health'].includes(product.category)) {
        try { amount = bulkConsumption(product, line); } catch { amount = Infinity; }
      }
      reserved.set(line.productId, (reserved.get(line.productId) ?? 0) + amount);
    }
    const contact = string(snapshot.order.email) || string(snapshot.order.phone) || string(record(snapshot.order.shipping_address).phone);
    const duplicate = contact ? await tx.order.findFirst({ where: {
      id: { not: order.id }, externalStore: order.externalStore, total: order.total,
      orderedAt: { gte: new Date(order.orderedAt.getTime() - 86400000), lte: new Date(order.orderedAt.getTime() + 86400000) },
      OR: [ { shopifySnapshot: { path: ['order', 'email'], equals: contact } },
        { shopifySnapshot: { path: ['order', 'phone'], equals: contact } },
        { shopifySnapshot: { path: ['order', 'shipping_address', 'phone'], equals: contact } } ],
    }, select: { id: true } }) : null;
    const result = checkReview(snapshot, draft, products.map(p => ({ ...p,
      hqBulk: ['staple_food', 'treats', 'freeze_dried', 'health'].includes(p.category),
      available: ['staple_food', 'treats', 'freeze_dried', 'health'].includes(p.category)
        ? (() => { const balance = p.inventoryBalances.find(b => b.warehouse.code === 'WH-MAIN'); return balance?.unit && balance.lastCountedAt ? balance.quantity - (reserved.get(p.id) ?? 0) : null; })()
        : p.inventoryBalances.length ? p.inventoryBalances.reduce((n, b) => n + b.quantity, 0) - (reserved.get(p.id) ?? 0) : null,
    })), Boolean(duplicate));
    if (command.sourceOnly) {
      // Shopify orders enter the pick queue even before HQ inventory is counted.
      // Stock remains an advisory for the warehouse, never a reason to lose a confirmed order.
      result.issues = [...checkShopifySource(snapshot, Boolean(duplicate), draft.duplicateConfirmed, draft), ...result.plan.issues.filter(issue => issue.code === 'PRODUCT_UNMAPPED' || issue.code === 'ORDER_CHANGED')];
    }
    const directIssue = sourceDirectIssue ?? catshomeDirectReviewIssue(snapshot, result.items);
    if (directIssue) {
      if (command.action === 'ship' || command.action === 'approve') {
        throw new ReviewError(directIssue.message, { blockers: [directIssue.message], kind: 'blocked' });
      }
      result.issues.push(directIssue);
    }
    if (recoveryShipment) {
      const pendingItems = await tx.shipmentItem.findMany({ where: { shipmentId: recoveryShipment.id } });
      const signature = (lines: Array<{ productId: string; quantity: number; weightGrams?: number | null; variantKey?: string | null }>) => {
        const totals = new Map<string, number>();
        for (const line of lines) {
          const key = JSON.stringify([line.productId, line.weightGrams ?? null, line.variantKey ?? null]);
          totals.set(key, (totals.get(key) ?? 0) + Number(line.quantity));
        }
        return JSON.stringify([...totals].sort(([a], [b]) => a.localeCompare(b)));
      };
      if (signature(result.items) !== signature(pendingItems) ||
          (recoveryShipment.recipientName ?? '').trim() !== draft.recipient.trim() ||
          (recoveryShipment.recipientPhone ?? '').trim() !== draft.phone.trim() ||
          (recoveryShipment.recipientAddress ?? '').trim() !== draft.address.trim()) {
        throw new ReviewError('既有出貨品項、規格、數量或收件資料與重新檢查結果不同，請先核對出貨單', { kind: 'blocked' });
      }
      if (command.action === 'approve' && (saved.pendingShipmentReview !== true || saved.shipmentId !== recoveryShipment.id)) {
        throw new ReviewError('請先重新檢查這張既有出貨單', { kind: 'blocked' });
      }
    }
    const now = new Date();
    if (quickApprove) {
      const blockers = omsApprovalBlockers({ omsStatus: 'REVIEW', issues: result.issues, checkedAt: now,
        checkedSourceUpdatedAt: order.shopifySourceUpdatedAt, sourceUpdatedAt: order.shopifySourceUpdatedAt,
        actorId: actor.id, actorCanReview: true, cancelled: Boolean(snapshot.order.cancelled_at) }, 'ship');
      if (blockers.length) throw new ReviewError(blockers[0], { blockers, kind: 'blocked' });
    }
    if (command.action === 'check' || quickApprove) {
      await tx.order.update({ where: { id: order.id }, data: { omsStatus: recoveringPending ? 'FULFILLMENT_PENDING' : 'REVIEW',
        omsIssueFlags: result.issues as Prisma.InputJsonValue, omsCheckedAt: now,
        omsCheckedSourceUpdatedAt: order.shopifySourceUpdatedAt, omsReviewedAt: null, omsReviewedById: null } });
      audit = await tx.statusAuditLog.create({ data: { entityType: 'oms_review', entityId: order.id,
        previousStatus: order.omsStatus, newStatus: 'REVIEW', actorType: 'user', actorId: actor.id,
        metadataJson: JSON.stringify({ schemaVersion: 1, sourceHash: command.sourceHash, beforeDraft: saved.draft ?? shopifySourceDraft(snapshot), draft,
          ...(recoveryShipment ? { pendingShipmentReview: true, shipmentId: recoveryShipment.id } : {}),
          reviewMode: command.sourceOnly ? SOURCE_REVIEW_VERSION : undefined,
          planVersion: result.plan.planVersion, rulesVersion: result.plan.rulesVersion,
          fulfillmentPlan: result.plan.frozen }) } });
      const blocking = result.issues.filter(issue => issue.severity === 'blocking').map(issue => issue.message);
      if (!quickApprove) return emptyReviewResult({
        ok: blocking.length === 0, action: 'check', omsStatus: 'REVIEW',
        message: blocking.length ? '已儲存，請處理上方列出的問題後重新檢查' : '檢查通過，可以確認訂單',
        issues: result.issues, blockers: blocking, kind: blocking.length ? 'blocked' : 'success',
      });
    }
    const savedPlan = parseFrozenFulfillmentPlan(saved.fulfillmentPlan);
    if (!command.sourceOnly && (!savedPlan || fulfillmentPlanHash(savedPlan) !== result.plan.frozenHash || savedPlan.sourceHash !== command.sourceHash)) {
      throw new ReviewError('出貨計畫已變更或不完整，請重新檢查', { kind: 'error' });
    }
    if (!command.sourceOnly && command.action === 'approve' && order.omsStatus === 'READY' && order.omsReviewedAt && order.omsReviewedById) {
      return approveSuccess(result.issues.some(issue => issue.code === 'PAYMENT_PENDING'));
    }
    const createsShipment = command.action === 'ship' || (command.action === 'approve' && command.sourceOnly);
    const blockers = omsApprovalBlockers({ omsStatus: command.action === 'ship' || recoveringPending || quickApprove ? 'REVIEW' : order.omsStatus,
      issues: result.issues, checkedAt: quickApprove ? now : order.omsCheckedAt, checkedSourceUpdatedAt: quickApprove ? order.shopifySourceUpdatedAt : order.omsCheckedSourceUpdatedAt,
      sourceUpdatedAt: order.shopifySourceUpdatedAt, actorId: actor.id, actorCanReview: true, cancelled: Boolean(snapshot.order.cancelled_at) },
      createsShipment ? 'ship' : 'review');
    if (blockers.length) throw new ReviewError(blockers[0] ?? '無法完成審核', { blockers, kind: 'blocked' });
    const awaitingPayment = result.issues.some(issue => issue.code === 'PAYMENT_PENDING');

    if (recoveryShipment) {
      await tx.order.update({ where: { id: order.id }, data: {
        omsReviewedAt: now, omsReviewedById: actor.id,
        omsIssueFlags: result.issues as Prisma.InputJsonValue, omsCheckedAt: now,
      } });
      await tx.statusAuditLog.create({ data: { entityType: 'order', entityId: order.id,
        previousStatus: order.omsStatus, newStatus: 'FULFILLMENT_PENDING', actorType: 'user', actorId: actor.id,
        metadataJson: JSON.stringify({ action: 'reapprove_pending_shipment', sourceHash: command.sourceHash,
          reviewAuditId: audit!.id, shipmentId: recoveryShipment.id }) } });
      return emptyReviewResult({ ok: true, action: 'approve', message: '已重新確認既有出貨單，可以回到出貨列表標記寄出',
        omsStatus: 'FULFILLMENT_PENDING', kind: 'success',
        next: { label: '查看待出貨單', href: `/shipments?s=${encodeURIComponent(recoveryShipment.id)}` } });
    }

    if (quickApprove && createsShipment) {
      await tx.order.update({ where: { id: order.id }, data: {
        omsStatus: 'READY', status: 'confirmed', omsReviewedAt: now, omsReviewedById: actor.id,
      } });
    }
    let shipment: { id: string } | null = null;
    if (!createsShipment) {
      await tx.order.update({ where: { id: order.id }, data: { omsStatus: 'READY', ...(quickApprove ? { status: 'confirmed' } : {}), omsReviewedAt: now,
        omsReviewedById: actor.id, omsIssueFlags: result.issues as Prisma.InputJsonValue, omsCheckedAt: now } });
    } else {
      const originalSupplierSnapshots = new Map(
        (order.items ?? []).map((item) => [
          `${item.productId}:${item.variantKey ?? ''}`,
          {
            supplierVendorIdSnapshot: item.supplierVendorIdSnapshot,
            supplierFurmosaShareBpsSnapshot: item.supplierFurmosaShareBpsSnapshot,
          },
        ]),
      );
      await tx.orderItem.deleteMany({ where: { orderId: order.id } });
      await tx.orderItem.createMany({
        data: result.items.map(({ notes: _notes, ...item }) => {
          const original = originalSupplierSnapshots.get(
            `${item.productId}:${item.variantKey ?? ''}`,
          );
          return {
            ...item,
            ...(original ?? {}),
            orderId: order.id,
          };
        }),
      });
      // Cancelled shipments remain immutable history. A new task gets a new identity.
      const usedNumbers = new Set(order.shipments.map(s => s.shipmentNumber));
      let shipmentNumber = shipmentBase;
      let revision = 2;
      while (usedNumbers.has(shipmentNumber)) shipmentNumber = `${shipmentBase}-R${revision++}`;
      shipment = await tx.shipment.create({ select: { id: true }, data: { shipmentNumber, type: 'customer_order', status: 'pending', orderId: order.id,
        recipientName: draft.recipient, recipientPhone: draft.phone, recipientAddress: draft.address,
        carrier: draft.method === 'convenience' ? '7-11' : draft.method === 'home' ? '黑貓' : shopifyShippingLabel(snapshot),
        notes: [
          `HQ 內部待出貨單，尚未傳送物流供應商。溫層：${draft.temperature || '依 Shopify 配送設定'}；門市：${draft.storeId} ${draft.storeName}`,
          ...result.items.flatMap(item => item.notes?.trim() ? [`揀貨：${item.productName} ×${item.quantity}｜${item.notes.trim()}`] : []),
        ].join('\n'),
        items: { create: result.items.map(({ productId, productName, sku, quantity, weightGrams, unit, variantKey, notes }) => (
          { productId, productName, sku, quantity, weightGrams, unit, variantKey, notes })) } } });
      await tx.order.update({ where: { id: order.id }, data: { omsStatus: 'FULFILLMENT_PENDING', status: 'confirmed',
        omsReviewedAt: quickApprove ? now : order.omsReviewedAt ?? now,
        omsReviewedById: quickApprove ? actor.id : order.omsReviewedById ?? actor.id,
        shippingMethod: draft.method, shippingAddress: draft.address, cvsBrand: draft.method === 'convenience' ? '7-11' : null,
        cvsStoreId: draft.storeId || null, cvsStoreName: draft.storeName || null } });
    }
    await tx.statusAuditLog.create({ data: { entityType: quickApprove ? 'oms_review_decision' : 'order', entityId: order.id, previousStatus: order.omsStatus,
      newStatus: createsShipment ? 'FULFILLMENT_PENDING' : 'READY', actorType: 'user', actorId: actor.id,
      metadataJson: JSON.stringify({ action: quickApprove ? 'quick_approve' : command.action, sourceHash: command.sourceHash, reviewAuditId: audit!.id }) } });
    if (!createsShipment) {
      return approveSuccess(awaitingPayment);
    }
    return emptyReviewResult({
      ok: true, action: 'ship', message: '已進待出貨',
      omsStatus: 'FULFILLMENT_PENDING', kind: 'success',
      next: shipment ? { label: '查看待出貨單', href: `/shipments?s=${encodeURIComponent(shipment.id)}` } : shippingNext('查看出貨單'),
    });
  }, { maxWait: 2000, timeout: 20000 });
}
