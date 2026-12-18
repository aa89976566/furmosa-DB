import { getPointsBalance } from '@/lib/jar-exchange/points';
import { redeemJarCode } from '@/lib/jar-exchange/redeem-code';
import { redeemRewardForCustomer } from '@/lib/jar-exchange/redeem-reward';
import { getJarExchangeStatsForCustomer } from '@/lib/jar-exchange/stats';
import { bindLineUserToCustomer } from '@/lib/line/bind-customer';
import { JAR_ENTER_BLOCKED_GUEST } from '@/lib/line/brand-worlds';
import { clearLineChatSession, getLineChatSession } from '@/lib/line/chat-session';
import { buildJarLiffCtaMessages } from '@/lib/line/comic-menu';
import {
  formatJarDepositSuccessMessage,
  formatQuickBalanceMessage,
  rewardProgress,
} from '@/lib/line/jar-deposit-copy';
import { buildRedeemPickerMessages, parseLinePostbackData } from '@/lib/line/flex-menu';
import {
  buildJarAlreadyCreditedFlex,
  buildJarExplainTopicMessages,
  buildJarStartMessages,
  buildJarSuccessFlex,
  buildMemberHubMessages,
  buildPartnerApplyMessages,
  buildPointsCouponsMessages,
  buildRegisterGateMessages,
} from '@/lib/line/flex-hubs';
import {
  getRefillPlanSettings,
  listActiveRefillFlavours,
} from '@/lib/jar-exchange/refill-flavours';
import {
  buildJarIntroMessages,
  buildRefillFlavoursListMessages,
} from '@/lib/line/refill-intro-flex';
import { getLiffUrlIfConfigured } from '@/lib/line/liff-config';
import { canonicalizeParsedKind } from '@/lib/line/canonical-intents';
import {
  resolveLineMemberContext,
  type LineMemberCustomer,
} from '@/lib/line/member-context';
import {
  buildGuestWelcomeText,
  guestWelcomePromptMarks,
  LINE_BIND_HELP_TEXT,
  LINE_HELP_TEXT,
  lineBindRequiredText,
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
import { replyLineTextWithMenu, replyMenuHub } from '@/lib/line/reply-menu';
import { checkLineRateLimit } from '@/lib/line/rate-limit';
import {
  isPassiveAutoReply,
  replyTriggerOnce,
} from '@/lib/line/trigger-throttle';
import {
  formatRewardMenuText,
  listActiveRewardsForLine,
  resolveRewardFromLineInput,
} from '@/lib/line/reward-menu';
import { prisma } from '@/lib/prisma';
import { SESSION_BYPASS_KINDS } from '@/lib/line/session-leave';
import {
  buildShopFallbackMessages,
  buildShopProductMessages,
} from '@/lib/line/shop-flex';
import { currentShopHomeMessages, getLineShopCartMessages, handleLineShopMessage, listCheckoutReadyLineShopProducts, pauseLineShopForNavigation } from '@/lib/line/shop-checkout';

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

type BoundCustomer = LineMemberCustomer;

async function replyPoints(replyToken: string, lineUserId: string) {
  const member = await resolveLineMemberContext(lineUserId).catch(() => null);
  if (!member) {
    await replyLineText(replyToken, '目前無法查詢點數，請稍後再試，不用重新註冊。');
    return;
  }
  const customer = member.customer;
  if (!customer) {
    await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
      returnIntent: 'profile', reason: 'savings',
    }));
    return;
  }
  // Read only what this card shows. Neither the button nor prior messages supply a balance.
  const [pointsBalance, jarsDeposited] = await Promise.all([
    getPointsBalance(prisma, customer.id),
    prisma.jarCode.count({ where: { redeemedByCustomerId: customer.id, status: 'used' } }),
  ]);
  const messages = buildPointsCouponsMessages({
    customerName: customer.name, customerCode: customer.customerId,
    storeId: member.storeId, storeName: member.storeName, pointsBalance, jarsDeposited,
  });
  if (member.state === 'member_missing_store') {
    messages.push(...buildRegisterGateMessages(undefined, {
      mode: 'complete_store', registerLiffUrl: getLiffUrlIfConfigured('register'), returnIntent: 'profile',
    }));
  }
  await replyLineMessage(replyToken, messages);
}

async function loadVaultSnapshot(customer: BoundCustomer) {
  const [stats, recent] = await Promise.all([
    getJarExchangeStatsForCustomer(customer.id),
    prisma.jarCode.findMany({
      where: { redeemedByCustomerId: customer.id, status: 'used' },
      orderBy: { redeemedAt: 'desc' },
      take: 5,
      select: { code: true },
    }),
  ]);
  return {
    customerName: customer.name,
    customerCode: customer.customerId,
    pointsBalance: stats.pointsBalance,
    jarsDeposited: stats.codesRedeemed,
    recentCodes: recent.map((r) => r.code),
    petName: customer.petName ?? null,
    storeId: customer.storeId ?? customer.signupStore ?? null,
    storeName: customer.storeName ?? null,
  };
}

export async function handleLineWebhookEvent(event: LineWebhookEvent): Promise<void> {
  if (event.type === 'follow' && 'replyToken' in event && event.replyToken) {
    const follow = event as LineFollowEvent;
    if (!follow.source?.userId) return;
    const lineUserId = follow.source.userId;
    await replyTriggerOnce(lineUserId, 'welcome', async () => {
      const [promptFlags, member] = await Promise.all([
        getOnboardingPromptFlags(lineUserId),
        resolveLineMemberContext(lineUserId).catch((err) => {
          console.error('[line] find member on follow failed', err);
          return { state: 'guest' as const, customer: null, storeId: null, storeName: null };
        }),
      ]);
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

    const action = parseLinePostbackData(pb.postback.data).get('jd');
    if (action?.startsWith('cp_') && pb.source.type !== 'user') {
      await replyLineText(pb.replyToken, '請在匠寵的一對一聊天室查看點數與折價券。');
      return;
    }
    if (action === 'cp_points') return replyPoints(pb.replyToken, lineUserId);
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
  if ((parsed.kind === 'savings' || parsed.kind === 'redeem_coupon') && msgEvent.source.type !== 'user') {
    await replyLineText(replyToken, '請在匠寵的一對一聊天室查看點數。');
    return;
  }
  if (parsed.kind === 'savings') return replyPoints(replyToken, lineUserId);

  if (parsed.kind === 'shop_cart' || parsed.kind === 'shop_home') {
    const messages = await getLineShopCartMessages(lineUserId, parsed.kind === 'shop_home');
    await replyLineMessage(replyToken, [...messages, ...(parsed.kind === 'shop_home' ? await currentShopHomeMessages() : [])], { lineUserId });
    return;
  }

  try {
    if (await handleLineShopMessage(
      replyToken, lineUserId, msgEvent.message.text,
      parsed.kind === 'unknown' || parsed.kind === 'greeting',
    )) {
      return;
    }
  } catch (err) {
    console.error('[line/shop] checkout flow failed', err);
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
      console.error('[line] Shopify catalog unavailable', err);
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
  const canonicalHubIntent = canonicalizeParsedKind(parsed.kind);
  if (canonicalHubIntent === 'refill_plan' || canonicalHubIntent === 'main_menu') {
    try {
      const session = await getLineChatSession(lineUserId);
      if (session?.flow === 'shop') {
        await pauseLineShopForNavigation(lineUserId);
      } else {
        await clearLineChatSession(lineUserId);
      }
      if (canonicalHubIntent === 'refill_plan') {
        const messages = buildJarLiffCtaMessages();
        if (messages.length) {
          await replyLineMessage(replyToken, messages, { lineUserId });
          return;
        }
      }
      const member = await resolveLineMemberContext(lineUserId).catch((err) => {
        console.error('[line] find member on canonical hub failed', err);
        return { state: 'guest' as const, customer: null, storeId: null, storeName: null };
      });
      if (canonicalHubIntent === 'refill_plan') {
        await replyLineMessage(replyToken, await buildJarIntroMessages({ registered: member.state !== 'guest' }), {
          lineUserId,
        });
      } else {
        await replyMenuHub(replyToken, lineUserId, {
          body: '選一個想處理的功能，我會接著帶你完成。',
          registered: member.state !== 'guest',
          alwaysReplyBody: true,
        });
      }
    } catch (err) {
      console.error('[line] canonical hub reply failed', parsed.kind, err);
      const safeText =
        canonicalHubIntent === 'refill_plan'
          ? '換罐計劃在這裡～回「換罐計劃是什麼」或「開戶」也可以繼續喔。'
          : '選單剛卡一下，再點一次，或直接打字跟我說要什麼。';
      try {
        await replyLineText(replyToken, safeText);
      } catch (err2) {
        console.error('[line] rich-menu text fallback failed', err2);
        throw err;
      }
    }
    return;
  }

  // 換罐選單捷徑（介紹／Q&A／開戶…）：略過開箱／開戶 session
  // 否則開箱「選門市」會把「介紹」當成店名候選
  const bypassSession = SESSION_BYPASS_KINDS.has(parsed.kind);
  if (bypassSession) {
    // bind_help（立即開戶）會建立 register session，不可先 clear 掉
    if (parsed.kind !== 'bind_help') {
      await clearLineChatSession(lineUserId).catch((err) => {
        console.error('[line] clear session on jar shortcut failed', err);
      });
    }
  } else {
    // 開戶進行中優先於開箱：暱稱／手機不可被 CONFIRM_STORE 吃掉
    try {
      if (await handleRegisterFlowMessage(replyToken, lineUserId, msgEvent.message.text)) {
        return;
      }
    } catch (err) {
      console.error('[line] register flow gate failed', err);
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
      console.error('[line] jiba session gate failed', err);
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
        resolveLineMemberContext(lineUserId).catch((err) => {
          console.error('[line] findCustomerByLineUserId failed; treat as guest', err);
          return { state: 'guest' as const, customer: null, storeId: null, storeName: null };
        }),
        getRefillPlanSettings(),
        listActiveRefillFlavours(),
      ]);
      await replyLineMessage(
        replyToken,
        await buildJarIntroMessages({ registered: member.state !== 'guest' }),
        { lineUserId },
      );
      return;
    } catch (err) {
      console.error('[line] jar explain fast path failed', parsed.kind, err);
      throw err;
    }
  }

  // DB 短暫異常時仍要能回功能訊息，不可整段掉進兜底句
  let member: Awaited<ReturnType<typeof resolveLineMemberContext>> = {
    state: 'guest', customer: null, storeId: null, storeName: null,
  };
  try {
    member = await resolveLineMemberContext(lineUserId);
  } catch (err) {
    console.error('[line] findCustomerByLineUserId failed; treat as guest', err);
  }
  const customer = member.customer;
  const registered = Boolean(customer);
  if (parsed.kind === 'jar_start') {
    if (member.state === 'member_missing_store') {
      await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
        mode: 'complete_store',
        registerLiffUrl: getLiffUrlIfConfigured('register'),
        returnIntent: 'refill',
      }));
      return;
    }
    await replyLineMessage(
      replyToken,
      buildJarStartMessages({
        registered,
        customerName: customer?.name ?? null,
        refillLiffUrl: getLiffUrlIfConfigured('refill'),
      }),
      { lineUserId },
    );
    return;
  }
  if (parsed.kind === 'jar_enter') {
    await handleLinePostback(replyToken, lineUserId, 'jd=jar_enter');
    return;
  }
  if (parsed.kind === 'redeem_coupon') {
    // 與 postback jd=cp_groom 同一套換罐店家折價券兌換
    await handleLinePostback(replyToken, lineUserId, 'jd=cp_groom');
    return;
  }
  if (parsed.kind === 'jar_stores') {
    // 與 postback jd=jar_stores 同一套清單（不列折價金額）
    await handleLinePostback(replyToken, lineUserId, 'jd=jar_stores');
    return;
  }

  if (parsed.kind === 'help') {
    await replyTriggerOnce(lineUserId, 'help', async () => {
      await replyMenuHub(replyToken, lineUserId, {
        body: LINE_HELP_TEXT,
        registered,
        alwaysReplyBody: true,
      });
    });
    return;
  }

  if (parsed.kind === 'partner_apply') {
    await replyLineMessage(replyToken, buildPartnerApplyMessages());
    return;
  }

  if (parsed.kind === 'bind_help') {
    await startRegisterFlow(replyToken, lineUserId);
    return;
  }

  if (parsed.kind === 'status') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
        returnIntent: 'profile',
        reason: 'profile',
      }));
      return;
    }
    const snapshot = await loadVaultSnapshot(customer);
    const messages = buildMemberHubMessages(snapshot, {
      refillLiffUrl: getLiffUrlIfConfigured('refill'),
    });
    if (member.state === 'member_missing_store') {
      messages.push(...buildRegisterGateMessages(undefined, {
        mode: 'complete_store',
        registerLiffUrl: getLiffUrlIfConfigured('register'),
        returnIntent: 'profile',
      }));
    }
    await replyLineMessage(replyToken, messages);
    return;
  }

  if (parsed.kind === 'bind') {
    const result = await bindLineUserToCustomer(lineUserId, parsed.identifier);
    if (!result.ok) {
      await replyLineText(replyToken, result.error);
      return;
    }
    await replyLineTextWithMenu(
      replyToken,
      lineUserId,
      `開戶對上了！\n${result.customerName}\n\n罐底 8 碼直接傳上來。`,
      { registered: true },
    );
    return;
  }

  if (parsed.kind === 'balance') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(lineBindRequiredText()));
      return;
    }
    await replyLineTextWithMenu(
      replyToken,
      lineUserId,
      formatQuickBalanceMessage(await loadVaultSnapshot(customer)),
      { registered: true },
    );
    return;
  }

  if (parsed.kind === 'rewards_list') {
    const rewards = await listActiveRewardsForLine();
    if (!customer) {
      await replyMenuHub(replyToken, lineUserId, {
        body: `${formatRewardMenuText(rewards)}\n\n⚠️ 先開戶才能換。`,
        registered: false,
        alwaysReplyBody: true,
      });
      return;
    }
    const stats = await getJarExchangeStatsForCustomer(customer.id);
    await replyLineMessage(replyToken, buildRedeemPickerMessages(rewards, stats.pointsBalance));
    return;
  }

  if (parsed.kind === 'redeem_reward') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(lineBindRequiredText()));
      return;
    }
    const rewards = await listActiveRewardsForLine();
    const reward = await resolveRewardFromLineInput(parsed.target, rewards);
    if (!reward) {
      const snapshot = await loadVaultSnapshot(customer);
      await replyLineText(
        replyToken,
        `找不到「${parsed.target}」。\n\n${formatRewardMenuText(rewards, snapshot.pointsBalance)}`,
      );
      return;
    }
    const result = await redeemRewardForCustomer(customer.id, reward.id);
    if (!result.ok) {
      await replyLineText(replyToken, result.error);
      return;
    }
    await replyLineTextWithMenu(
      replyToken,
      lineUserId,
      `換到了：${reward.rewardName}\n花 ${result.pointsSpent} 點，剩 ${result.balanceAfter}\n券碼：${result.couponCode}`,
      { registered: true },
    );
    return;
  }

  if (parsed.kind === 'jar_code') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(JAR_ENTER_BLOCKED_GUEST));
      return;
    }

    const lineMessageId = 'message' in event ? event.message.id : undefined;
    const result = await redeemJarCode(customer.id, parsed.code);
    if (!result.ok) {
      console.info('[line/jar-redeem]', {
        messageId: lineMessageId,
        lineUserId,
        customerId: customer.id,
        codeSuffix: parsed.code.slice(-4),
        status: result.status,
        outcome: result.alreadyCredited ? 'already_credited' : 'rejected',
      });
      if (result.alreadyCredited && msgEvent.source.type === 'user') {
        const balance = await getPointsBalance(prisma, customer.id);
        await replyLineMessage(replyToken, [buildJarAlreadyCreditedFlex(balance)]);
        return;
      }
      await replyLineText(replyToken, result.error);
      return;
    }
    console.info('[line/jar-redeem]', {
      messageId: lineMessageId,
      lineUserId,
      customerId: customer.id,
      codeSuffix: result.code.slice(-4),
      ledgerId: result.ledgerId,
      pointsEarned: result.pointsEarned,
      balanceAfter: result.balanceAfter,
      outcome: 'success',
    });
    const snapshot = await loadVaultSnapshot(customer);
    const { progressLine } = rewardProgress(result.balanceAfter);
    await replyLineMessage(replyToken, [
      {
        type: 'text',
        text: formatJarDepositSuccessMessage({
          ...snapshot,
          pointsBalance: result.balanceAfter,
          pointsEarnedThisTime: result.pointsEarned,
          code: result.code,
        }),
      },
      buildJarSuccessFlex({
        code: result.code,
        pointsEarned: result.pointsEarned,
        pointsBalance: result.balanceAfter,
        jarsDeposited: snapshot.jarsDeposited,
        progressLine,
      }),
    ]);
    return;
  }
}
