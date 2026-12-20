import type { Prisma } from '@prisma/client';
import { notifyShipmentSentLine, type ShipmentLineNotificationResult } from '@/lib/shipment-line-notification';

type AuditDb = Pick<Prisma.TransactionClient, 'statusAuditLog'>;
const entityType = 'line_shop_dispatch';

/** Enter once per original order, even after dispatch is undone, retried or
 * another shipment is created. The claim rolls back together with dispatch. */
export async function claimShopShipmentNotice(tx: AuditDb, orderId: string, shipmentId: string) {
  const claim = await tx.statusAuditLog.createMany({
    data: [{
      id: `${entityType}:${orderId}:claim`, entityType, entityId: orderId,
      actorType: 'system', newStatus: 'pending', metadataJson: JSON.stringify({ shipmentId }),
    }],
    skipDuplicates: true,
  });
  return claim.count === 1;
}

function outcome(result: ShipmentLineNotificationResult) {
  switch (result.status) {
    case 'sent': return { status: 'sent', reason: 'LINE 已接受通知' };
    case 'unbound': return { status: 'unbound', reason: '無法確認原下單的 LINE 帳號' };
    case 'skipped': return { status: 'skipped', reason: result.reason === '外部副作用已停用'
      ? '此環境未啟用對外通知' : 'LINE 通知未設定' };
    case 'failed': {
      // The response body can contain personal data. Retain the HTTP code only.
      const code = /^LINE Push API 失敗 \((\d{3})\)/.exec(result.error)?.[1];
      return { status: 'failed', reason: code ? `LINE 拒絕通知（HTTP ${code}）`
        : result.error === 'LINE User ID 格式不正確' ? '原下單 LINE 帳號格式有誤' : '無法確認 LINE 是否收到通知' };
    }
  }
}

/** Called by the claim winner after commit. Never substitute a current customer
 * binding for the original purchaser, or send a second push on an unknown result. */
export async function sendClaimedShopShipmentNotice(
  db: AuditDb & Pick<Prisma.TransactionClient, 'shipment'>, orderId: string, shipmentId: string,
  notify = notifyShipmentSentLine,
) {
  let result;
  try {
    const shipment = await db.shipment.findUnique({
      where: { id: shipmentId, orderId, type: 'customer_order', status: 'shipped' },
      select: {
        shipmentNumber: true, carrier: true, trackingNumber: true,
        order: { select: {
          orderNumber: true, source: true, externalStore: true, paymentStatus: true, status: true,
          deletedAt: true, archivedAt: true, lineShopPayment: { select: { lineUserId: true } },
        } },
      },
    });
    const order = shipment?.order;
    if (!shipment || !order || order.source !== 'line' || order.externalStore !== 'line-chat' ||
        order.status !== 'shipped' || order.paymentStatus !== 'paid' || order.deletedAt || order.archivedAt) {
      result = { status: 'skipped', reason: '訂單或出貨狀態已變更，請核對' };
    } else if (!order.lineShopPayment?.lineUserId?.trim()) {
      result = outcome({ status: 'unbound' });
    } else {
      result = outcome(await notify({
        lineShop: true,
        shipmentNumber: shipment.shipmentNumber, orderNumber: order.orderNumber,
        lineUserId: order.lineShopPayment.lineUserId, carrier: shipment.carrier,
        trackingNumber: shipment.trackingNumber,
      }));
    }
  } catch {
    result = { status: 'failed', reason: '無法確認發送結果，請人工核對' };
  }

  try {
    await db.statusAuditLog.create({ data: {
      id: `${entityType}:${orderId}:result`, entityType, entityId: orderId,
      actorType: 'system', previousStatus: 'pending', newStatus: result.status,
      metadataJson: JSON.stringify({ shipmentId, reason: result.reason }),
    } });
  } catch {
    // The durable claim stays visible to staff as unconfirmed.
    console.warn('[shipment/line-notification] result not recorded', { shipmentId });
  }
}

export async function shopShipmentNoticeLabel(db: AuditDb, orderId: string) {
  try {
    const entry = await db.statusAuditLog.findFirst({
      where: { entityType, entityId: orderId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { newStatus: true, metadataJson: true },
    });
    if (!entry) return '尚無通知紀錄';
    if (entry.newStatus === 'pending') return '發送結果待確認，請勿重送';
    if (entry.newStatus === 'sent') return 'LINE 已接受通知';
    const reason = JSON.parse(entry.metadataJson ?? '{}').reason;
    return (entry.newStatus === 'failed' ? '發送失敗' : '未發送') + (reason ? ' · ' + reason : '');
  } catch {
    return '暫時無法查詢通知紀錄';
  }
}
