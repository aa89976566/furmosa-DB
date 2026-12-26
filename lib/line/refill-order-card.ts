import { WORLD_THEME } from '@/lib/line/card-theme';
import type { LineReplyMessage } from '@/lib/line/reply';
import type { MemberPreorder } from '@/lib/refill/member-preorders';

const theme = WORLD_THEME.jar;
const taipeiDate = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function refillOrderCard(order: MemberPreorder, detailUrl: string, nativeDetail = false): LineReplyMessage {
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
            action: nativeDetail && order.status === 'completed'
              ? { type: 'postback', label: '查看詳情', displayText: '查看換罐明細 · ' + order.id.slice(-4),
                  data: 'jd=fm_refill_orders&receipt=' + encodeURIComponent(order.id) }
              : { type: 'uri', label: '查看詳情', uri: detailUrl },
          },
        ],
      },
    },
  };
}

const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

type ReceiptInfo = {
  completedAt: Date | null; paidAt: Date; deliveryMode: string;
  deliveredQuantity: number | null; deliveredFlavour: { name: string } | null;
};

function receiptRow(label: string, value: string) {
  return {
    type: 'box', layout: 'horizontal', margin: 'md', spacing: 'sm',
    contents: [
      { type: 'text', text: label, color: theme.muted, size: 'sm', flex: 0 },
      { type: 'text', text: value, color: theme.ink, size: 'sm', align: 'end', wrap: true },
    ],
  };
}

// Standalone receipt: the customer does not need the checkout webview,
// a working webhook or a LIFF button to see the pickup instructions.
export function refillPaidCard(order: {
  id: string; paidAt: Date; totalAmount: number; storeName: string;
  flavourName: string; deliveryMode: 'first' | 'exchange';
}, preview: boolean): LineReplyMessage {
  const first = order.deliveryMode === 'first';
  const amount = 'NT$' + order.totalAmount;
  const suffix = order.id.slice(-4);
  return {
    type: 'flex',
    altText: (preview ? '【測試】' : '') + '已付款，待領取｜' + order.flavourName + ' ' + amount + ' · ' + suffix,
    contents: {
      type: 'bubble', size: 'mega',
      body: {
        type: 'box', layout: 'vertical', paddingAll: '20px', backgroundColor: '#FFF9EC',
        contents: [
          { type: 'text', text: '已付款，待領取', weight: 'bold', color: theme.accent, size: 'xl', wrap: true },
          { type: 'box', layout: 'vertical', width: '48px', height: '4px', margin: 'sm',
            backgroundColor: theme.hero, cornerRadius: '2px', contents: [{ type: 'filler' }] },
          ...(preview ? [{ type: 'text', text: '測試訂單，無需實際取貨', color: theme.muted, size: 'sm', wrap: true, margin: 'md' }] : []),
          { type: 'box', layout: 'horizontal', margin: 'lg', spacing: 'sm', contents: [
            { type: 'text', text: order.flavourName + (first ? ' · 首罐' : ' · 續罐'), color: theme.ink, weight: 'bold', wrap: true },
            { type: 'text', text: amount, color: theme.ink, weight: 'bold', flex: 0 },
          ] },
          receiptRow('領取店家', order.storeName),
          receiptRow('訂單末四碼', suffix),
          receiptRow('付款時間', taipeiTime.format(order.paidAt)),
          { type: 'box', layout: 'vertical', margin: 'lg', paddingAll: '14px', cornerRadius: '12px',
            backgroundColor: theme.soft, contents: [
              { type: 'text', text: '到店出示這張卡，' + (first ? '首罐不用帶空罐。' : '續罐請帶完整空罐。'),
                color: theme.ink, weight: 'bold', size: 'sm', wrap: true },
              { type: 'text', text: '領取後，回 LINE 輸入新罐的 8 位序號，驗證成功可得 1 點。',
                color: theme.ink, size: 'sm', margin: 'sm', wrap: true },
          ] },
        ],
      },
    },
  };
}

export function refillReceiptCard(order: MemberPreorder, info: ReceiptInfo, detailUrl: string): LineReplyMessage {
  if (order.status !== 'completed') return refillOrderCard(order, detailUrl);
  const type = info.deliveryMode === 'first' ? '首罐' : info.deliveryMode === 'exchange' ? '續罐' : '換罐';
  const delivered = info.deliveredFlavour?.name.trim() || order.deliveredFlavourName?.trim();
  const quantity = info.deliveredQuantity && info.deliveredQuantity > 0 ? ' × ' + info.deliveredQuantity + ' 罐' : '';
  return {
    type: 'flex', altText: '已領取｜換罐明細',
    contents: {
      type: 'bubble', size: 'mega',
      body: {
        type: 'box', layout: 'vertical', paddingAll: '18px', backgroundColor: '#FFF9EC',
        contents: [
          { type: 'text', text: '已領取', size: 'xl', weight: 'bold', color: theme.accent },
          {
            type: 'box', layout: 'vertical', width: '48px', height: '4px', margin: 'sm',
            backgroundColor: theme.hero, cornerRadius: '2px', contents: [{ type: 'filler' }],
          },
          {
            type: 'box', layout: 'horizontal', margin: 'lg', spacing: 'sm',
            contents: [
              { type: 'text', text: '換罐明細 · ' + type, size: 'md', weight: 'bold', color: theme.ink, wrap: true },
              { type: 'text', text: 'NT$' + order.totalAmount, size: 'md', weight: 'bold', color: theme.ink, flex: 0 },
            ],
          },
          receiptRow('預購口味', order.flavourName?.trim() || '未記錄'),
          ...(delivered ? [receiptRow('實際領取', delivered + quantity)] : []),
          receiptRow('取貨店家', order.storeName),
          receiptRow('付款時間', taipeiTime.format(info.paidAt)),
          ...(info.completedAt ? [receiptRow('領取時間', taipeiTime.format(info.completedAt))] : []),
          receiptRow('訂單末四碼', order.id.slice(-4)),
          {
            type: 'button', style: 'primary', color: theme.accent, margin: 'lg',
            action: { type: 'uri', label: '開啟原單頁', uri: detailUrl },
          },
        ],
      },
    },
  };
}
