import { prisma } from '@/lib/prisma';
import { memberPreorders } from '@/lib/refill/member-preorders';
import { getLiffUrl } from './liff-config';
import { previewOrdersIntent } from './receipt-launch';
import { menuTabReply } from './menu-tabs';
import { refillOrderCard, refillReceiptCard } from './refill-order-card';
import type { LineQuickReplyItem, LineReplyMessage } from './reply';
import { timeLineRead } from './webhook-timing';

export { previewOrdersIntent };
const info = (text: string): LineReplyMessage[] => [{ type: 'text', text }];
const retry = () => info('暫時無法查詢，請稍後再傳「換罐訂單」。');
const noMatch = () => info('找不到這筆訂單。傳「換罐訂單」就能查看你的預購紀錄。');
const detailUrl = (id: string) => getLiffUrl('refill') + '?orderId=' + encodeURIComponent(id);

// Only called from a private chat or the authenticated Preview receipt check.
// Keep the customer scope on both the suffix lookup and the final full-ID read.
export async function previewChatOrders(lineUserId: string, params: URLSearchParams): Promise<LineReplyMessage[] | null> {
  const action = params.get('jd');
  if (!previewOrdersIntent(action)) return null;
  const tail = params.get('tail');
  const after = params.get('after');
  const receipt = params.get('receipt');
  const hasOption = tail !== null || after !== null || receipt !== null;
  if (!lineUserId.trim() || params.getAll('jd').length !== 1 ||
      Array.from(params.keys()).length !== (hasOption ? 2 : 1) ||
      (action === 'fm_orders' && hasOption) ||
      (receipt !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(receipt)) ||
      (tail !== null && !/^[a-zA-Z0-9]{4}$/.test(tail)) ||
      (after !== null && !/^[a-zA-Z0-9_-]{1,128}$/.test(after))) return noMatch();
  const options = action === 'fm_orders' ? menuTabReply('fm_orders') : null;
  try {
    return await timeLineRead(async (): Promise<LineReplyMessage[]> => {
      const owners = await prisma.customer.findMany({
        where: { lineUserId }, select: { id: true }, take: 2,
      });
      if (!owners.length) return options ?? info('請先到「我的會員」完成會員連結，再查換罐訂單。');
      if (owners.length !== 1) return info('請聯絡匠寵核對會員資料，再查詢訂單。');
      const customerId = owners[0].id;
      let onlyId: string | undefined = receipt ?? undefined;
      if (tail) {
        const matches = await prisma.refillOrder.findMany({
          where: { customerId, id: { endsWith: tail } }, select: { id: true }, take: 2,
        });
        if (!matches.length) return noMatch();
        if (matches.length > 1) return info('有多筆訂單的末四碼相同。請傳「換罐訂單」，依日期選擇。');
        onlyId = matches[0].id;
      }
      const page = await memberPreorders(customerId, 'recent', after ?? undefined, onlyId);
      if (receipt) {
        const order = page.orders[0];
        if (page.orders.length !== 1 || order.id !== receipt ||
            order.status !== 'completed' || order.statusLabel !== '已領取') return noMatch();
        const details = await prisma.refillOrder.findUnique({
          where: { id: receipt, customerId, status: 'completed', paidAt: { not: null }, totalAmount: order.totalAmount },
          select: { completedAt: true, paidAt: true, deliveryMode: true, deliveredQuantity: true,
            deliveredFlavour: { select: { name: true } } },
        });
        if (!details?.paidAt) return noMatch();
        // Only a collected receipt from this isolated Preview takes the
        // lightweight path. Keep the exact, immutable order ID in every link.
        const build = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8);
        const tag = build && /^[a-f0-9]{8}$/.test(build) ? '&previewRun=' + build : '';
        return [refillReceiptCard(order, { ...details, paidAt: details.paidAt }, detailUrl(order.id) + tag)];
      }
      if (!page.orders.length) return options ?? (tail ? noMatch() : info('目前沒有換罐訂單。'));
      const cards = page.orders.map(order => refillOrderCard(order, detailUrl(order.id), order.statusLabel === '已領取'));
      const reply: LineReplyMessage = cards.length === 1 ? cards[0] : {
        type: 'flex', altText: '換罐訂單 · ' + page.orders.length + ' 筆',
        contents: { type:'carousel', contents: cards.map(c => {
          if (c.type !== 'flex') throw Error('Expected receipt');
          return c.contents;
        }) },
      };
      const items: LineQuickReplyItem[] = options?.[0].quickReply?.items.filter(i => i.action.label !== '換罐訂單') ?? [];
      if (page.more) items.push({ type: 'action', action: {
        type: 'postback', label: '更早的訂單',
        data: 'jd=fm_refill_orders&after=' + encodeURIComponent(page.orders[page.orders.length - 1].id),
      } });
      if (items.length) reply.quickReply = { items };
      return [reply];
    });
  } catch {
    return options ?? retry();
  }
}
