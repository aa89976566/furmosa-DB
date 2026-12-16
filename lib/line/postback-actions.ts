import { GROOMING_COUPON_POINTS, getRefillStoreCouponDiscount } from '@/lib/coupons/constants';
import {
  listCouponsForCustomer,
  redeemGroomingCouponForCustomer,
} from '@/lib/coupons/service';
import { redeemRewardForCustomer } from '@/lib/jar-exchange/redeem-reward';
import { getPointsSnapshot } from '@/lib/jar-exchange/points';
import { claimLineRewardDecision, makeLineRewardReview, STALE_REVIEW } from '@/lib/jar-exchange/line-reward-review';
import { getJarExchangeStatsForCustomer } from '@/lib/jar-exchange/stats';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import {
  BRAND_STORY,
  JAR_ENTER_BLOCKED_GUEST,
} from '@/lib/line/brand-worlds';
import {
  handleJibaUnboxPostback,
} from '@/lib/line/campaigns/jiba-unbox/flow';
import {
  buildCouponListMessages,
  buildGiftConfirmMessages,
  buildGroomingRedeemConfirmMessages,
  buildRewardReceiptMessages,
  buildStoreReceiptMessages,
  couponReviewTag,
} from '@/lib/line/coupon-menu';
import { friendOfferMessages } from './friend-offer';
import {
  formatHistoryStatusMessage,
  rewardProgress,
} from '@/lib/line/jar-deposit-copy';
import {
  buildRedeemPickerMessages,
  parseLinePostbackData,
} from '@/lib/line/flex-menu';
import {
  buildEnterCodePromptMessages,
  buildJarExplainTopicMessages,
  buildMemberHubMessages,
  buildClubInvitation,
  buildJarStartMessages,
  buildRegisterGateMessages,
} from '@/lib/line/flex-hubs';
import { getLiffUrlIfConfigured } from '@/lib/line/liff-config';
import { LINE_BTN } from '@/lib/line/line-copy';
import { clubInviteUrl } from './brand-links';
import { showClubMenu } from './club-switch';
import { menuTabReply } from './menu-tabs';
import { adaptLegacyLineEntry } from '@/lib/line/legacy-intent-adapter';
import { resolveLineMemberContext } from '@/lib/line/member-context';
import { handleRegisterPostback } from '@/lib/line/register-from-chat';
import { clearLineChatSession } from '@/lib/line/chat-session';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { replyMenuHub } from '@/lib/line/reply-menu';
import { replyTriggerOnce } from '@/lib/line/trigger-throttle';
import {
  listActiveRewardsForLine,
  resolveRewardFromLineInput,
  rewardDisplayName,
  type LineRewardOption,
} from '@/lib/line/reward-menu';
import { buildPartnerStoresMessages } from '@/lib/line/partner-stores-flex';
import { listPartnerStoresFromDb } from '@/lib/stores/partner-stores';
import { prisma } from '@/lib/prisma';
import {
  addLineShopItem,
  currentShopHomeMessages,
  refreshedShopMessages,
  buildLineShopCartMessages,
  changeLineShopCartQuantity,
  getLineShopCartMessages,
  isLineShopVariantCheckoutReady,
  listCheckoutReadyLineShopProducts,
  pauseLineShopForNavigation,
  startLineShopCheckout,
  selectLineShopBankTransfer,
} from '@/lib/line/shop-checkout';
import { findLineShopProduct, type LineShopListing } from '@/lib/line/shop-catalog';
import {
  buildShopFallbackMessages,
  CATEGORY_LABELS,
  buildShopProductDetailMessages,
  buildShopProductMessages,
  shopCategoryQuickReplies,
} from '@/lib/line/shop-flex';

function parseShopCategory(value: string | null): LineShopListing | null {
  return value && Object.hasOwn(CATEGORY_LABELS, value) ? value as LineShopListing : null;
}

async function replyShopCategory(
  replyToken: string,
  category: LineShopListing,
  page = 1,
) {
  try {
    const products = await listCheckoutReadyLineShopProducts(category);
    if (category === 'group_buy' && !products.length) {
      await replyShopCategory(replyToken, 'weekly');
      return;
    }
    await replyLineMessage(
      replyToken,
      buildShopProductMessages(category, products, { page }),
    );
  } catch (err) {
    console.error('[line/shop] catalog unavailable', err);
    await replyLineMessage(replyToken, buildShopFallbackMessages(category));
  }
}

async function loadVaultSnapshot(
  customer: NonNullable<Awaited<ReturnType<typeof findCustomerByLineUserId>>>,
) {
  const [stats, recent, coupons] = await Promise.all([
    getJarExchangeStatsForCustomer(customer.id),
    prisma.jarCode.findMany({
      where: { redeemedByCustomerId: customer.id, status: 'used' },
      orderBy: { redeemedAt: 'desc' },
      take: 10,
      select: { code: true },
    }),
    listCouponsForCustomer(customer.id),
  ]);
  const { needMore } = rewardProgress(stats.pointsBalance);
  return {
    customerName: customer.name,
    customerCode: customer.customerId,
    pointsBalance: stats.pointsBalance,
    jarsDeposited: stats.codesRedeemed,
    recentCodes: recent.map((r) => r.code),
    petName: customer.petName ?? null,
    canRedeemGrooming: needMore === 0 && stats.pointsBalance > 0,
    availableCouponCount: coupons.available.length,
    storeId: customer.storeId ?? customer.signupStore ?? null,
    storeName: customer.storeName ?? null,
  };
}

async function replyPartnerStores(replyToken: string) {
  const stores = await listPartnerStoresFromDb();
  await replyLineMessage(replyToken, buildPartnerStoresMessages(stores));
}

function resolveCustomerStore(
  customer: NonNullable<Awaited<ReturnType<typeof findCustomerByLineUserId>>>,
) {
  const storeId = customer.storeId ?? customer.signupStore;
  const storeName = customer.storeName;
  return { storeId, storeName };
}

export async function replyFriendOffer(replyToken: string, lineUserId: string, requested = false) {
  const member = await resolveLineMemberContext(lineUserId).catch(() => null);
  const state = !member ? 'unavailable' : !member.customer ? 'guest' : requested ? 'requested' : 'member';
  await replyLineMessage(replyToken, friendOfferMessages(state));
}

export async function replyRewardPicker(
  replyToken: string, customerId: string, rewards?: LineRewardOption[], notice?: string,
) {
  const [items, snapshot, availableCount] = await Promise.all([
    rewards ?? listActiveRewardsForLine(),
    getPointsSnapshot(prisma, customerId),
    prisma.groomingCoupon.count({
      where: { customerId, status: 'available', expiresAt: { gte: new Date() } },
    }).catch(() => undefined),
  ]);
  await replyLineMessage(replyToken, buildRedeemPickerMessages(items, snapshot.pointsBalance, {
    availableCount, notice,
  }));
}

export async function handleLinePostback(
  replyToken: string,
  lineUserId: string,
  data: string,
): Promise<void> {
  const params = parseLinePostbackData(data);
  const action = params.get('jd');
  if (action === 'fm_tab_idle') return;
  if (action === 'fm_share') return replyFriendOffer(replyToken, lineUserId);
  if (action === 'cp_wait' && !params.has('review')) {
    await replyLineText(replyToken, '好，這次先不換，沒有扣點。等你要去店裡之前，再來「兌換獎勵」就好囉！');
    return;
  }
  // Old cached menus sent fm_card for BOTH banner labels. Don't infer intent from a link.
  if (action === 'fm_join' || action === 'fm_overview' || action === 'fm_card') {
    await replyLineMessage(replyToken, buildClubInvitation(clubInviteUrl(), action !== 'fm_join'));
    return;
  }
  if (action === 'fm_club') {
    const context = await resolveLineMemberContext(lineUserId).catch(() => null);
    if (context && await showClubMenu(lineUserId, Boolean(context.customer))) return;
    // The community remains accessible even when a menu alias or member lookup fails.
    await replyLineMessage(replyToken, buildClubInvitation(clubInviteUrl(), true));
    return;
  }
  // New central tab opens membership only. A failed menu switch falls back to
  // the same card with the same lookup, never to the community invitation.
  const memberTab = action === 'fm_member_tab';
  const binding = action === 'fm_bind' || action === 'fm_bind_request';
  if (memberTab || binding || action === 'fm_member' || action === 'jar_vault' || action === 'vault' || action === 'jar_member') {
    const member = await resolveLineMemberContext(lineUserId).catch(() => null);
    if (!member) {
      await replyLineText(replyToken, '目前無法查詢會員資料，請稍後再試，不用重新註冊。');
      return;
    }
    const customer = member.customer;
    if (memberTab && await showClubMenu(lineUserId, Boolean(customer))) return;
    if (binding && !customer) {
      // Only a message action actually leaves a customer service request in the chat.
      await pauseLineShopForNavigation(lineUserId);
      await replyLineMessage(replyToken, menuTabReply(action)!);
      return;
    }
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

  const tabReply = menuTabReply(action);
  if (tabReply) {
    await replyLineMessage(replyToken, tabReply);
    return;
  }

  const legacyEntry = adaptLegacyLineEntry({ type: 'postback', value: data });
  if (legacyEntry) {
    await clearLineChatSession(lineUserId).catch((err) => {
      console.error('[line] clear session on legacy entry failed', err);
    });
    const member = await resolveLineMemberContext(lineUserId).catch((err) => {
      console.error('[line] find member on legacy entry failed', err);
      return { state: 'guest' as const, customer: null, storeId: null, storeName: null };
    });
    if (legacyEntry.intent === 'refill_plan') {
      await replyLineMessage(
        replyToken,
        await buildJarExplainTopicMessages('intro', { registered: member.state !== 'guest' }),
        { lineUserId },
      );
    } else {
      await replyMenuHub(replyToken, lineUserId, {
        body: '舊版選單已更新，請從這裡選擇要使用的功能。',
        registered: member.state !== 'guest',
        alwaysReplyBody: true,
      });
    }
    return;
  }

  if (action === 'shop_browse' || action === 'shop_support') {
    await pauseLineShopForNavigation(lineUserId);
    if (action === 'shop_browse') {
      await replyLineMessage(replyToken, await currentShopHomeMessages());
    } else {
      await replyLineText(replyToken, '請直接在這裡留言，客服會在這個對話回覆你。要接著下單時，可從購物車繼續結帳。');
    }
    return;
  }
  if (action === 'partner_support') {
    await replyLineText(
      replyToken,
      '請直接在這裡留下店家名稱、所在區域、聯絡人、電話，以及想合作的方式。匠寵會由真人在這個對話接續確認。',
    );
    return;
  }
  if (action === 'shop_weekly') {
    await replyShopCategory(replyToken, 'weekly');
    return;
  }
  if (action === 'shop_home') {
    const resume = await getLineShopCartMessages(lineUserId, true);
    await replyLineMessage(replyToken, [...resume, ...await currentShopHomeMessages()]);
    return;
  }
  if (action === 'shop_category' || action === 'shop_more') {
    const category = parseShopCategory(params.get('category'));
    if (!category) {
      await replyLineMessage(replyToken, await currentShopHomeMessages());
      return;
    }
    const page = action === 'shop_more'
      ? Math.max(1, Number.parseInt(params.get('page') ?? '1', 10) || 1)
      : 1;
    await replyShopCategory(replyToken, category, page);
    return;
  }

  if (action === 'shop_product') {
    const variantId = params.get('variant') ?? '';
    const category = parseShopCategory(params.get('category')) ?? 'all';
    try {
      const product = await findLineShopProduct(variantId, category);
      if (!product || !await isLineShopVariantCheckoutReady(variantId)) {
        await replyShopCategory(replyToken, category);
        return;
      }
      await replyLineMessage(replyToken, buildShopProductDetailMessages(product, category));
    } catch (err) {
      console.error('[line/shop] product detail unavailable', err);
      await replyLineMessage(replyToken, await currentShopHomeMessages());
    }
    return;
  }

  if (action === 'shop_cart' || action === 'shop_cart_qty') {
    const page = Number.parseInt(params.get('page') ?? '1', 10) || 1;
    let notice: string | undefined;
    if (action === 'shop_cart_qty') {
      try {
        notice = await changeLineShopCartQuantity(
          lineUserId, params.get('variant') ?? '',
          Number(params.get('from') ?? NaN), Number(params.get('to') ?? NaN),
        );
      } catch (error) {
        console.error('[line/shop] quantity update failed', error);
        notice = '剛剛無法更新數量，請稍後再試。';
      }
    }
    const cart = await getLineShopCartMessages(lineUserId, false, page);
    await replyLineMessage(replyToken, notice ? [{ type: 'text', text: notice }, ...cart] : cart);
    return;
  }

  if (action === 'shop_add') {
    const variantId = params.get('variant') ?? '';
    const category = parseShopCategory(params.get('category')) ?? 'all';
    try {
      const result = await addLineShopItem(lineUserId, variantId, category);
      if (!result.ok) {
        if ('refresh' in result && result.refresh) {
          await replyLineMessage(replyToken, await refreshedShopMessages());
          return;
        }
        await replyLineMessage(replyToken, [{
          type: 'text', text: result.error, quickReply: { items: shopCategoryQuickReplies() },
        }]);
        return;
      }
      await replyLineMessage(replyToken, buildLineShopCartMessages(result.draft));
    } catch (err) {
      console.error('[line/shop] add item failed', err);
      await replyLineMessage(replyToken, buildShopFallbackMessages('all'));
    }
    return;
  }
  if (action === 'shop_pay_transfer') {
    await selectLineShopBankTransfer(replyToken, lineUserId, params.get('id') ?? '');
    return;
  }
  if (action === 'shop_checkout') {
    await startLineShopCheckout(replyToken, lineUserId);
    return;
  }

  if (await handleRegisterPostback(replyToken, lineUserId, params)) return;

  if (action === 'jiba_xfer') {
    await handleJibaUnboxPostback(replyToken, lineUserId, data, replyToken);
    return;
  }

  let member: Awaited<ReturnType<typeof resolveLineMemberContext>> = {
    state: 'guest', customer: null, storeId: null, storeName: null,
  };
  try {
    member = await resolveLineMemberContext(lineUserId);
  } catch (err) {
    console.error('[line] findCustomerByLineUserId failed', err);
  }
  const customer = member.customer;
  const registered = Boolean(customer);

  if (action === 'jar_explain' || action === 'jar_explain_intro') {
    await replyLineMessage(
      replyToken,
      await buildJarExplainTopicMessages('intro', { registered }),
      { lineUserId },
    );
    return;
  }
  if (action === 'jar_explain_flow') {
    await replyLineMessage(replyToken, await buildJarExplainTopicMessages('flow'), {
      lineUserId,
    });
    return;
  }
  if (action === 'jar_faq') {
    await replyLineMessage(replyToken, await buildJarExplainTopicMessages('faq'), {
      lineUserId,
    });
    return;
  }
  if (action === 'jar_stores' || action === 'wild_stores') {
    await replyPartnerStores(replyToken);
    return;
  }
  if (action === 'wild_story') {
    await replyLineText(replyToken, BRAND_STORY);
    return;
  }

  if (action === 'jar_reg' || action === 'reg') {
    if (customer) {
      await replyLineMessage(
        replyToken,
        buildJarStartMessages({
          registered: true,
          customerName: customer.name,
          registerLiffUrl: getLiffUrlIfConfigured('register'),
          refillLiffUrl: getLiffUrlIfConfigured('refill'),
        }),
      );
      return;
    }
    await replyLineMessage(
      replyToken,
      buildRegisterGateMessages('點一下就會打開新版開戶頁。', {
        registerLiffUrl: getLiffUrlIfConfigured('register'),
      }),
    );
    return;
  }

  if (action === 'jar_start') {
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
        registerLiffUrl: getLiffUrlIfConfigured('register'),
        refillLiffUrl: getLiffUrlIfConfigured('refill'),
      }),
    );
    return;
  }

  if (action === 'jar_enter') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(JAR_ENTER_BLOCKED_GUEST, {
        returnIntent: 'enter_code',
      }));
      return;
    }
    await replyLineMessage(replyToken, buildEnterCodePromptMessages());
    return;
  }

  if (action === 'jar_history') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(JAR_ENTER_BLOCKED_GUEST));
      return;
    }
    const snapshot = await loadVaultSnapshot(customer);
    await replyLineText(replyToken, formatHistoryStatusMessage(snapshot));
    return;
  }

  if (action === 'cp_list') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
        returnIntent: 'profile', reason: 'savings',
      }));
      return;
    }
    const groups = await listCouponsForCustomer(customer.id);
    await replyLineMessage(replyToken, buildCouponListMessages(groups));
    return;
  }

  if (action === 'cp_wait' || action === 'rd' || action === 'cp_gift_ok' || action === 'cp_groom' || action === 'cp_groom_ok') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
        returnIntent: 'profile', reason: 'savings',
      }));
      return;
    }
    if (action === 'cp_wait') {
      const cancelled = await claimLineRewardDecision(prisma, customer.id, params.get('review') ?? '', 'cancel');
      return replyRewardPicker(replyToken, customer.id, undefined, cancelled ? '好，這次先不換，沒有扣點。' : STALE_REVIEW);
    }
    // A choice or a typed command can only open a review. Never act on a cached gift index.
    const rewardId = params.get('rid');
    const nonce = params.get('n');
    if (action === 'rd' || action === 'cp_gift_ok' || rewardId !== null) {
      const rewards = await listActiveRewardsForLine();
      const reward = rewardId
        ? rewards.find(r => r.id === rewardId)
        : await resolveRewardFromLineInput(params.get('i') ?? '', rewards);
      if (!reward || (reward.isStoreCoupon && action === 'cp_gift_ok')
          || (!reward.isStoreCoupon && (!rewardId || (action !== 'rd' && action !== 'cp_gift_ok')))) {
        return replyRewardPicker(replyToken, customer.id, rewards);
      }
      if (!reward.isStoreCoupon) {
        const snapshot = await getPointsSnapshot(prisma, customer.id);
        if (snapshot.pointsBalance < reward.pointsRequired) return replyRewardPicker(replyToken, customer.id, rewards);
        const item = JSON.stringify(['gift', reward.id, reward.rewardCode, reward.rewardName, reward.pointsRequired]);
        const review = makeLineRewardReview(customer.id, snapshot, item, nonce);
        if (action !== 'cp_gift_ok' || nonce !== review.nonce || params.get('review') !== review.tag) {
          const threshold = rewards.find(r => r.isStoreCoupon)?.pointsRequired;
          return replyLineMessage(replyToken, buildGiftConfirmMessages(reward, snapshot.pointsBalance, threshold, review));
        }
        const result = await redeemRewardForCustomer(customer.id, reward.id, undefined, {
          ...review, rewardId: reward.id, rewardName: reward.rewardName, pointsRequired: reward.pointsRequired,
        });
        if (!result.ok) {
          if (result.error === STALE_REVIEW) return replyRewardPicker(replyToken, customer.id, undefined, STALE_REVIEW);
          await replyLineText(replyToken, result.error);
          return;
        }
        await replyLineMessage(replyToken, buildRewardReceiptMessages(rewardDisplayName(reward), result));
        return;
      }
    }
    const { storeId, storeName } = resolveCustomerStore(customer);
    if (!storeId || !storeName) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
        mode: 'complete_store',
        registerLiffUrl: getLiffUrlIfConfigured('register'),
        returnIntent: 'profile',
      }));
      return;
    }
    const stats = await getPointsSnapshot(prisma, customer.id);
    if (stats.pointsBalance < GROOMING_COUPON_POINTS) {
      await replyLineMessage(replyToken, [{
        type: 'text',
        text: `${GROOMING_COUPON_POINTS} 點換 NT$${getRefillStoreCouponDiscount(storeId, storeName)} 店家折價券\n目前有 ${stats.pointsBalance} 點，再集 ${GROOMING_COUPON_POINTS - stats.pointsBalance} 點就能換囉。已經換好的券，可以到「我的優惠券」查看。`,
        quickReply: { items: [{ type: 'action', action: { type: 'postback', label: LINE_BTN.myCoupons, data: 'jd=cp_list' } }] },
      }]);
      return;
    }
    const review = {
      storeId, storeName, pointsBalance: stats.pointsBalance,
      discountAmount: getRefillStoreCouponDiscount(storeId, storeName),
      rewardId: rewardId || undefined,
    };
    const key = makeLineRewardReview(customer.id, stats, couponReviewTag(review), nonce);
    if (action !== 'cp_groom_ok' || nonce !== key.nonce || params.get('review') !== key.tag) {
      await replyLineMessage(replyToken, buildGroomingRedeemConfirmMessages(review, key));
      return;
    }
    const result = await redeemGroomingCouponForCustomer(customer.id, { ...review, ...key });
    if (!result.ok) {
      if (result.error === STALE_REVIEW) return replyRewardPicker(replyToken, customer.id, undefined, STALE_REVIEW);
      await replyLineText(replyToken, result.error);
      return;
    }
    await replyLineMessage(replyToken, buildStoreReceiptMessages({
      couponCode: result.coupon.couponCode,
      storeName: result.coupon.storeName,
      discountAmount: result.coupon.discountAmount,
      expiresAt: result.coupon.expiresAt,
      pointsSpent: result.pointsSpent,
      balanceAfter: result.balanceAfter,
    }), { fallbackText: '折價券已換好，請到「換罐與服務」的「我的優惠券」查看，不用再兌換一次喔。' });
    return;
  }

  if (action === 'redeem' || action === 'jar_rewards') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages());
      return;
    }
    await replyRewardPicker(replyToken, customer.id);
    return;
  }

  await replyTriggerOnce(lineUserId, 'menu_fallback', async () => {
    await replyMenuHub(replyToken, lineUserId, {
      body: '從下方選單可以進入線上購物、換罐計畫、會員點數或申請合作。',
      registered,
      alwaysReplyBody: false,
    });
  });
}
