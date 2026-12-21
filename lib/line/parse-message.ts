import { isValidJarCodeFormat, normalizeJarCode } from '@/lib/jar-exchange/codes';
import { isJibaUnboxEntryIntent } from '@/lib/line/campaigns/jiba-unbox/intent';
import { LINE_ENTRIES, parseCanonicalLineIntent } from '@/lib/line/canonical-intents';
import { MEMBER_LINK_PHRASES } from '@/lib/line/member-link';
import { previewOrdersIntent } from './receipt-launch';

// 只接受已知按鈕標題，絕不將來訊或舊交易參數拼進 postback。
const TAB_TEXT = new Map<string, string>([
  ...Object.entries(MEMBER_LINK_PHRASES).map(([intent, text]): [string, string] => [text, 'fm_bind_check&next=' + intent]),
  ['聊天補登 會員', 'jar_reg&next=profile'], ['聊天補登 預購', 'jar_reg&next=refill'],
  ['聊天補登 序號', 'jar_reg&next=enter_code'], ['聊天補登 點數', 'jar_reg&next=savings'],
  ['我的活動', 'fm_events'], ['活動報名', 'fm_signup'], ['申請綁定', 'fm_bind'],
  ['我的優惠券', 'cp_list'], ['聯繫客服', 'shop_support'],
  ['換罐紀錄', 'jar_history'], ['本週優惠', 'shop_weekly'],
  ['百元以下', 'shop_category&category=budget'], ['團購專區', 'shop_category&category=group_buy'],
  ['我的訂單', 'fm_orders'], ['訂單查詢', 'fm_orders'], ['查詢訂單', 'fm_orders'],
  ['官網訂單', 'fm_web_orders'], ['網站訂單', 'fm_web_orders'],
  ['LINE 購物訂單', 'fm_line_orders'], ['LINE 購物單', 'fm_line_orders'], ['LINE 訂單', 'fm_line_orders'],
  ['換罐訂單', 'fm_refill_orders'], ['換罐預購紀錄', 'fm_refill_orders'],
]);

export type ParsedLineText =
  | { kind: 'main_menu' }
  | { kind: 'menu_action'; action: string }
  | { kind: 'jar_code'; code: string }
  | { kind: 'bind' }
  | { kind: 'bind_help' }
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

const BIND_RE = /^(?:綁定|绑定|bind)/i;
const MEMBER_LINK_RE = /^(?:連結既有會員|官網會員申請綁定|協助綁定官網會員|如何綁定|怎么绑定|怎麼綁定|如何绑定|怎麼綁|如何綁|我要綁定)$/;
const PICKUP_RE = /^(?:(?:補上|補綁|綁定|更換|選擇)(?:取貨|合作|換罐)?店家|補店|換店)$/;
const REDEEM_REWARD_RE = /^(?:兌換|兑换|換|redeem)\s*[：:\s]?\s*(.+)$/i;
const BALANCE_RE = /^(?:點數|点数|餘額|余额|balance|查點數|查点数|會員點數)$/i;
const SAVINGS_RE =
  /^(?:小金庫|金庫|罐罐存摺|我的存罐本|小銀行|罐罐|存罐記錄|我的罐罐|罐罐存款|會員資料與存罐紀錄|會員資料|存罐紀錄|毛孩罐庫|罐庫|點數折價券)$/i;
const HELP_RE = /^(?:說明|帮助|help|\?|？|指令|使用方法|存罐攻略|攻略|問問匠寵)$/i;
const PARTNER_APPLY_RE = /^(?:申請合作|合作申請|申請合作店家|申請成為合作店家)$/i;
const SHOP_HOME_RE = /^(?:買零食|線上購物|逛商品|購物|商城|買東西)$/i;
const SHOP_CART_RE = /^(?:購物車|查看購物車|我的購物車|結帳袋)$/i;
const BIND_HELP_RE =
  /^(?:開戶存罐罐|開戶|先認個人|幫毛孩開戶|加入會員|立即開戶|立刻開戶)$/i;
const GREETING_RE = /^(?:你好|您好|hi|hello|hey|哈囉|哈喽)$/i;
const STATUS_RE = /^(?:會員|会员|我的會員|我的会员|會員中心|会员中心|綁定狀態|绑定状态|我是誰|我是谁)$/i;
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
const COMIC_HOME_RE = /^(?:回家|還有很多故事)$/;
/** 換罐說明子選單（按鈕 displayText／使用者直接打字） */
const JAR_EXPLAIN_MENU_RE = /^換罐計劃是什麼$/;
const JAR_EXPLAIN_INTRO_RE = /^(?:什麼是換罐計劃？|什麼是換罐計劃|介紹)$/;
const JAR_EXPLAIN_FLOW_RE = /^流程$/;
const JAR_EXPLAIN_FAQ_RE = /^(?:毛爸媽常問|常見問題|Q&A|QA)$/i;
const JAR_ENTER_RE = /^(?:兌換序號|輸入序號)$/;
/** 介紹卡主 CTA：點擊後依當下開戶狀態分流 */
const JAR_START_RE = /^(?:開始換罐|我要換罐|換罐預購|線上預購換罐)$/;
/** 須先於「兌換 xxx」模糊規則，避免被拆成 redeem_reward */
const REDEEM_COUPON_RE =
  /^(?:點數換折價|換成美容折價|兌換優惠券|兌換優惠卷|兌換美容折價券|兌換店家折價券|兌換折價券)$/;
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

  const canonicalIntent = parseCanonicalLineIntent(text);
  if (canonicalIntent && canonicalIntent !== 'main_menu') {
    return { kind: LINE_ENTRIES[canonicalIntent].kind };
  }
  const action = TAB_TEXT.get(text);
  if (action) return { kind: 'menu_action', action };
  const receipt = /^換罐訂單\s+([a-zA-Z0-9]{4})$/.exec(text);
  if (receipt && previewOrdersIntent('fm_refill_orders')) {
    return { kind: 'menu_action', action: 'fm_refill_orders&tail=' + receipt[1] };
  }
  if (/^12[／/]27\s*活動報名(?:[＋+\s]|$)/.test(text)) {
    return { kind: 'menu_action', action: 'fm_signup_note' };
  }

  if (STATUS_RE.test(text)) return { kind: 'status' };
  if (PICKUP_RE.test(text)) return { kind: 'menu_action', action: 'fm_pickup' };
  if (MEMBER_LINK_RE.test(text)) return { kind: 'menu_action', action: 'fm_bind' };
  if (BIND_RE.test(text)) return { kind: 'bind' };

  // 保留舊版標題的解析結果，回覆統一由目前選單接手。
  if (COMIC_ROAM_RE.test(text)) return { kind: 'comic_roam' };
  if (COMIC_HOME_RE.test(text)) return { kind: 'comic_home' };
  if (canonicalIntent === 'main_menu') return { kind: 'main_menu' };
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
