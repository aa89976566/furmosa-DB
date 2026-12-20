import type { RegisterResumeAfter } from './chat-session';
import { WORLD_THEME } from './card-theme';
import type { LineReplyMessage } from './reply';

// LIFF and chat share only the purpose. Never forward a phone, membership number, or serial.
export const MEMBER_LINK_PHRASES: Record<RegisterResumeAfter, string> = {
  profile: '連結既有會員 會員中心',
  refill: '連結既有會員 預購',
  enter_code: '連結既有會員 序號',
  savings: '連結既有會員 點數',
};

/** Persistent check button stays available after the customer and staff exchange messages. */
export function memberLinkPrompt(
  intent: RegisterResumeAfter,
  action: 'fm_bind' | 'fm_bind_check' = 'fm_bind',
  unavailable = false,
): LineReplyMessage[] {
  const theme = WORLD_THEME.jar;
  const request = action === 'fm_bind';
  const message = unavailable ? '暫時無法查詢會員資料，請稍後再試。'
    : request ? '已有匠寵會員不用重新註冊。點下方按鈕，在這裡留言請客服核對。請勿傳送密碼或驗證碼。'
    : '尚未確認連結，請等客服回覆後再點下方按鈕。請勿傳送密碼或驗證碼。';
  const next = unavailable
    ? { type: 'postback', label: '重新查詢', data: 'jd=' + action + '&next=' + intent }
    : request
      ? { type: 'message', label: '請客服核對會員', text: MEMBER_LINK_PHRASES[intent] }
      : { type: 'postback', label: '客服確認後繼續', data: 'jd=fm_bind_check&next=' + intent };
  return [{ type: 'flex', altText: '連結既有會員', contents: {
    type: 'bubble',
    body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [
      { type: 'text', text: '連結既有會員', weight: 'bold', color: theme.ink, wrap: true },
      { type: 'text', text: message, wrap: true, color: theme.muted },
      { type: 'button', style: 'primary', color: theme.accent, action: next },
    ] },
  } }];
}
