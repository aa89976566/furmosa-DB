import type { Prisma, RefillOrder } from '@prisma/client';
import { amountsAfterExtraTopup, REFILL_PRICES } from '@/lib/refill/constants';

export function canApplyRefillTopup(order: Pick<RefillOrder,
  'status' | 'orderType' | 'deliveryMode' | 'paidAt' | 'baseAmount' | 'totalAmount' | 'extraAmount'>) {
  return order.status === 'awaiting_extra_payment' &&
    order.orderType === 'exchange' && order.deliveryMode === 'exchange' &&
    Boolean(order.paidAt) && order.baseAmount === REFILL_PRICES.exchange &&
    order.totalAmount === REFILL_PRICES.exchange && order.extraAmount === 0;
}

export async function applyRefillTopup(
  tx: Prisma.TransactionClient,
  order: Pick<RefillOrder, 'id' | 'customerId' | 'baseAmount' | 'oldContainerSerial' | 'missingContainerNote'>,
) {
  await tx.refillOrder.update({
    where: { id: order.id },
    data: {
      status: 'paid_waiting_return',
      deliveryMode: 'first',
      ...amountsAfterExtraTopup(order.baseAmount),
      missingContainerNote: order.missingContainerNote
        ? `${order.missingContainerNote}；已補差額`
        : '已補差額 NT$30',
    },
  });
  if (order.oldContainerSerial) {
    await tx.jarCode.updateMany({
      where: {
        code: order.oldContainerSerial,
        redeemedByCustomerId: order.customerId,
        lockedByRefillOrderId: order.id,
        status: { in: ['used', 'issued'] },
      },
      data: { lockedByRefillOrderId: null },
    });
  }
}
