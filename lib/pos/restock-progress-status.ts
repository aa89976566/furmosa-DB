import { restockStatusLabelForMerchant } from '../restock-request/constants.ts';

/** The status shown on the actual POS restock progress list. */
export function posRestockProgressStatusLabel(status: string, shipmentStatus?: string | null): string {
  switch (shipmentStatus) {
    case 'pending': return '等待備貨';
    case 'packed': return '已備妥';
    case 'shipped': return '運送中';
    case 'delivered': return '待確認收貨';
    case 'received': return '已收貨';
    case 'cancelled': return '已取消';
    default: return restockStatusLabelForMerchant(status);
  }
}
