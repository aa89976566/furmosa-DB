import type { LineReplyMessage } from './reply';

const EVENT_START = Date.parse('2026-12-27T14:00:00+08:00');
const FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSfysvGvT4k7oZJONx93ukZBPM8kwiUtuzafdUIqakv_fNjo3A/viewform';
const POSTER = 'https://furmosa.com/cdn/shop/t/75/assets/fm-meet-1227-family.jpg?v=116215565909266451581797169703';
const JARS = 'https://cdn.shopify.com/s/files/1/0989/6316/1465/files/raw_9c005843-0e4a-4b5a-a9cb-74b475c6cbc4.png?v=1797075998';

/** These commands must not be interpreted as names or checkout fields. */
export function memberMenuAction(kind: string) {
  switch (kind) {
    case 'friend_offer': return 'fm_share';
    case 'my_coupons': return 'cp_list';
    case 'club_invite': return 'fm_join';
    case 'status': return 'fm_member';
    case 'bind':
    case 'member_bind': return 'fm_bind';
    case 'member_bind_request': return 'fm_bind_request';
    default: return null;
  }
}

export function isMenuTabNavigation(action: string | null) {
  return action === 'fm_tab_idle' || action === 'fm_member_tab' || action === 'fm_club' ||
    action === 'fm_shop' || action === 'fm_refill';
}

// Active tabs are inert. Keep the existing fallback cards when LINE fails to switch.
export function isSilentMenuTab(action: string | null, status?: string) {
  return action === 'fm_tab_idle' ||
    (status === 'SUCCESS' && (action === 'fm_shop' || action === 'fm_refill'));
}

export function menuTabReply(action: string | null, now = Date.now()): LineReplyMessage[] | null {
  if (action === 'fm_bind') return [{
    type: 'text', text: '已有官網會員？請點下方按鈕，在這裡留言請客服核對。請勿傳送密碼或驗證碼。',
    quickReply: { items: [{ type: 'action', action: {
      type: 'message', label: '請客服協助綁定', text: '協助綁定官網會員',
    } }] },
  }];
  if (action === 'fm_bind_request') return [{
    type: 'text', text: '請等客服在這裡核對帳號，目前還沒完成綁定。不用重新註冊，也請勿傳送密碼或驗證碼。',
  }];
  if (action === 'fm_events') {
    return [{ type: 'text', text: '查詢活動登記請點下方「聯繫客服」，再傳活動日期和報名稱呼。名額以客服回覆為準。',
      quickReply: { items: [{ type: 'action', action: { type: 'postback', label: '聯繫客服', data: 'jd=shop_support' } }] } }];
  }
  if (action === 'fm_signup' && now < EVENT_START) {
    return [{ type: 'text', text: '12/27（日）14:00 家有雙寶｜新手爸媽與毛孩見面會\n南瓜旅人書屋・台北市中正區重慶南路三段 5 號\n請先填表，再回到這裡傳「12/27 活動報名＋你的稱呼」。收到客服回覆才算確認名額。\n' + FORM }];
  }
  if (action === 'fm_refill') {
    return card('匠寵換罐計畫', JARS, '3:2', { type: 'postback', label: '我要換罐', data: 'jd=jar_start', displayText: '我要換罐' });
  }
  if (action !== 'fm_shop' && action !== 'fm_signup') return null;
  if (now >= EVENT_START) {
    if (action === 'fm_shop') return [{ type: 'text', text: '從下方選單挑選商品，或打開購物車繼續結帳。' }];
    return [{ type: 'text', text: '12/27 見面會報名已結束。最新活動請看官網 https://furmosa.com/#pet-meetups' }];
  }
  // The external form cannot attest to individual registration or attendance.
  return card('家有雙寶｜新手爸媽與毛孩見面會', POSTER, '4:5',
    { type: 'postback', label: '查看活動・報名', data: 'jd=fm_signup', displayText: '活動報名' });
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
