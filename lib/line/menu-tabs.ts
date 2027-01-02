import type { LineReplyMessage } from './reply';

const JARS = 'https://cdn.shopify.com/s/files/1/0989/6316/1465/files/raw_9c005843-0e4a-4b5a-a9cb-74b475c6cbc4.png?v=1797075998';

export function menuTabReply(action: string | null, _now = Date.now()): LineReplyMessage[] | null {
  if (action === 'fm_bind') return [{ type: 'text', text: '請在這裡留言「協助綁定官網會員」，由客服協助確認。請勿傳送密碼或驗證碼。' }];
  if (action === 'fm_events') {
    return [{ type: 'text', text: 'LINE 目前無法直接查詢個人活動紀錄。需要協助，請點下方「聯繫客服」，告訴我們活動名稱或日期。',
      quickReply: { items: [{ type: 'action', action: { type: 'postback', label: '聯繫客服', data: 'jd=shop_support' } }] } }];
  }
  if (action === 'fm_signup') {
    return [{ type: 'text', text: '目前無法確認有效的活動報名資訊。想了解最新活動，請點下方「聯繫客服」。',
      quickReply: { items: [{ type: 'action', action: { type: 'postback', label: '聯繫客服', data: 'jd=shop_support' } }] } }];
  }
  if (action === 'fm_refill') {
    return card('匠寵換罐計畫', JARS, '3:2', { type: 'postback', label: '我要換罐', data: 'jd=jar_start', displayText: '我要換罐' });
  }
  if (action === 'fm_shop') return [{ type: 'text', text: '從下方選單挑選商品，或打開購物車繼續結帳。' }];
  return null;
}

function card(title: string, url: string, ratio: string, action: Record<string, string>): LineReplyMessage[] {
  return [{ type: 'flex', altText: title, contents: {
    type: 'bubble', size: 'kilo',
    hero: { type: 'image', url, size: 'full', aspectRatio: ratio, aspectMode: 'fit', action },
    footer: { type: 'box', layout: 'vertical', spacing: 'md', contents: [
      { type: 'text', text: title, weight: 'bold', color: '#25231F', wrap: true },
      { type: 'button', style: 'primary', color: '#25231F', height: 'sm', action },
    ] },
  } }];
}
