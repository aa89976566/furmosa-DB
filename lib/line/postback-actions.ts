import { GROOMING_COUPON_POINTS, getRefillStoreCouponDiscount } from '@/lib/coupons/constants';
import { resolveCouponIssuingStore } from '@/lib/coupons/merchant-store-access';
import {
  couponOfferRevision,
  couponRevision,
  listCouponsForCustomer,
  redeemGroomingCouponForCustomer,
} from '@/lib/coupons/service';
import { isGroomingCouponReward, redeemRewardForCustomer, rewardRevision, STALE_REWARD } from '@/lib/jar-exchange/redeem-reward';
import { getJarExchangeStatsForCustomer } from '@/lib/jar-exchange/stats';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import {
  handleJibaUnboxPostback,
} from '@/lib/line/campaigns/jiba-unbox/flow';
import {
  buildCatalogueRedeemConfirmMessages,
  buildCouponListMessages,
  buildGroomingRedeemConfirmMessages,
  formatGroomingRedeemSuccessMessage,
} from '@/lib/line/coupon-menu';
import {
  formatHistoryStatusMessage,
  rewardProgress,
} from '@/lib/line/jar-deposit-copy';
import {
  buildRedeemPickerMessages,
  parseLinePostbackData,
} from '@/lib/line/flex-menu';
import {
  buildJarExplainTopicMessages, buildPartnerApplyMessages,
} from '@/lib/line/flex-hubs';
import { LINE_BTN } from '@/lib/line/line-copy';
import { showClubMenu } from './club-switch';
import { lineShopOrderHistoryMessages, ORDER_SUPPORT_PROMPT } from './shop-order-history';
import { menuTabReply } from './menu-tabs';
import { previewChatOrders, previewOrdersIntent } from './refill-chat-orders';
import { adaptLegacyLineEntry } from '@/lib/line/legacy-intent-adapter';
import { readLinePointsCard, resolveLineMemberContext } from '@/lib/line/member-context';
import {
  memberEntryMessages, membershipHelpMessages, memberReadRetry, registerDestination, registrationGate, storeReferenceHelp,
} from '@/lib/line/member-entry';
import { beginStaffConversation, leaveStaffConversation } from '@/lib/line/chat-session';
import { handleRegisterFlowMessage, handleRegisterPostback, startRegisterFlow } from '@/lib/line/register-from-chat';
import { postbackNavigation } from '@/lib/line/session-leave';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { replyMenuHub } from '@/lib/line/reply-menu';
import { getStorePointsBalance } from '@/lib/jar-exchange/store-points';
import { getPointsSnapshot } from '@/lib/jar-exchange/points';
import { replyTriggerOnce } from '@/lib/line/trigger-throttle';
import {
  listActiveRewardsForLine,
  resolveRewardFromLineInput,
} from '@/lib/line/reward-menu';
import { buildPartnerStoresMessages } from '@/lib/line/partner-stores-flex';
import { listSignupStores } from '@/lib/stores/signup-stores';
import { prisma } from '@/lib/prisma';
import {
  addLineShopItem,
  currentShopHomeMessages,
  refreshedShopMessages,
  buildLineShopCartMessages,
  changeLineShopCartQuantity,
  getLineShopCartMessages,
  findCheckoutReadyLineShopProduct,
  listCheckoutReadyLineShopProducts,
  pauseLineShopForNavigation,
  startLineShopCheckout,
  selectLineShopBankTransfer,
} from '@/lib/line/shop-checkout';
import type { LineShopListing } from '@/lib/line/shop-catalog';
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
    getJarExchangeStatsForCustomer(customer.id, customer),
    prisma.jarCode.findMany({
      where: { redeemedByCustomerId: customer.id, status: 'used' },
      orderBy: { redeemedAt: 'desc' },
      take: 10,
      select: { code: true },
    }),
    listCouponsForCustomer(customer.id, { readOnly: true }),
  ]);
  const { needMore } = rewardProgress(stats.storePointsBalance);
  return {
    customerName: customer.name,
    customerCode: customer.customerId,
    pointsBalance: stats.storePointsBalance,
    totalPointsBalance: stats.pointsBalance,
    jarsDeposited: stats.codesRedeemed,
    recentCodes: recent.map((r) => r.code),
    petName: customer.petName ?? null,
    canRedeemGrooming: needMore === 0 && stats.storePointsBalance > 0,
    availableCouponCount: coupons.available.length,
    storeId: customer.storeId ?? customer.signupStore ?? null,
    storeName: customer.storeName ?? null,
  };
}

async function replyPartnerStores(replyToken: string) {
  const stores = await listSignupStores();
  if (!stores.length) {
    await replyLineText(replyToken, '目前無法提供換罐合作店家，請稍後再點「查看合作店」重試。');
    return;
  }
  await replyLineMessage(replyToken, buildPartnerStoresMessages(stores));
}

export async function handleLinePostback(
  replyToken: string,
  lineUserId: string,
  data: string,
): Promise<void> {
  const params = parseLinePostbackData(data);
  if (params.getAll('jd').length !== 1) {
    await replyMenuHub(replyToken, lineUserId, { explicitMenu: true, body: '請重新選擇功能。' });
    return;
  }
  const rawAction = params.get('jd');
  const action = rawAction === 'bind' || rawAction === 'bind_help' ? 'fm_bind' :
    rawAction === 'fm_shop' ? 'shop_home' : rawAction;
  if (action === 'staff_done') {
    const next = await leaveStaffConversation(lineUserId);
    if (next === 'register' && await handleRegisterFlowMessage(replyToken, lineUserId, '', true)) return;
    if (next === 'cart') {
      await replyLineMessage(replyToken, await getLineShopCartMessages(lineUserId));
      return;
    }
    await replyMenuHub(replyToken, lineUserId, {
      explicitMenu: true,
      body: next === 'expired' ? '註冊已逾時，請重新開啟會員中心。'
        : next === 'inactive' ? '目前沒有暫停中的留言。' : '已離開留言模式。需要協助時可以再聯繫匠寵。',
    });
    return;
  }
  const orderHelp = action === 'fm_line_orders' && params.get('help') === '1';
  if (action === 'partner_apply' || action === 'partner_support' || action === 'shop_support' || orderHelp) {
    try {
      await beginStaffConversation(lineUserId);
    } catch {
      await replyLineText(replyToken, '暫時無法切換到客服留言，請先不要傳送資料，稍後再點一次。');
      return;
    }
    if (action === 'partner_apply') {
      await replyLineMessage(replyToken, buildPartnerApplyMessages());
      return;
    }
    const prompt = action === 'partner_support'
      ? '請把上方資料合在一則訊息裡。已留言就不用重傳，請等客服回覆確認收件，或在這裡詢問進度。'
      : orderHelp ? ORDER_SUPPORT_PROMPT
      : '請直接在這裡留言，等客服回覆。請勿傳送密碼或驗證碼。';
    await replyLineMessage(replyToken, [{
      type: 'text', text: prompt + '\n輸入「結束留言」可回到原本的流程。',
      quickReply: { items: [{ type: 'action', action: { type: 'postback', label: '結束留言', data: 'jd=staff_done' } }] },
    }]);
    return;
  }
  if (previewOrdersIntent(action)) {
    const messages = await previewChatOrders(lineUserId, params);
    if (messages) return replyLineMessage(replyToken, messages);
  }
  const legacyEntry = adaptLegacyLineEntry({ type: 'postback', value: data });
  const navigation = postbackNavigation(action);
  if (navigation) await pauseLineShopForNavigation(lineUserId, navigation === 'points' || Boolean(legacyEntry));
  if (action === 'fm_bind' || action === 'fm_bind_check' || action === 'fm_pickup') {
    const intent = registerDestination(params.getAll('next').length === 1 ? params.get('next') : null);
    await replyLineMessage(replyToken, await membershipHelpMessages(lineUserId, action, intent), { lineUserId });
    return;
  }
  if (action === 'fm_line_orders') {
    await replyLineMessage(replyToken, await lineShopOrderHistoryMessages(lineUserId, params));
    return;
  }
  const tabReply = menuTabReply(action);
  if (tabReply) {
    await replyLineMessage(replyToken, tabReply);
    return;
  }

  if (legacyEntry?.intent === 'main_menu') {
    await replyMenuHub(replyToken, lineUserId, {
      body: '選一個想處理的功能，我會接著帶你完成。',
      explicitMenu: true,
    });
    return;
  }
  if (action === 'fm_refill' || legacyEntry?.intent === 'refill_plan') {
    const member = await resolveLineMemberContext(lineUserId).catch(() => null);
    if (!member) return replyLineMessage(replyToken, memberReadRetry('refill'));
    const messages = await memberEntryMessages(member, 'refill', { compactRefill: true });
    if (messages.length) {
      await replyLineMessage(replyToken, messages, { lineUserId });
      return;
    }
    await replyLineMessage(
      replyToken,
      await buildJarExplainTopicMessages('intro', { registered: member.state !== 'guest' }),
      { lineUserId },
    );
    return;
  }

  if (action === 'shop_browse') {
    await replyLineMessage(replyToken, await currentShopHomeMessages());
    return;
  }
  if (action === 'shop_weekly') {
    await replyShopCategory(replyToken, 'weekly');
    return;
  }
  if (action === 'shop_home') {
    const resume = await getLineShopCartMessages(lineUserId, true);
    await replyLineMessage(replyToken, [...resume, ...await currentShopHomeMessages()], { lineUserId });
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
      const product = await findCheckoutReadyLineShopProduct(variantId, category);
      if (!product) {
        await replyLineMessage(replyToken, await refreshedShopMessages());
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
      const cart = buildLineShopCartMessages(result.draft, result.step);
      await replyLineMessage(replyToken, result.notice ? [{ type: 'text', text: result.notice }, ...cart] : cart);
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

  if (action === 'jar_stores' || action === 'wild_stores') {
    await replyPartnerStores(replyToken);
    return;
  }

  if (action === 'jar_reg' || action === 'reg') {
    return startRegisterFlow(replyToken, lineUserId, {
      resumeAfter: registerDestination(params.get('next')), chatFallback: true,
    });
  }
  if (action === 'fm_card' || action === 'fm_club' || action === 'jar_vault' ||
      action === 'vault' || action === 'jar_member') {
    const snapshot = await readLinePointsCard(lineUserId).catch(() => null);
    if (!snapshot) return replyLineMessage(replyToken, memberReadRetry('profile'));
    if (action === 'fm_club') await showClubMenu(lineUserId, Boolean(snapshot.member.customer));
    return replyLineMessage(replyToken, await memberEntryMessages(snapshot.member, 'profile', { points: snapshot }));
  }
  const couponEntry = action?.startsWith('cp_') || action === 'rd' || action === 'redeem' || action === 'jar_rewards';
  const intent = action === 'jar_start' ? 'refill' : action === 'jar_enter' ? 'enter_code' : couponEntry ? 'savings' : 'profile';
  const member = await resolveLineMemberContext(lineUserId).catch(() => null);
  if (!member) return replyLineMessage(replyToken, memberReadRetry(intent));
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

  if (action === 'jar_start' || action === 'jar_enter') {
    return replyLineMessage(replyToken, await memberEntryMessages(member, intent));
  }

  if (action === 'jar_history') {
    if (!customer) return replyLineMessage(replyToken, await memberEntryMessages(member, 'profile'));
    const snapshot = await loadVaultSnapshot(customer);
    await replyLineText(replyToken, formatHistoryStatusMessage(snapshot));
    return;
  }

  if (couponEntry) {
    const gate = registrationGate(member, 'savings');
    if (gate) return replyLineMessage(replyToken, gate);
  }
  if (action === 'cp_list') {
    if (!customer) return replyLineMessage(replyToken, memberReadRetry('savings'));
    const raw = params.getAll('page');
    const page = raw.length === 1 && /^[1-9]\d{0,8}$/.test(raw[0]) ? Number(raw[0]) : 1;
    const groups = await listCouponsForCustomer(customer.id, { readOnly: true }).catch(() => null);
    if (!groups) return replyLineMessage(replyToken, [{
      type: 'text', text: '暫時無法讀取折價券，請稍後再試。',
      quickReply: { items: [{ type: 'action', action: {
        type: 'postback', label: '重新查詢', data: `jd=cp_list&page=${page}`,
      } }] },
    }]);
    await replyLineMessage(replyToken, buildCouponListMessages(groups, page));
    return;
  }

  // Old confirmation buttons must show a fresh offer before they can spend points.
  const revision = params.get('rev');
  const catalogueEntry = action === 'rd' || action === 'cp_reward_ok';
  let couponConfirmation = action === 'cp_groom_ok' ? revision : null;
  if (catalogueEntry || action === 'cp_groom' || (action === 'cp_groom_ok' && !revision)) {
    if (!customer) return replyLineMessage(replyToken, memberReadRetry('savings'));
    const [snapshot, rewards, pointsBalance] = await Promise.all([
      getPointsSnapshot(prisma, customer.id),
      catalogueEntry ? listActiveRewardsForLine() : null,
      getStorePointsBalance(prisma, customer.id, customer.storeId, customer.signupStore),
    ]);
    const confirming = action === 'cp_reward_ok';
    const reward = !rewards ? null : confirming || params.has('id')
      ? rewards.find(item => item.id === params.get('id'))
      : await resolveRewardFromLineInput(params.get('i') ?? '', rewards);
    if (catalogueEntry && !reward) {
      await replyLineText(replyToken, confirming ? STALE_REWARD : `找不到這個，再點「${LINE_BTN.redeem}」試試。`);
      return;
    }
    // Index changes invalidate the old preview. Always reopen by the original ID,
    // never select whatever happens to occupy its old position.
    const rewardVersion = reward && snapshot ? rewardRevision(reward, customer, snapshot.id) : null;
    const offerRevision = reward && rewardVersion ? couponRevision(String(reward.index), rewardVersion) : null;
    const refresh = params.get('refresh') === '1';
    if (reward && !isGroomingCouponReward(reward)) {
      if (!offerRevision || !rewardVersion || pointsBalance < reward.pointsRequired) {
        const shortfall = Math.max(0, reward.pointsRequired - pointsBalance);
        await replyLineText(replyToken,
          `本店目前有 ${pointsBalance} 點，再集 ${shortfall} 點可兌換「${reward.rewardName}」。`);
        return;
      }
      if (!confirming || revision !== offerRevision) {
        await replyLineMessage(replyToken,
          buildCatalogueRedeemConfirmMessages(reward, customer.storeName, pointsBalance, offerRevision, confirming || refresh));
        return;
      }
      const result = await redeemRewardForCustomer(customer.id, reward.id, null, rewardVersion);
      if (!result.ok && result.status === 409) {
        // The balance can still change while waiting for the member's ledger lock.
        return handleLinePostback(replyToken, lineUserId, `jd=rd&id=${encodeURIComponent(reward.id)}&refresh=1`);
      }
      await replyLineText(replyToken, result.ok
        ? `換到了：${reward.rewardName}\n花 ${result.pointsSpent} 點，剩 ${result.balanceAfter} 點\n券碼：${result.couponCode}`
        : result.error);
      return;
    }
    const binding = await resolveCouponIssuingStore(customer).catch(() => undefined);
    if (binding === undefined) return replyLineMessage(replyToken, memberReadRetry('savings'));
    if (!binding) return replyLineMessage(replyToken, storeReferenceHelp());
    const { slug: storeId, name: storeName } = binding;
    if (!snapshot || pointsBalance < GROOMING_COUPON_POINTS) {
      const { progressLine } = rewardProgress(pointsBalance);
      await replyLineText(
        replyToken,
        `本店目前有 ${pointsBalance} 點。${progressLine}`,
      );
      return;
    }
    const ledgerRevision = couponOfferRevision(binding, snapshot.id);
    const couponOffer = offerRevision ? couponRevision(offerRevision, ledgerRevision) : ledgerRevision;
    if (!confirming || !offerRevision || revision !== couponOffer) {
      const refreshed = confirming || refresh;
      const messages = buildGroomingRedeemConfirmMessages({
        revision: couponOffer,
        rewardId: reward?.id,
        refreshed: refreshed && catalogueEntry,
        storeId,
        storeName,
        pointsBalance,
        discountAmount: getRefillStoreCouponDiscount(storeId, storeName),
      });
      if (refreshed && !catalogueEntry) {
        messages.unshift({ type: 'text', text: '上次確認已失效，這次沒有扣點。若已兌換，請先查看「我的折價券」。' });
      }
      await replyLineMessage(replyToken, messages);
      return;
    }
    couponConfirmation = ledgerRevision;
  }

  if (couponConfirmation) {
    if (!customer) return replyLineMessage(replyToken, memberReadRetry('savings'));
    const result = await redeemGroomingCouponForCustomer(customer.id, couponConfirmation);
    if (!result.ok) {
      // Only a definitive stale/insufficient balance can reopen an offer. Never
      // automatically retry a debit or treat an uncertain timeout as a rejection.
      if (result.refreshPreview) {
        const refresh = catalogueEntry
          ? `jd=rd&id=${encodeURIComponent(params.get('id') ?? '')}&refresh=1`
          : 'jd=cp_groom&refresh=1';
        return handleLinePostback(replyToken, lineUserId, refresh);
      }
      await replyLineText(replyToken, result.error);
      return;
    }
    // Keep the receipt together and avoid waiting for unrelated menu queries after a debit.
    await replyLineText(
      replyToken,
      formatGroomingRedeemSuccessMessage({
        couponCode: result.coupon.couponCode,
        storeName: result.coupon.storeName,
        discountAmount: result.coupon.discountAmount,
        expiresAt: result.coupon.expiresAt,
        balanceAfter: result.balanceAfter,
      }),
    );
    return;
  }

  if (action === 'redeem' || action === 'jar_rewards') {
    if (!customer) return replyLineMessage(replyToken, memberReadRetry('savings'));
    const [rewards, balance] = await Promise.all([
      listActiveRewardsForLine(),
      getStorePointsBalance(prisma, customer.id, customer.storeId, customer.signupStore),
    ]);
    await replyLineMessage(replyToken, buildRedeemPickerMessages(rewards, balance));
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
