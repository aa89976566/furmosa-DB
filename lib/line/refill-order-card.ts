import { WORLD_THEME } from '@/lib/line/card-theme';
import type { LineReplyMessage } from '@/lib/line/reply';
import type { MemberPreorder } from '@/lib/refill/member-preorders';

const theme = WORLD_THEME.jar;
const taipeiDate = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function refillOrderCard(order: MemberPreorder, detailUrl: string): LineReplyMessage {
  const flavour = order.deliveredFlavourName?.trim() || order.flavourName?.trim() || '口味未指定';
  const date = taipeiDate.format(new Date(order.createdAt));
  return {
    type: 'flex',
    altText: `${flavour}｜${order.statusLabel}`,
    contents: {
      type: 'bubble',
      size: 'mega',
      body: {
        type: 'box', layout: 'vertical', paddingAll: '18px', backgroundColor: '#FFF9EC',
        contents: [
          { type: 'text', text: order.statusLabel, size: 'xl', weight: 'bold', color: theme.accent, wrap: true },
          {
            type: 'box', layout: 'vertical', width: '48px', height: '4px', margin: 'sm',
            backgroundColor: theme.hero, cornerRadius: '2px', contents: [{ type: 'filler' }],
          },
          {
            type: 'box', layout: 'horizontal', margin: 'lg', spacing: 'md',
            contents: [
              { type: 'text', text: flavour, size: 'lg', weight: 'bold', color: theme.ink, wrap: true },
              { type: 'text', text: `NT$${order.totalAmount}`, size: 'lg', weight: 'bold', color: theme.ink, flex: 0 },
            ],
          },
          { type: 'text', text: order.storeName, size: 'sm', color: theme.ink, margin: 'sm', wrap: true },
          {
            type: 'text', text: `訂單末四碼 ${order.id.slice(-4)} ・ ${date}`,
            size: 'xs', color: theme.muted, margin: 'sm', wrap: true,
          },
          {
            type: 'button', style: 'primary', color: theme.accent, margin: 'lg',
            action: { type: 'uri', label: '查看詳情', uri: detailUrl },
          },
        ],
      },
    },
  };
}
