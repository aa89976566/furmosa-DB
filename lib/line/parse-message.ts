import { isValidJarCodeFormat, normalizeJarCode } from '@/lib/jar-exchange/codes';
import { isJibaUnboxEntryIntent } from '@/lib/line/campaigns/jiba-unbox/intent';
import { parseCanonicalLineIntent } from '@/lib/line/canonical-intents';
import { OFFER_REQUEST } from './friend-offer';

export type ParsedLineText =
  | { kind: 'jar_code'; code: string }
  | { kind: 'bind'; identifier: string }
  | { kind: 'bind_help' }
  | { kind: 'club_invite' }
  | { kind: 'friend_offer' }
  | { kind: 'friend_request' }
  | { kind: 'my_coupons' }
  | { kind: 'member_bind' }
  | { kind: 'member_bind_request' }
  | { kind: 'balance' }
  | { kind: 'savings' }
  | { kind: 'help' }
  | { kind: 'partner_apply' }
  | { kind: 'shop_home' }
  | { kind: 'shop_cart' }
  | { kind: 'shop_category'; category: 'treats' | 'toys' | 'gifts' | 'lifestyle' | 'all' }
  | { kind: 'greeting' }
  | { kind: 'status' }
  | { kind: 'rewards_list' }
  | { kind: 'redeem_reward'; target: string }
  | { kind: 'jiba_unbox' }
  | { kind: 'unboxing' }
  | { kind: 'events_center' }
  | { kind: 'hub_jar' }
  | { kind: 'hub_chaos' }
  | { kind: 'hub_wild' }
  | { kind: 'comic_roam' }
  | { kind: 'comic_home' }
  | { kind: 'jar_explain_intro' }
  | { kind: 'jar_explain_flow' }
  | { kind: 'jar_explain_faq' }
  | { kind: 'jar_explain' }
  | { kind: 'jar_enter' }
  | { kind: 'jar_start' }
  | { kind: 'jar_stores' }
  | { kind: 'redeem_coupon' }
  | { kind: 'refill_flavours' }
  | { kind: 'refill_price' }
  | { kind: 'unknown'; text: string };

const BIND_RE = /^(?:綁定|绑定|bind)\s*[：:\s]?\s*(.+)$/i;
const REDEEM_REWARD_RE = /^(?:兌換|兑换|換|redeem)\s*[：:\s]?\s*(.+)$/i;
const BALANCE_RE = /^(?:點數|点数|餘額|余额|balance|查點數|查点数|會員點數)$/i;
const SAVINGS_RE =
  /^(?:小金庫|金庫|罐罐存摺|我的存罐本|小銀行|罐罐|存罐記錄|我的罐罐|罐罐存款|會員資料與存罐紀錄|會員資料|存罐紀錄|毛孩罐庫|罐庫|點數折價券)$/i;
const HELP_RE = /^(?:說明|帮助|help|\?|？|指令|使用方法|存罐攻略|攻略|問問匠寵)$/i;
const PARTNER_APPLY_RE = /^(?:申請合作|合作申請)$/i;
const SHOP_HOME_RE = /^(?:買零食|線上購物|逛商品|購物|商城|買東西)$/i;
const SHOP_CART_RE = /^(?:購物車|查看購物車|我的購物車|結帳袋)$/i;
const BIND_HELP_RE =
  /^(?:免費註冊|開戶存罐罐|開戶|先認個人|幫毛孩開戶|加入會員|立即開戶|立刻開戶)$/i;
const GREETING_RE = /^(?:你好|您好|hi|hello|hey|哈囉|哈喽)$/i;
const STATUS_RE = /^(?:會員|会员|我的會員|我的会员|會員中心|会员中心|我的會員卡|啟用會員卡|查看會員卡|會員卡|會員綁定狀態|綁定狀態|绑定状态|我是誰|我是谁)$/i;
const REWARDS_RE = /^(?:獎勵|奖励|禮品|礼品|兌換獎勵|兑换奖励|兌換好康|兌換好禮|reward|rewards)$/i;
/** 青蛙專案別名；開箱 UGC 改走 isJibaUnboxEntryIntent，避免 contains「開箱」誤觸 */
const FROG_PROJECT_RE =
  /^(?:最後一片研究計畫|嗷嗚計畫|嗷嗚計劃|清蛙誰在怕|青蛙誰在怕|青蛙：誰在怕？)$/i;
/** 活動中心（舊別名「沒梗了」仍可進，但不對外使用） */
const EVENTS_CENTER_RE = /^(?:活動中心|沒梗了)$/i;
const HUB_JAR_RE = /^(?:(?:♻️|🫙)\s*)?(?:換罐計畫|換罐計劃|換罐[／/]買第一罐)$/;
/** 一起搞事＝舊名；一起野放走 comic_roam，也相容當 hub */
const HUB_CHAOS_RE = /^(?:(?:🔥|🎉|🐾)\s*)?(?:一起搞事|一起野放)$/;
const HUB_WILD_RE = /^(?:(?:🌿|🏠)\s*)?(?:野放中|回家)$/;
/** 四格漫畫 Rich Menu */
const COMIC_ROAM_RE = /^(?:一起野放|野放一下)$/;
/** 舊圖文選單相容：匠寵沒有預約服務，導回現行線上購物。 */
const LEGACY_GROOMING_RE = /^(?:預約美容|漂亮一下)$/;
const COMIC_HOME_RE = /^(?:回家|還有很多故事)$/;
/** 換罐說明子選單（按鈕 displayText／使用者直接打字） */
const JAR_EXPLAIN_MENU_RE = /^換罐計劃是什麼$/;
const JAR_EXPLAIN_INTRO_RE = /^(?:什麼是換罐計劃？|什麼是換罐計劃|介紹)$/;
const JAR_EXPLAIN_FLOW_RE = /^流程$/;
const JAR_EXPLAIN_FAQ_RE = /^(?:毛爸媽常問|常見問題|Q&A|QA)$/i;
const JAR_ENTER_RE = /^(?:兌換序號|輸入序號)$/;
/** 介紹卡主 CTA：點擊後依當下開戶狀態分流 */
const JAR_START_RE = /^開始換罐$/;
/** 須先於「兌換 xxx」模糊規則，避免被拆成 redeem_reward */
const REDEEM_COUPON_RE =
  /^(?:點數換折價|換成美容折價|兌換優惠券|兌換優惠卷|兌換美容折價券)$/;
const JAR_STORES_RE = /^(?:查看合作店|合作店家|合作美容店|配合店家)$/;
const REFILL_FLAVOURS_RE = /^(?:看本期口味|本期口味)$/;
const REFILL_PRICE_RE =
  /^(?:價格|價錢|多少錢|費用|換罐價格|換罐價錢|換罐多少錢|第一罐多少錢)$/;

/** 去掉零寬字元，避免 Rich Menu 帶入後對不到捷徑 */
function normalizeLineUserText(raw: string): string {
  return raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

export function parseLineUserText(raw: string): ParsedLineText {
  const text = normalizeLineUserText(raw);
  if (!text) return { kind: 'unknown', text: '' };

  // 六個正式入口先共用 canonical registry；舊別名仍由下方相容規則處理，
  // 避免舊 renderer 在轉接完成前改變既有交易分支。
  const canonicalIntent = parseCanonicalLineIntent(text);
  if (text === '線上購物' && canonicalIntent === 'shop') return { kind: 'shop_home' };
  if ((text === '換罐計畫' || text === '換罐計劃') && canonicalIntent === 'refill_plan') {
    return { kind: 'hub_jar' };
  }
  if (text === '會員中心' && canonicalIntent === 'member_center') return { kind: 'status' };
  if (text === '輸入序號' && canonicalIntent === 'redeem_serial') return { kind: 'jar_enter' };
  if (text === '點數折價券' && canonicalIntent === 'points_coupons') return { kind: 'savings' };
  if (text === '申請合作' && canonicalIntent === 'partner_apply') return { kind: 'partner_apply' };

  // Match exact navigation before the legacy "綁定 + identifier" syntax.
  if (/^(我的)?專屬優惠碼$/.test(text)) return { kind: 'friend_offer' };
  if (text === OFFER_REQUEST) return { kind: 'friend_request' };
  if (/^我的(優惠|折價)[券卷]$/.test(text)) return { kind: 'my_coupons' };
  if (/^(加入\s*LINE\s*社群|匠子俱樂部|加入匠子俱樂部|加入匠子群|加入匠子星探社|匠子星探社)$/i.test(text)) return { kind: 'club_invite' };
  if (text === '協助綁定官網會員') return { kind: 'member_bind_request' };
  if (STATUS_RE.test(text)) return { kind: 'status' };
  if (/^(綁定|绑定|綁定會員|會員綁定|綁定官網會員|如何綁定|怎么绑定|怎麼綁定|如何绑定|綁定方式|绑定方式|怎麼綁|如何綁|我要綁定|申請綁定)$/.test(text)) {
    return { kind: 'member_bind' };
  }
  const bind = text.match(BIND_RE);
  if (bind?.[1]) {
    return { kind: 'bind', identifier: bind[1].trim() };
  }

  // 四格漫畫優先（與舊三世界別名重疊時走漫畫引導文案）
  if (COMIC_ROAM_RE.test(text)) return { kind: 'comic_roam' };
  if (LEGACY_GROOMING_RE.test(text)) return { kind: 'shop_home' };
  if (COMIC_HOME_RE.test(text)) return { kind: 'comic_home' };
  if (HUB_JAR_RE.test(text)) return { kind: 'hub_jar' };
  if (HUB_CHAOS_RE.test(text)) return { kind: 'hub_chaos' };
  if (HUB_WILD_RE.test(text)) return { kind: 'hub_wild' };

  if (REWARDS_RE.test(text)) return { kind: 'rewards_list' };
  if (EVENTS_CENTER_RE.test(text)) return { kind: 'events_center' };
  if (isJibaUnboxEntryIntent(text)) return { kind: 'jiba_unbox' };
  if (FROG_PROJECT_RE.test(text)) return { kind: 'unboxing' };

  // 精確換罐捷徑要先於「兌換 xxx」模糊規則
  if (JAR_EXPLAIN_MENU_RE.test(text)) return { kind: 'jar_explain' };
  if (JAR_START_RE.test(text)) return { kind: 'jar_start' };
  if (JAR_ENTER_RE.test(text)) return { kind: 'jar_enter' };
  if (REDEEM_COUPON_RE.test(text)) return { kind: 'redeem_coupon' };
  if (JAR_EXPLAIN_INTRO_RE.test(text)) return { kind: 'jar_explain_intro' };
  if (JAR_EXPLAIN_FLOW_RE.test(text)) return { kind: 'jar_explain_flow' };
  if (JAR_EXPLAIN_FAQ_RE.test(text)) return { kind: 'jar_explain_faq' };
  if (JAR_STORES_RE.test(text)) return { kind: 'jar_stores' };
  if (REFILL_FLAVOURS_RE.test(text)) return { kind: 'refill_flavours' };
  if (REFILL_PRICE_RE.test(text)) return { kind: 'refill_price' };

  const redeemReward = text.match(REDEEM_REWARD_RE);
  if (redeemReward?.[1]) {
    return { kind: 'redeem_reward', target: redeemReward[1].trim() };
  }

  if (BIND_HELP_RE.test(text)) return { kind: 'bind_help' };
  if (SAVINGS_RE.test(text)) return { kind: 'savings' };
  if (BALANCE_RE.test(text)) return { kind: 'balance' };
  if (PARTNER_APPLY_RE.test(text)) return { kind: 'partner_apply' };
  if (SHOP_CART_RE.test(text)) return { kind: 'shop_cart' };
  if (SHOP_HOME_RE.test(text)) return { kind: 'shop_home' };
  if (/^(?:逛零食|零食點心)$/.test(text)) return { kind: 'shop_category', category: 'treats' };
  if (/^(?:逛玩具|玩具用品)$/.test(text)) return { kind: 'shop_category', category: 'toys' };
  if (/^(?:逛禮品|禮品選物|禮品)$/.test(text)) return { kind: 'shop_category', category: 'gifts' };
  if (/^(?:逛生活用品|生活用品|日常用品)$/.test(text)) {
    return { kind: 'shop_category', category: 'lifestyle' };
  }
  if (/^(?:逛全部|全部商品)$/.test(text)) return { kind: 'shop_category', category: 'all' };
  if (HELP_RE.test(text)) return { kind: 'help' };
  if (GREETING_RE.test(text)) return { kind: 'greeting' };

  const code = normalizeJarCode(text);
  if (code && isValidJarCodeFormat(code)) {
    return { kind: 'jar_code', code };
  }

  return { kind: 'unknown', text };
}

export { LINE_HELP_TEXT, LINE_BIND_HELP_TEXT, LINE_WELCOME_TEXT } from '@/lib/line/messages';
