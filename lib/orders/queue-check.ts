import { isOmsShipmentActionable } from './oms';

export function needsShipmentCheck(row: {
  paymentReviewHold?: boolean;
  inventoryWarnings?: string[];
  order: { paymentStatus: string; omsStatus: string | null } | null;
}) {
  if (row.paymentReviewHold || row.inventoryWarnings?.length) return true;
  if (!row.order) return true;
  const { paymentStatus, omsStatus } = row.order;
  return (
    !['paid', 'cod'].includes(paymentStatus) || !!(omsStatus && !isOmsShipmentActionable(omsStatus))
  );
}
