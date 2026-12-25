import { prisma } from '@/lib/prisma';
import { shippingFeeTypeLabel } from '@/lib/labels';
import {
  describeJibaShippingCharge,
  isJibaPaymentReviewHold,
} from '@/lib/campaigns/jiba-two-piece/payment';

export type JibaChargeSource = {
  paymentStatus: string | null;
  collectedDataJson: string | null;
};

export type ShipmentFulfillmentFeeView = {
  isJiba: boolean;
  fulfillmentFeeLabel: string | null;
  paymentReviewHold: boolean;
};

export async function loadJibaChargeSourcesByOrderIds(
  orderIds: Array<string | null | undefined>,
): Promise<Map<string, JibaChargeSource>> {
  const ids = [...new Set(orderIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();

  const apps = await prisma.campaignApplication.findMany({
    where: { orderId: { in: ids } },
    select: {
      orderId: true,
      paymentStatus: true,
      conversationSession: { select: { collectedDataJson: true } },
    },
  });

  return new Map(
    apps
      .filter((app): app is typeof app & { orderId: string } => Boolean(app.orderId))
      .map((app) => [
        app.orderId,
        {
          paymentStatus: app.paymentStatus,
          collectedDataJson: app.conversationSession?.collectedDataJson ?? null,
        },
      ]),
  );
}

export function resolveShipmentFulfillmentFee(input: {
  orderStatus?: string | null;
  shippingFeeType?: string | null;
  orderSource?: string | null;
  shippingFee?: number | null;
  jiba?: JibaChargeSource | null;
}): ShipmentFulfillmentFeeView {
  if (input.jiba) {
    const charge = describeJibaShippingCharge({
      paymentStatus: input.jiba.paymentStatus,
      collected: input.jiba.collectedDataJson,
    });
    return {
      isJiba: true,
      fulfillmentFeeLabel: charge.label,
      paymentReviewHold: isJibaPaymentReviewHold({
        status: input.orderStatus,
        paymentStatus: input.jiba.paymentStatus,
        collected: input.jiba.collectedDataJson,
        isJiba: true,
      }),
    };
  }

  // Shopify checkout is authoritative; legacy fee type may still be unpaid even at NT$0.
  const checkoutFee = input.shippingFee;
  const shopifyLabel = input.orderSource === 'shopify' && typeof checkoutFee === 'number' && Number.isFinite(checkoutFee) && checkoutFee >= 0
    ? (checkoutFee === 0 ? '免運' : `運費 NT$${checkoutFee}`)
    : null;
  return {
    isJiba: false,
    fulfillmentFeeLabel: shopifyLabel ?? (input.shippingFeeType
      ? (shippingFeeTypeLabel[input.shippingFeeType] ?? input.shippingFeeType)
      : null),
    paymentReviewHold: isJibaPaymentReviewHold({ status: input.orderStatus }),
  };
}
