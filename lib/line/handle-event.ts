import { createHash } from 'node:crypto';
import { getLineChatSession } from '@/lib/line/chat-session';
import { recordReceiptSource, timeLineRead } from '@/lib/line/webhook-timing';
import { readReceiptAction, trackedReceipt, type ReceiptSource } from './preview-point-trace';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
import { previewOrdersIntent } from './receipt-launch';
import { getStorePointsBalance } from '@/lib/jar-exchange/store-points';
import { redeemJarCode } from '@/lib/jar-exchange/redeem-code';
import { memberEntryMessages, memberReadRetry, registrationGate } from '@/lib/line/member-entry';
import { checkoutConversationIntent } from '@/lib/line/shop-checkout-input';
import { buildRedeemPickerMessages, parseLinePostbackData } from '@/lib/line/flex-menu';
import {
  buildJarAlreadyCreditedFlex,
  buildJarExplainTopicMessages,
  buildJarSuccessFlex,
} from '@/lib/line/flex-hubs';
import {
  getRefillPlanSettings,
  listActiveRefillFlavours,
} from '@/lib/jar-exchange/refill-flavours';
import {
  buildJarIntroMessages,
  buildRefillFlavoursListMessages,
} from '@/lib/line/refill-intro-flex';
import { canonicalizeParsedKind } from '@/lib/line/canonical-intents';
import {
  readLinePointsCard,
  resolveLineMemberContext,
} from '@/lib/line/member-context';
import {
  buildGuestWelcomeText,
  guestWelcomePromptMarks,
  LINE_HELP_TEXT,
} from '@/lib/line/messages';
import { getOnboardingPromptFlags } from '@/lib/line/prompt-throttle';
import { handleLinePostback } from '@/lib/line/postback-actions';
import { parseLineUserText } from '@/lib/line/parse-message';
import { handleRegisterFlowMessage, startRegisterFlow } from '@/lib/line/register-from-chat';
import {
  handleJibaUnboxMessage,
  isJibaUnboxSessionActive,
} from '@/lib/line/campaigns/jiba-unbox/flow';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { replyMenuHub } from '@/lib/line/reply-menu';
import { checkLineRateLimit } from '@/lib/line/rate-limit';
import {
  isPassiveAutoReply,
  replyTriggerOnce,
} from '@/lib/line/trigger-throttle';
import {
  listActiveRewardsForLine,
} from '@/lib/line/reward-menu';
import { prisma } from '@/lib/prisma';
import { SESSION_BYPASS_KINDS } from '@/lib/line/session-leave';
import {
  buildShopFallbackMessages,
  buildShopProductMessages,
} from '@/lib/line/shop-flex';
import { getLineShopCartMessages, handleLineShopMessage, listCheckoutReadyLineShopProducts, pauseLineShopForNavigation } from '@/lib/line/shop-checkout';

type LineMessageEvent = {
  type: 'message';
  webhookEventId?: string;
  message: { type: string; id: string; text?: string };
  source: { type: string; userId?: string };
  replyToken: string;
};

type LinePostbackEvent = {
  type: 'postback';
  webhookEventId?: string;
  postback: { data: string };
  source: { type: string; userId?: string };
  replyToken: string;
};

type LineFollowEvent = {
  type: 'follow';
  webhookEventId?: string;
  source: { type: string; userId?: string };
  replyToken: string;
};

export type LineWebhookEvent =
  | LineMessageEvent
  | LinePostbackEvent
  | LineFollowEvent
  | { type: string; replyToken?: string };

// 這些入口會讀出個人會員、歷史序號或上次購物車，群組只提示私訊。
const PERSONAL_MENU_ACTIONS = new Set([
  'shop_support', 'staff_done', 'fm_signup_note', 'fm_line_orders', 'fm_bind', 'fm_bind_check', 'fm_pickup', 'partner_apply', 'partner_support',
  'fm_club', 'fm_card', 'jar_member', 'jar_vault', 'vault', 'jar_history',
  'fm_shop', 'shop_home', 'shop_cart', 'jar_start', 'jar_enter', 'jar_reg', 'reg',
  'store', 'sp', 'reg_ok', 'reg_no', 'bind_help', 'bind', 'balance',
]);
const PRIVATE_MENU_HINT = '請在匠寵的一對一聊天室查詢會員、訂單或購物車。';
const privateMenu = (action: string) => PERSONAL_MENU_ACTIONS.has(action) || previewOrdersIntent(action);

// Only the isolated test branch may opt into the hidden receipt action.
function traceReceiptButtons() {
  return process.env.VERCEL_ENV === 'preview' && process.env.LINE_LOGIN_CHANNEL_ID?.trim() === '2011004252'
    && previewOrdersIntent('fm_refill_orders') && isIsolatedPreview();
}

function receiptForChat(card: ReturnType<typeof buildJarSuccessFlex>, source: ReceiptSource) {
  return traceReceiptButtons() ? trackedReceipt(card, source) : card;
}

async function replyPoints(replyToken: string, lineUserId: string) {
  const [snapshot] = await Promise.all([
    readLinePointsCard(lineUserId),
    pauseLineShopForNavigation(lineUserId, true),
  ]).catch(() => [null] as const);
  await replyLineMessage(replyToken, snapshot
    ? await memberEntryMessages(snapshot.member, 'savings', { points: snapshot })
    : memberReadRetry('savings'));
}

export async function handleLineWebhookEvent(event: LineWebhookEvent): Promise<void> {
  if (event.type === 'follow' && 'replyToken' in event && event.replyToken) {
    const follow = event as LineFollowEvent;
    if (!follow.source?.userId) return;
    const lineUserId = follow.source.userId;
    await replyTriggerOnce(lineUserId, 'welcome', async () => {
      const [promptFlags, member] = await Promise.all([
        getOnboardingPromptFlags(lineUserId),
        resolveLineMemberContext(lineUserId).catch(() => null),
      ]);
      if (!member) return replyLineMessage(event.replyToken!, memberReadRetry('profile'));
      await replyMenuHub(event.replyToken!, lineUserId, {
        body: buildGuestWelcomeText(promptFlags),
        registered: member.state !== 'guest',
        promptFlags,
        bodyPromptMarks: guestWelcomePromptMarks(promptFlags),
        alwaysReplyBody: false,
      });
    });
    return;
  }

  if (event.type === 'postback' && 'replyToken' in event && event.replyToken) {
    const pb = event as LinePostbackEvent;
    const lineUserId = pb.source?.userId;
    if (!lineUserId) return;

    const rl = checkLineRateLimit(`line:user:${lineUserId}`, { limit: 30, windowMs: 60_000 });
    if (!rl.ok) {
      await replyLineText(pb.replyToken, '操作有點密，晚點再試。');
      return;
    }

    const params = parseLinePostbackData(pb.postback.data);
    const action = params.getAll('jd').length === 1 ? params.get('jd') : null;
    if (action && privateMenu(action) && pb.source.type !== 'user') {
      await replyLineText(pb.replyToken, PRIVATE_MENU_HINT);
      return;
    }
    if ((action?.startsWith('cp_') || action === 'rd' || action === 'jar_rewards' || action === 'redeem') && pb.source.type !== 'user') {
      await replyLineText(pb.replyToken, '請在匠寵的一對一聊天室查看點數與折價券。');
      return;
    }
    if (action === 'cp_points') {
      const receipt = traceReceiptButtons() && readReceiptAction(pb.postback.data);
      if (receipt) recordReceiptSource(receipt.receipt);
      return replyPoints(pb.replyToken, lineUserId);
    }
    await handleLinePostback(pb.replyToken, lineUserId, pb.postback.data);
    return;
  }

  if (event.type !== 'message') return;
  const msgEvent = event as LineMessageEvent;
  if (msgEvent.message.type !== 'text' || !msgEvent.message.text) return;

  const lineUserId = msgEvent.source.userId;
  const replyToken = msgEvent.replyToken;
  if (!lineUserId || !replyToken) return;

  const rl = checkLineRateLimit(`line:user:${lineUserId}`, { limit: 30, windowMs: 60_000 });
  if (!rl.ok) {
    await replyLineText(replyToken, '操作有點密，晚點再試。');
    return;
  }

  const parsed = parseLineUserText(msgEvent.message.text);
  const intentHint = checkoutConversationIntent(msgEvent.message.text);
  const wantsStaff = intentHint === 'support';
  const wantsHelp = parsed.kind === 'help' || /^(?:幫助|協助|怎麼填|怎麼繼續|下一步)$/u.test(msgEvent.message.text.trim());
  const leaveStaff = /^(?:結束留言|結束客服|返回原流程)$/u.test(msgEvent.message.text.trim());
  if (parsed.kind === 'partner_apply' || wantsStaff || leaveStaff) {
    if (msgEvent.source.type !== 'user') return replyLineText(replyToken, PRIVATE_MENU_HINT);
    return handleLinePostback(replyToken, lineUserId,
      leaveStaff ? 'jd=staff_done' : wantsStaff ? 'jd=shop_support' : 'jd=partner_apply');
  }
  // Staff messages may contain a phone number, a serial or even the exact
  // transfer syntax. Keep them out of every collector and transaction.
  let activeFlow: string | null | undefined;
  if (['unknown', 'greeting', 'jar_code', 'help', 'redeem_reward'].includes(parsed.kind)) {
    if (msgEvent.source.type !== 'user') {
      if (parsed.kind === 'unknown' || parsed.kind === 'greeting') return;
      return replyLineText(replyToken, PRIVATE_MENU_HINT);
    }
    try {
      const session = await timeLineRead(() => getLineChatSession(lineUserId));
      activeFlow = session?.flow ?? null;
      if (activeFlow === 'support') {
        if (wantsHelp || parsed.kind === 'jar_code' || intentHint ||
            /^(?:LINE-\d+|查看付款資訊)/i.test(msgEvent.message.text.trim())) {
          return replyLineText(replyToken, '目前是客服留言，沒有執行交易或登錄序號。輸入「結束留言」即可繼續。');
        }
        return;
      }
    } catch {
      return replyLineText(replyToken, '暫時無法確認對話進度，請稍後輸入「說明」再繼續。');
    }
  }
  if (wantsHelp) {
    if (msgEvent.source.type !== 'user') return replyLineText(replyToken, PRIVATE_MENU_HINT);
    try {
      if (activeFlow === 'register' && await handleRegisterFlowMessage(replyToken, lineUserId, msgEvent.message.text, true)) return;
    } catch {
      return replyLineText(replyToken, '暫時無法讀取註冊進度，請稍後再輸入「說明」。');
    }
    const member = await resolveLineMemberContext(lineUserId).catch(() => null);
    if (!member) return replyLineMessage(replyToken, memberReadRetry('profile'));
    return replyMenuHub(replyToken, lineUserId, {
      body: LINE_HELP_TEXT, registered: Boolean(member.customer), alwaysReplyBody: true,
    });
  }
  if (msgEvent.source.type !== 'user' && (parsed.kind === 'status' || parsed.kind === 'jar_code' ||
      privateMenu(parsed.kind === 'menu_action' ? parsed.action.split('&')[0] : parsed.kind))) {
    await replyLineText(replyToken, PRIVATE_MENU_HINT);
    return;
  }
  if ((['savings', 'redeem_coupon', 'redeem_reward', 'rewards_list'].includes(parsed.kind) ||
      (parsed.kind === 'menu_action' && parsed.action === 'cp_list')) && msgEvent.source.type !== 'user') {
    await replyLineText(replyToken, '請在匠寵的一對一聊天室查看點數。');
    return;
  }
  if (parsed.kind === 'savings' || parsed.kind === 'balance') return replyPoints(replyToken, lineUserId);
  if (parsed.kind === 'bind') return handleLinePostback(replyToken, lineUserId, 'jd=fm_bind');
  if (parsed.kind === 'menu_action') return handleLinePostback(replyToken, lineUserId, 'jd=' + parsed.action);
  if (parsed.kind === 'status') return handleLinePostback(replyToken, lineUserId, 'jd=jar_member');
  if (parsed.kind === 'shop_home') return handleLinePostback(replyToken, lineUserId, 'jd=shop_home');
  if (parsed.kind === 'jar_start' || parsed.kind === 'jar_enter' || parsed.kind === 'jar_stores') {
    return handleLinePostback(replyToken, lineUserId, 'jd=' + parsed.kind);
  }
  if (parsed.kind === 'redeem_coupon') {
    return handleLinePostback(replyToken, lineUserId, 'jd=cp_groom');
  }

  if (parsed.kind === 'redeem_reward') {
    // A legacy number or code is a selection, never an instruction to spend points.
    return handleLinePostback(replyToken, lineUserId, `jd=rd&i=${encodeURIComponent(parsed.target)}`);
  }

  const canonicalHubIntent = canonicalizeParsedKind(parsed.kind);
  const bypassSession = SESSION_BYPASS_KINDS.has(parsed.kind);
  if (bypassSession || canonicalHubIntent) {
    await pauseLineShopForNavigation(lineUserId, canonicalHubIntent === 'main_menu');
  }
  if (parsed.kind === 'shop_cart') {
    await replyLineMessage(replyToken, await getLineShopCartMessages(lineUserId), { lineUserId });
    return;
  }

  try {
    if (await handleLineShopMessage(
      replyToken, lineUserId, msgEvent.message.text,
      activeFlow === 'shop' && (parsed.kind === 'unknown' || parsed.kind === 'greeting'),
    )) {
      return;
    }
  } catch (err) {
    console.error('[line/shop] checkout flow failed');
    await replyLineText(replyToken, '結帳剛剛卡住，資料沒有遺失。請再回覆一次。');
    return;
  }

  // 文字與按鈕共用同一組可在 LINE 結帳的商品。
  if (parsed.kind === 'shop_category') {
    const category = parsed.category;
    let products;
    try {
      products = await listCheckoutReadyLineShopProducts(category);
    } catch (err) {
      console.error('[line] Shopify catalog unavailable');
      await replyLineMessage(replyToken, buildShopFallbackMessages(category), {
        lineUserId,
      });
      return;
    }
    await replyLineMessage(replyToken, buildShopProductMessages(category, products), {
      lineUserId,
    });
    return;
  }

  // 舊世界捷徑只保留為入口轉接，不再輸出舊 comic/world 卡片。
  if (canonicalHubIntent === 'refill_plan' || canonicalHubIntent === 'main_menu') {
    try {
      if (canonicalHubIntent === 'refill_plan') {
        const member = await resolveLineMemberContext(lineUserId).catch(() => null);
        if (!member) return replyLineMessage(replyToken, memberReadRetry('refill'));
        const messages = await memberEntryMessages(member, 'refill', { compactRefill: true });
        if (messages.length) {
          await replyLineMessage(replyToken, messages, { lineUserId });
          return;
        }
        await replyLineMessage(replyToken, await buildJarIntroMessages({ registered: member.state !== 'guest' }), {
          lineUserId,
        });
      } else {
        await replyMenuHub(replyToken, lineUserId, {
          body: '選一個想處理的功能，我會接著帶你完成。',
          explicitMenu: true,
        });
      }
    } catch (err) {
      console.error('[line] canonical hub reply failed', parsed.kind);
      const safeText =
        canonicalHubIntent === 'refill_plan'
          ? '暫時無法查詢換罐資料，請稍後再點「換罐計畫」。'
          : '選單剛卡一下，再點一次，或直接打字跟我說要什麼。';
      try {
        await replyLineText(replyToken, safeText);
      } catch (err2) {
        console.error('[line] rich-menu text fallback failed');
        throw err;
      }
    }
    return;
  }

  // 換罐選單捷徑（介紹／Q&A／開戶…）：略過開箱／開戶 session
  // 否則開箱「選門市」會把「介紹」當成店名候選
  if (!bypassSession && parsed.kind !== 'jar_code') {
    // 開戶進行中優先於開箱：暱稱／手機不可被 CONFIRM_STORE 吃掉
    try {
      if (msgEvent.source.type === 'user' && (activeFlow === undefined || activeFlow === 'register') &&
          await handleRegisterFlowMessage(replyToken, lineUserId, msgEvent.message.text)) {
        return;
      }
    } catch {
      return replyLineText(replyToken, '暫時無法確認註冊進度，請稍後輸入「說明」再繼續。');
    }

    // 開箱對話以 DB session 為準；campaign 表未就緒時不得讓整段 webhook 掛掉
    try {
      if (await isJibaUnboxSessionActive(lineUserId)) {
        if (
          await handleJibaUnboxMessage(
            replyToken,
            lineUserId,
            msgEvent.message.text,
            msgEvent.message.id,
          )
        ) {
          return;
        }
      }
    } catch (err) {
      console.error('[line] jiba session gate failed');
    }
  }

  if (isPassiveAutoReply(parsed.kind)) {
    return;
  }

  // 介紹／FAQ／口味：先回內容（讀取有短 TTL 快取、不再 seed），會員查詢並行
  if (
    parsed.kind === 'jar_explain_intro' ||
    parsed.kind === 'jar_explain' ||
    parsed.kind === 'jar_explain_flow' ||
    parsed.kind === 'jar_explain_faq' ||
    parsed.kind === 'refill_flavours' ||
    parsed.kind === 'refill_price'
  ) {
    try {
      if (parsed.kind === 'jar_explain_flow') {
        await replyLineMessage(replyToken, await buildJarExplainTopicMessages('flow'), {
          lineUserId,
        });
        return;
      }
      if (parsed.kind === 'jar_explain_faq') {
        await replyLineMessage(replyToken, await buildJarExplainTopicMessages('faq'), {
          lineUserId,
        });
        return;
      }
      if (parsed.kind === 'refill_flavours') {
        await replyLineMessage(replyToken, await buildRefillFlavoursListMessages(), {
          lineUserId,
        });
        return;
      }
      if (parsed.kind === 'refill_price') {
        const settings = await getRefillPlanSettings();
        await replyLineText(
          replyToken,
          [
            '換罐價格',
            '',
            `第一罐 NT$${settings.firstJarPrice}`,
            `帶一個匠寵空罐換新罐 NT$${settings.exchangePrice}`,
            '',
            '換罐價必須一罐換一罐；沒有空罐時使用第一罐價格。',
          ].join('\n'),
        );
        return;
      }

      // 會員查詢與口味／設定讀取並行（讀取有 60s 快取、不再 seed）
      const [member] = await Promise.all([
        resolveLineMemberContext(lineUserId).catch(() => null),
        getRefillPlanSettings(),
        listActiveRefillFlavours(),
      ]);
      if (!member) return replyLineMessage(replyToken, memberReadRetry('refill'));
      await replyLineMessage(
        replyToken,
        await buildJarIntroMessages({ registered: member.state !== 'guest' }),
        { lineUserId },
      );
      return;
    } catch (err) {
      console.error('[line] jar explain fast path failed', parsed.kind);
      throw err;
    }
  }

  if (parsed.kind === 'bind_help') return startRegisterFlow(replyToken, lineUserId);
  const member = await resolveLineMemberContext(lineUserId).catch(() => null);
  const intent = parsed.kind === 'jar_code' ? 'enter_code' : parsed.kind === 'rewards_list' ? 'savings' : 'profile';
  if (!member) return replyLineMessage(replyToken, memberReadRetry(intent));
  const customer = member.customer;
  if (parsed.kind === 'rewards_list') {
    const gate = registrationGate(member, 'savings');
    if (gate || !customer) return replyLineMessage(replyToken, gate ?? memberReadRetry('savings'));
    const [rewards, balance] = await Promise.all([
      listActiveRewardsForLine(),
      getStorePointsBalance(prisma, customer.id, customer.storeId, customer.signupStore),
    ]);
    await replyLineMessage(replyToken, buildRedeemPickerMessages(rewards, balance));
    return;
  }

  if (parsed.kind === 'jar_code') {
    const gate = registrationGate(member, 'enter_code');
    if (gate || !customer) return replyLineMessage(replyToken, gate ?? memberReadRetry('enter_code'));

    const lineMessageId = 'message' in event ? event.message.id : undefined;
    const trace = (id?: string) => id ? createHash('sha256').update('line-jar:' + id).digest('hex').slice(0, 20) : undefined;
    const result = await redeemJarCode(customer.id, parsed.code, undefined, { includeTotalBalance: true });
    if (!result.ok) {
      console.info('[line/jar-redeem]', {
        messageRef: trace(lineMessageId),
        status: result.status,
        outcome: result.alreadyCredited ? 'already_credited' : 'rejected',
      });
      if (result.alreadyCredited && msgEvent.source.type === 'user') {
        // The original credit may be old. Recheck this sender's current membership
        // and both balances together, without reusing any historical balance.
        const snapshot = await readLinePointsCard(lineUserId).catch(() => null);
        const current = snapshot?.member;
        if (!snapshot || current?.state !== 'member_ready' || current.lineUserId !== lineUserId ||
            current.customer.id !== customer.id || current.customer.storeId !== customer.storeId ||
            current.customer.signupStore !== customer.signupStore) {
          return replyLineMessage(replyToken, memberReadRetry('savings'));
        }
        await replyLineMessage(replyToken, [receiptForChat(buildJarAlreadyCreditedFlex({
          pointsBalance: snapshot.storePointsBalance, totalPointsBalance: snapshot.pointsBalance,
        }), 'repeat')]);
        return;
      }
      await replyLineText(replyToken, result.error);
      return;
    }
    console.info('[line/jar-redeem]', {
      messageRef: trace(lineMessageId),
      ledgerRef: trace(result.ledgerId),
      outcome: 'success',
    });
    // The transaction already returned the new balance. Do not query another
    // snapshot or send a second receipt after the point has been recorded.
    await replyLineMessage(replyToken, [
      receiptForChat(buildJarSuccessFlex({
        pointsEarned: result.pointsEarned, pointsBalance: result.balanceAfter, totalPointsBalance: result.totalBalanceAfter,
      }), 'earned'),
    ]);
    return;
  }
}
