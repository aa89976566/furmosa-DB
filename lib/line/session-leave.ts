/**
 * 進行中對話（開箱／開戶）遇到這些捷徑時應讓路，
 * 避免把「介紹」等按鈕文案當成門市關鍵字。
 */

/** Rich Menu 四格／世界入口 */
export const WORLD_NAV_LEAVE_RE =
  /^(?:線上購物|逛商品|逛零食|逛玩具|逛禮品|逛生活用品|逛全部|一起野放|野放一下|預約美容|漂亮一下|換罐計畫|換罐計劃|會員點數|我的會員|我的会员|會員|会员|綁定狀態|绑定状态|申請合作|問問匠寵|回家|還有很多故事|野放中)$/;

/** 換罐計劃選單與說明捷徑 */
export const JAR_MENU_LEAVE_RE =
  /^(?:什麼是換罐計劃？|什麼是換罐計劃|介紹|流程|毛爸媽常問|常見問題|Q&A|QA|幫毛孩開戶|立即開戶|開戶|開始換罐|輸入序號|兌換序號|點數換折價|換成美容折價|兌換優惠券|兌換優惠卷|兌換美容折價券|看本期口味|本期口味|價格|價錢|多少錢|費用|換罐價格|換罐價錢|換罐多少錢|第一罐多少錢|查看合作店|合作店家|配合店家|兌換好禮|兌換好康|換罐計劃是什麼|線上預購換罐|我要換罐)$/i;

/** 一起野放子入口（開箱進行中點了別的活動） */
export const CHAOS_NAV_LEAVE_RE =
  /^(?:嗷嗚計劃|嗷嗚計畫|活動中心|沒梗了|青蛙誰在怕|清蛙誰在怕)$/;

export function isWorldNavLeaveText(text: string): boolean {
  return WORLD_NAV_LEAVE_RE.test(text.trim());
}

export function isJarMenuLeaveText(text: string): boolean {
  return JAR_MENU_LEAVE_RE.test(text.trim());
}

/** 開箱流程應讓路的文字 */
export function isUnboxLeaveText(text: string): boolean {
  const t = text.trim();
  return (
    WORLD_NAV_LEAVE_RE.test(t) ||
    JAR_MENU_LEAVE_RE.test(t) ||
    CHAOS_NAV_LEAVE_RE.test(t)
  );
}

/** 開戶流程應讓路的文字（四格＋換罐選單） */
export function isRegisterNavLeaveText(text: string): boolean {
  const t = text.trim();
  return WORLD_NAV_LEAVE_RE.test(t) || JAR_MENU_LEAVE_RE.test(t);
}

/** parseLineUserText kind：應略過開箱／開戶 session，直接走功能路由 */
export const SESSION_BYPASS_KINDS = new Set([
  'jar_explain_intro',
  'jar_explain_flow',
  'jar_explain_faq',
  'jar_explain',
  'jar_enter',
  'jar_start',
  'jar_stores',
  'redeem_coupon',
  'refill_flavours',
  'refill_price',
  'bind_help', // 立即開戶：暫停購物，交給 startRegisterFlow
  'rewards_list',
  'balance',
  'status',
  'help',
  'partner_apply',
  'shop_cart',
  'shop_home',
  'shop_category',
]);

/** Only a step in the active conversation may continue collecting input. */
export function postbackNavigation(action: string | null): 'leave' | 'points' | null {
  if (!action || ['store', 'sp', 'reg_ok', 'reg_no', 'jiba_xfer', 'shop_checkout', 'shop_pay_transfer'].includes(action)) return null;
  if (action.startsWith('cp_') || ['rd', 'jar_rewards', 'redeem'].includes(action)) return 'points';
  return /^(?:fm|shop|jar|wild|hub|chaos|partner)_/.test(action) ||
    ['activity', 'unbox', 'contact', 'vault', 'reg'].includes(action) ? 'leave' : null;
}
