import { REFILL_PRICES, type PaymentPurpose } from '@/lib/refill/constants';
import { prisma } from '@/lib/prisma';
import { pushLineMessages } from '@/lib/line/push';
import { formatLocalDate, formatLocalTime } from '@/lib/booking/availability';
import { getPointsBalance } from '@/lib/jar-exchange/points';
import { getLiffUrlIfConfigured } from '@/lib/line/liff-config';
import type { LinePushMessage } from '@/lib/line/push';

function refillProgressUrl(orderId: string): string | null {
  const baseUrl = getLiffUrlIfConfigured('refill');
  if (!baseUrl) return null;
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}orderId=${encodeURIComponent(orderId)}&paid=1`;
}

export async function notifyRefillPaid(refillOrderId: string, purpose: PaymentPurpose = 'refill') {
  const order = await prisma.refillOrder.findUnique({
    where: { id: refillOrderId },
    include: {
      customer: { select: { lineUserId: true } },
      merchant: { select: { name: true } },
      appointment: { select: { startsAt: true, petName: true } },
    },
  });
  // Read current state on every attempt. Do not send an obsolete pickup
  // instruction if the customer has since paid the difference or collected.
  if (!order?.customer.lineUserId || !order.paidAt || order.status !== 'paid_waiting_return') return;
  const topup = purpose === 'extra_topup';
  if (topup) {
    if (order.orderType !== 'exchange' || order.deliveryMode !== 'first' ||
        order.baseAmount !== REFILL_PRICES.exchange || order.extraAmount !== REFILL_PRICES.extraTopup ||
        order.totalAmount !== order.baseAmount + order.extraAmount) return;
  } else if (order.extraAmount || order.orderType !== order.deliveryMode) return;

  const pet = order.petName ?? order.appointment?.petName ?? '毛孩';
  const pickup = order.appointment
    ? `${order.merchant.name}｜${formatLocalDate(order.appointment.startsAt)} ${formatLocalTime(order.appointment.startsAt)}`
    : `${order.merchant.name}｜等店家通知即可領取`;
  const isFirstJar = order.orderType === 'first' || order.deliveryMode === 'first';
  const text = topup ? [
    `已補差額 NT$${order.extraAmount}，合計已付 NT$${order.totalAmount}。`,
    `這次不用帶空罐，請到${order.merchant.name}出示預購畫面領取。`,
  ].join('\n') : [
    '付款完成啦',
    `${pet} 的換罐已經預約好`,
    '',
    pickup,
    isFirstJar
      ? '這次是首罐 NT$129，不用帶空罐'
      : '這次是續罐 NT$99，記得帶空罐到店裡',
    '',
    '到店後給店員看這則訊息就可以',
  ].join('\n');

  const progressUrl = refillProgressUrl(order.id);
  const message: LinePushMessage = {
    type: 'text',
    text,
    ...(progressUrl
      ? {
          quickReply: {
            items: [
              {
                type: 'action',
                action: { type: 'uri', label: '查看換罐進度', uri: progressUrl },
              },
            ],
          },
        }
      : {}),
  };

  const result = await pushLineMessages(order.customer.lineUserId, [message], { expand: false });
  if (!result.ok) throw new Error(result.error);
}

export async function notifyRefillCompleted(refillOrderId: string, pointsAwarded: boolean) {
  const order = await prisma.refillOrder.findUnique({
    where: { id: refillOrderId },
    include: {
      customer: { select: { id: true, lineUserId: true } },
      merchant: { select: { name: true } },
    },
  });
  if (!order?.customer.lineUserId) return;

  const pet = order.petName ?? '毛孩';
  const lines = [
    '換罐完成 🎉',
    `${pet} 的新罐已經領到`,
    '',
    `領取店家｜${order.merchant.name}`,
  ];

  if (pointsAwarded) {
    const balance = await getPointsBalance(prisma, order.customer.id);
    lines.push(`這次 +1 點，目前有 ${balance} 點`);
  } else {
    lines.push('拿到新罐後，把罐底 8 位數字傳給我就會自動入點');
  }

  lines.push('', '下次要換罐，直接打「我要換罐」就好');

  const result = await pushLineMessages(
    order.customer.lineUserId,
    [{ type: 'text', text: lines.join('\n') }],
    { expand: false },
  );
  if (!result.ok) throw new Error(result.error);
}
