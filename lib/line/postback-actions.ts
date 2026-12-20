import { GROOMING_COUPON_POINTS, getRefillStoreCouponDiscount } from '@/lib/coupons/constants';
import {
  couponRevision,
  listCouponsForCustomer,
  redeemGroomingCouponForCustomer,
} from '@/lib/coupons/service';
import { isGroomingCouponReward, redeemRewardForCustomer, rewardRevision, STALE_REWARD } from '@/lib/jar-exchange/redeem-reward';
import { getJarExchangeStatsForCustomer } from '@/lib/jar-exchange/stats';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import { JAR_ENTER_BLOCKED_GUEST } from '@/lib/line/brand-worlds';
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
  buildEnterCodePromptMessages,
  buildJarExplainTopicMessages,
  buildMemberHubMessages,
  buildJarStartMessages,
  buildRegisterGateMessages,
} from '@/lib/line/flex-hubs';
import { getLiffUrlIfConfigured } from '@/lib/line/liff-config';
import { LINE_BTN } from '@/lib/line/line-copy';
import { showClubMenu } from './club-switch';
import { buildJarLiffCtaMessages } from './comic-menu';
import { menuTabReply } from './menu-tabs';
import { adaptLegacyLineEntry } from '@/lib/line/legacy-intent-adapter';
import { resolveLineMemberContext } from '@/lib/line/member-context';
import { handleRegisterPostback } from '@/lib/line/register-from-chat';
import { postbackNavigation } from '@/lib/line/session-leave';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { replyMenuHub } from '@/lib/line/reply-menu';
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
    listCouponsForCustomer(customer.id, { readOnly: true }),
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
  const stores = await listSignupStores();
  if (!stores.length) {
    await replyLineText(replyToken, '目前無法提供換罐合作店家，請稍後再點「查看合作店」重試。');
    return;
  }
  await replyLineMessage(replyToken, buildPartnerStoresMessages(stores));
}

function resolveCustomerStore(
  customer: NonNullable<Awaited<ReturnType<typeof findCustomerByLineUserId>>>,
) {
  const storeId = customer.storeId ?? customer.signupStore;
  const storeName = customer.storeName;
  return { storeId, storeName };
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
  const action = rawAction === 'fm_shop' ? 'shop_home' : rawAction;
  const legacyEntry = adaptLegacyLineEntry({ type: 'postback', value: data });
  const navigation = postbackNavigation(action);
  if (navigation) await pauseLineShopForNavigation(lineUserId, navigation === 'points' || Boolean(legacyEntry));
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
    const messages = buildJarLiffCtaMessages();
    if (messages.length) {
      await replyLineMessage(replyToken, messages, { lineUserId });
      return;
    }
    const member = await resolveLineMemberContext(lineUserId).catch((err) => {
      console.error('[line] find member on legacy entry failed', err);
      return { state: 'guest' as const, customer: null, storeId: null, storeName: null };
    });
    await replyLineMessage(
      replyToken,
      await buildJarExplainTopicMessages('intro', { registered: member.state !== 'guest' }),
      { lineUserId },
    );
    return;
  }

  if (action === 'shop_browse' || action === 'shop_support') {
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

  let member: Awaited<ReturnType<typeof resolveLineMemberContext>>;
  try {
    member = await resolveLineMemberContext(lineUserId);
  } catch (err) {
    console.error('[line] findCustomerByLineUserId failed', err);
    await replyLineText(replyToken, '目前無法查詢會員資料，請稍後再試，不用重新註冊。');
    return;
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

  if (action === 'fm_card' || action === 'fm_club' || action === 'jar_vault' || action === 'vault' || action === 'jar_member') {
    if (action === 'fm_club') await showClubMenu(lineUserId, registered);
    if (!customer) {
      const messages = buildRegisterGateMessages(undefined, {
        returnIntent: 'profile',
        reason: 'profile',
      });
      messages[messages.length - 1].quickReply = { items: [
        { type: 'action', action: { type: 'message', label: '免費註冊', text: '加入會員' } },
        { type: 'action', action: { type: 'postback', label: '官網會員申請綁定', data: 'jd=fm_bind', displayText: '申請綁定' } },
        { type: 'action', action: { type: 'message', label: '我的訂單', text: '我的訂單' } },
        { type: 'action', action: { type: 'message', label: '申請合作', text: '申請合作' } },
      ] };
      await replyLineMessage(replyToken, messages);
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
    messages[messages.length - 1].quickReply = { items: [
      { type: 'action', action: { type: 'message', label: '我的訂單', text: '我的訂單' } },
      { type: 'action', action: { type: 'message', label: '點數折價券', text: '點數折價券' } },
      { type: 'action', action: { type: 'message', label: '申請合作', text: '申請合作' } },
    ] };
    await replyLineMessage(replyToken, messages);
    return;
  }

  if (action === 'jar_history') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
        returnIntent: 'profile', reason: 'profile',
      }));
      return;
    }
    const snapshot = await loadVaultSnapshot(customer);
    await replyLineText(replyToken, formatHistoryStatusMessage(snapshot));
    return;
  }

  if (action === 'cp_list') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages());
      return;
    }
    const groups = await listCouponsForCustomer(customer.id, { readOnly: true });
    await replyLineMessage(replyToken, buildCouponListMessages(groups));
    return;
  }

  // Old confirmation buttons must show a fresh offer before they can spend points.
  const revision = params.get('rev');
  const catalogueEntry = action === 'rd' || action === 'cp_reward_ok';
  let couponConfirmation = action === 'cp_groom_ok' ? revision : null;
  if (catalogueEntry || action === 'cp_groom' || (action === 'cp_groom_ok' && !revision)) {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages());
      return;
    }
    const { storeId, storeName } = resolveCustomerStore(customer);
    const [snapshot, rewards] = await Promise.all([
      getPointsSnapshot(prisma, customer.id),
      catalogueEntry ? listActiveRewardsForLine() : null,
    ]);
    const pointsBalance = snapshot?.balanceAfter ?? 0;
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
    const approved = confirming && !!offerRevision && revision === offerRevision;
    const refreshed = (confirming && !approved) || params.get('refresh') === '1';
    if (reward && !isGroomingCouponReward(reward)) {
      if (!offerRevision || !rewardVersion || pointsBalance < reward.pointsRequired) {
        const shortfall = Math.max(0, reward.pointsRequired - pointsBalance);
        await replyLineText(replyToken,
          `目前有 ${pointsBalance} 點，再集 ${shortfall} 點可兌換「${reward.rewardName}」。`);
        return;
      }
      if (!approved) {
        await replyLineMessage(replyToken,
          buildCatalogueRedeemConfirmMessages(reward, storeName, pointsBalance, offerRevision, refreshed));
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
    if (!storeId || !storeName) {
      await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
        mode: 'complete_store',
        registerLiffUrl: getLiffUrlIfConfigured('register'),
        returnIntent: 'profile',
      }));
      return;
    }
    if (!snapshot || pointsBalance < GROOMING_COUPON_POINTS) {
      const { progressLine } = rewardProgress(pointsBalance);
      await replyLineText(
        replyToken,
        `目前有 ${pointsBalance} 點。${progressLine}`,
      );
      return;
    }
    const ledgerRevision = couponRevision(storeId, snapshot.id);
    if (!approved) {
      const messages = buildGroomingRedeemConfirmMessages({
        revision: offerRevision ?? ledgerRevision,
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
    if (!customer) {
      await replyLineText(replyToken, JAR_ENTER_BLOCKED_GUEST);
      return;
    }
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
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages());
      return;
    }
    const rewards = await listActiveRewardsForLine();
    const stats = await getJarExchangeStatsForCustomer(customer.id);
    await replyLineMessage(replyToken, buildRedeemPickerMessages(rewards, stats.pointsBalance));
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
