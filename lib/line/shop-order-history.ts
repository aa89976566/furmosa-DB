import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { LineQuickReplyItem, LineReplyMessage } from './reply';

const pageSize = 3;
const orderFields = {
  orderNumber: true, total: true, status: true, paymentStatus: true, fulfillmentStatus: true,
  orderedAt: true, note: true,
  shipments: {
    where: { type: 'customer_order', status: { not: 'cancelled' } },
    select: { status: true, carrier: true, trackingNumber: true },
    take: 2,
  },
} satisfies Prisma.OrderSelect;
type HistoryOrder = Prisma.OrderGetPayload<{ select: typeof orderFields }>;

function button(label: string, query = ''): LineQuickReplyItem {
  return { type: 'action', action: { type: 'postback', label, data: 'jd=fm_line_orders' + query } };
}
const support = button('聯繫客服', '&help=1');

function reply(text: string, ...items: LineQuickReplyItem[]): LineReplyMessage[] {
  return [{ type: 'text', text, quickReply: { items } }];
}

function progress(order: HistoryOrder) {
  // A cancelled shipment also sets fulfillmentStatus=returned. Financial and
  // cancellation outcomes must win over any earlier tracking or checkout data.
  if (order.paymentStatus === 'refunded') return '已退款，查詢入帳進度請聯繫客服。';
  if (order.status === 'cancelled') return order.paymentStatus === 'paid'
    ? '已取消，請聯繫客服確認退款進度。' : '已取消，如已匯款請聯繫客服。';
  if (order.fulfillmentStatus === 'returned') return '已退回，請聯繫客服確認重新寄送或退款。';
  if (order.shipments.length > 1) return '有多筆出貨紀錄，請聯繫客服確認配送進度。';
  const shipment = order.shipments[0];
  if (order.status === 'completed' || shipment?.status === 'received') return '已完成，有收貨問題請聯繫客服。';
  if (order.status === 'delivered' || shipment?.status === 'delivered' || order.fulfillmentStatus === 'delivered') {
    return '已送達，如未收到請聯繫客服。';
  }
  if (shipment?.status === 'shipped' || order.status === 'shipped' || order.fulfillmentStatus === 'shipped') {
    const tracking = shipment?.status === 'shipped' && shipment.trackingNumber?.trim();
    return tracking ? ['已寄出', shipment?.carrier?.trim(), '追蹤碼 ' + tracking].filter(Boolean).join(' · ')
      : '已寄出，追蹤碼尚未提供，請聯繫客服查詢。';
  }
  if (order.status === 'packed' || shipment?.status === 'packed') return '已備貨，等待寄出。';
  if (order.paymentStatus === 'paid') return '已付款，等待出貨。';
  if (order.paymentStatus === 'unpaid') {
    // The full note contains delivery details. Extract only the existing transfer flag.
    return /(?:^|\n)轉帳末五碼：\d{5}(?:\n|$)/.test(order.note ?? '')
      ? '已回報末五碼，等待核帳，請勿重複匯款。'
      : '尚未確認入帳，如已付款請聯繫客服。';
  }
  return '請聯繫客服確認訂單進度。';
}

function describe(order: HistoryOrder) {
  const date = order.orderedAt.toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' });
  return `${date} · ${order.orderNumber} · NT$${order.total.toLocaleString('zh-TW')}\n${progress(order)}`;
}

/** Private chat only. Both bank transfers and card orders retain the LINE identity
 * used at checkout, independent of registration, relinking and payment expiry. */
export const ORDER_SUPPORT_PROMPT = '請在這裡留下訂單編號和想確認的事，例如取消、退款或配送進度。找不到編號時，請提供下單日期和商品名稱，客服會在這裡回覆。';

export async function lineShopOrderHistoryMessages(
  lineUserId: string, params = new URLSearchParams(), db: Pick<Prisma.TransactionClient, 'order'> = prisma,
): Promise<LineReplyMessage[]> {
  if (params.get('help') === '1') {
    return reply(ORDER_SUPPORT_PROMPT, button('回 LINE 購物訂單'));
  }
  const number = params.get('number');
  const page = params.get('page') ?? '1';
  const unavailable = () => reply('目前無法用這個 LINE 帳號確認訂單。若是較早的訂單，請聯繫客服協助查詢。', support);
  if (!lineUserId.trim() || params.getAll('number').length > 1 || params.getAll('page').length > 1 ||
      !/^[1-9]\d{0,4}$/.test(page) || (number !== null && (!/^LINE-\d{1,32}$/.test(number) || page !== '1'))) {
    return unavailable();
  }

  try {
    const orders = await db.order.findMany({
      where: {
        source: 'line', externalStore: 'line-chat', deletedAt: null, archivedAt: null,
        lineShopPayment: { lineUserId },
        ...(number && { orderNumber: number }),
      },
      select: orderFields, orderBy: [{ orderedAt: 'desc' }, { id: 'desc' }],
      skip: (Number(page) - 1) * pageSize, take: pageSize + 1,
    });
    if (!orders.length) return unavailable();
    const actions = [support];
    if (number) actions.push(button('全部 LINE 訂單'));
    if (Number(page) > 1) actions.push(button('上一頁', '&page=' + (Number(page) - 1)));
    if (orders.length > pageSize) actions.push(button('下一頁', '&page=' + (Number(page) + 1)));
    return reply(['LINE 購物訂單', ...orders.slice(0, pageSize).map(describe),
      '取消、退款或配送問題，請點「聯繫客服」。'].join('\n\n'), ...actions);
  } catch {
    return reply('暫時無法查詢 LINE 購物訂單，請稍後再試。', button('重新查詢'), support);
  }
}
