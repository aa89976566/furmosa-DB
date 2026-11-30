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

export async function notifyRefillPaid(refillOrderId: string) {
  const order = await prisma.refillOrder.findUnique({
    where: { id: refillOrderId },
    include: {
      customer: { select: { lineUserId: true } },
      merchant: { select: { name: true } },
      appointment: { select: { startsAt: true, petName: true } },
    },
  });
  if (!order?.customer.lineUserId) return;

  const pet = order.petName ?? order.appointment?.petName ?? '毛孩';
  const date = order.appointment
    ? `${formatLocalDate(order.appointment.startsAt)} ${formatLocalTime(order.appointment.startsAt)}`
    : null;
  const isFirstJar = order.orderType === 'first' || order.deliveryMode === 'first';
  const text = [
    '付款完成啦',
    `${pet} 的換罐已經預約好`,
    '',
    date ? `${order.merchant.name}｜${date}` : order.merchant.name,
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

  const canRegister = Boolean(order.paidAt && !order.newContainerSerial);
  const registrationUrl = canRegister ? refillProgressUrl(order.id) : null;
  if (pointsAwarded) {
    const balance = await getPointsBalance(prisma, order.customer.id);
    lines.push(`這次 +1 點，目前有 ${balance} 點`);
  }

  if (canRegister) {
    lines.push(registrationUrl
      ? '請開啟這筆訂單，輸入新罐底部的 8 位序號。'
      : '請從 LINE 的付款通知開啟原單，再登錄新罐。');
  }
  lines.push('', '下次要換罐，直接打「我要換罐」就好');

  const result = await pushLineMessages(
    order.customer.lineUserId,
    [{
      type: 'text',
      text: lines.join('\n'),
      ...(registrationUrl ? {
        quickReply: { items: [{ type: 'action', action: { type: 'uri', label: '登錄新罐', uri: registrationUrl } }] },
      } : {}),
    }],
    { expand: false },
  );
  if (!result.ok) throw new Error(result.error);
}
