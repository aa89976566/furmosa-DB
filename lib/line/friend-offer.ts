import type { LineReplyMessage } from './reply';

export const OFFER_REQUEST = '我想申請匠寵專屬優惠碼';

// Only a deliberate message action leaves a request in the OA conversation.
// This is not a Partners grant. Never generate a code from a LINE identifier.
export function friendOfferMessages(
  state: 'guest' | 'member' | 'requested' | 'unavailable',
): LineReplyMessage[] {
  if (state === 'unavailable') {
    return [{ type: 'text', text: '暫時查不到會員資料，請稍後再試。已經有會員卡的話，不用重新註冊喔。' }];
  }
  if (state === 'requested') {
    return [{ type: 'text', text: '收到你的申請囉 💛 小編會在這裡跟你確認參加資格和優惠內容。收到專屬碼後再分享就好，不用重複申請。' }];
  }
  const guest = state === 'guest';
  return [{
    type: 'flex', altText: '專屬優惠碼｜分享給朋友',
    contents: {
      type: 'bubble', size: 'mega',
      body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [
        { type: 'text', text: '專屬優惠碼', size: 'xl', weight: 'bold', color: '#25231F' },
        { type: 'text', text: '朋友問「你家那包哪裡買？」下次就把你家毛孩愛吃的那一款，連同專屬碼一起傳給他。', wrap: true, size: 'sm', color: '#403B33' },
        { type: 'text', text: '朋友結帳時用碼享優惠，符合活動條件的訂單，你也能拿回饋。申請不用花換罐點數。', wrap: true, size: 'sm', color: '#403B33' },
        { type: 'text', wrap: true, size: 'sm', color: '#625D54',
          text: guest ? '先啟用或綁定會員卡，再回到「專屬優惠碼」申請。'
            : '目前採試辦申請。按下方按鈕會傳訊息給小編，資格和優惠內容確認後才會發碼。' },
      ] },
      footer: { type: 'box', layout: 'vertical', contents: [
        { type: 'button', style: 'primary', color: '#25231F', action: guest
          ? { type: 'postback', label: '啟用或綁定會員卡', data: 'jd=fm_member' }
          : { type: 'message', label: '傳訊息申請', text: OFFER_REQUEST } },
      ] },
    },
  }];
}
