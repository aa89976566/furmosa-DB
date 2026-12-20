import type { LineReplyMessage } from './reply';
import { getMemberCenterLiffUrlIfConfigured } from './liff-config';
import { memberLinkPrompt } from './member-link';

const EVENT_START = Date.parse('2026-12-27T14:00:00+08:00');
const FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSfysvGvT4k7oZJONx93ukZBPM8kwiUtuzafdUIqakv_fNjo3A/viewform';
const POSTER = 'https://furmosa.com/cdn/shop/t/75/assets/fm-meet-1227-family.jpg?v=116215565909266451581797169703';
const WEB_ORDERS = 'https://furmosa.com/account/orders';

function orderReply(action: string): LineReplyMessage[] {
  const memberUrl = getMemberCenterLiffUrlIfConfigured();
  const support = { type: 'action' as const, action: { type: 'postback' as const, label: '聯繫客服', data: 'jd=shop_support' } };
  if (action === 'fm_web_orders') return [{ type: 'text', text: '官網下單的紀錄請登入官網查看。\n' + WEB_ORDERS }];
  if (action === 'fm_line_orders') return [{
    type: 'text', text: '請輸入「查看付款資訊」，空一格後加上 LINE- 開頭的完整訂單編號。找不到編號或想查出貨進度，請聯繫客服。',
    quickReply: { items: [support] },
  }];
  if (action === 'fm_refill_orders') return memberUrl
    ? [{ type: 'text', text: '請到會員中心的「換罐預購」查看預購編號和領取狀態。\n' + memberUrl }]
    : [{ type: 'text', text: '目前無法開啟換罐預購紀錄，請聯繫客服協助查詢。', quickReply: { items: [support] } }];
  return [{
    type: 'text', text: '想查哪一筆？請選擇或輸入「官網訂單」、「LINE 購物訂單」或「換罐訂單」。',
    quickReply: { items: [
      { type: 'action', action: { type: 'uri', label: '官網訂單', uri: WEB_ORDERS } },
      { type: 'action', action: { type: 'postback', label: 'LINE 購物訂單', data: 'jd=fm_line_orders' } },
      { type: 'action', action: memberUrl
        ? { type: 'uri', label: '換罐訂單', uri: memberUrl }
        : { type: 'postback', label: '換罐訂單', data: 'jd=fm_refill_orders' } },
    ] },
  }];
}

export function menuTabReply(action: string | null, now = Date.now()): LineReplyMessage[] | null {
  if (action && ['fm_orders', 'fm_web_orders', 'fm_line_orders', 'fm_refill_orders'].includes(action)) return orderReply(action);
  if (action === 'fm_bind') return memberLinkPrompt('profile');
  if (action === 'fm_events') {
    const messages = now < EVENT_START
      ? card('家有雙寶｜新手爸媽與毛孩見面會', POSTER, '4:5',
        { type: 'postback', label: '查看活動・報名', data: 'jd=fm_signup', displayText: '活動報名' })
      : [];
    messages.push({ type: 'text', text: '查詢活動登記，請聯繫客服並提供活動日期和報名稱呼。',
      quickReply: { items: [{ type: 'action', action: { type: 'postback', label: '聯繫客服', data: 'jd=shop_support' } }] } });
    return messages;
  }
  if (action !== 'fm_signup' && action !== 'fm_signup_note') return null;
  if (!(now < EVENT_START)) {
    return [{ type: 'text', text: '12/27 見面會報名已結束。最新活動請看官網 https://furmosa.com/#pet-meetups' }];
  }
  // The external form cannot attest to individual registration or attendance.
  if (action === 'fm_signup_note') return [{ type: 'text', text: '填表後請等候客服回覆確認名額。' }];
  return [{ type: 'text', text: '12/27（日）14:00 家有雙寶｜新手爸媽與毛孩見面會\n南瓜旅人書屋・台北市中正區重慶南路三段 5 號\n請先填表，再回到這裡傳「12/27 活動報名＋你的稱呼」。收到客服回覆才算確認名額。\n' + FORM }];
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
