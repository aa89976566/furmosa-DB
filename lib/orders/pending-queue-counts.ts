import { operationalOrderWhere } from '@/lib/orders/test-visibility';
import { getShipmentQueueCounts } from '@/lib/hot-path-reads';
import { SHIPMENT_QUEUE_HIDDEN_ORDER_STATUSES } from '@/lib/campaigns/jiba-two-piece/payment';

export function pendingQueueCounts(){
  return getShipmentQueueCounts({
      status: { in: ['pending', 'packed'] },
      OR: [
        { orderId: null },
        { order: { ...operationalOrderWhere, status: { notIn: [...SHIPMENT_QUEUE_HIDDEN_ORDER_STATUSES] } } },
      ],
    });
}
