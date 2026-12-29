import { FLOW_STATE } from '@/lib/campaigns/jiba-two-piece/constants';
import { GROOMING_COUPON_POINTS, getRefillStoreCouponDiscount } from '@/lib/coupons/constants';
import {
  listCouponsForCustomer,
  redeemGroomingCouponForCustomer,
} from '@/lib/coupons/service';
import { redeemRewardForCustomer } from '@/lib/jar-exchange/redeem-reward';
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
import { menuTabReply } from './menu-tabs';
import { adaptLegacyLineEntry } from '@/lib/line/legacy-intent-adapter';
import { resolveLineMemberContext } from '@/lib/line/member-context';
import { handleRegisterPostback } from '@/lib/line/register-from-chat';
import { clearLineChatSession, getLineChatSession, isLineSessionRecent } from '@/lib/line/chat-session';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { replyLineTextWithMenu, replyMenuHub } from '@/lib/line/reply-menu';
import { replyTriggerOnce } from '@/lib/line/trigger-throttle';
import {
  listActiveRewardsForLine,
  resolveRewardFromLineInput,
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
import { filterLineShopSearch, getLineShopProductDetailSnapshot, resolveLineShopDetailOptions, uniqueLineShopDetailTierIds, listLineShopListing, parseLineShopSearchRequest, resolveLineShopSearchPostback, specialCategoryBrowseProducts, type LineShopListing } from '@/lib/line/shop-catalog';
import {
  buildShopFallbackMessages,
  buildShopSearchFailureMessages,
  buildShopDetailFailureMessages,
  CATEGORY_LABELS,
  buildShopProductDetailMessages,
  buildShopProductMessages,
  parseShopDetailReturnPage,
  shopCategoryQuickReplies,
} from '@/lib/line/shop-flex';

// Display-only parity with the current private checkout gate. No writes;
// purchase eligibility remains governed by the original add flow.
async function readLineShopDetailReadyIds(variantIds: string[]) {
  const tiers = await prisma.productPriceTier.findMany({
    where: { shopifyVariantId: { in: variantIds }, status: 'active' },
    select: { shopifyVariantId: true },
  });
  return uniqueLineShopDetailTierIds(tiers);
}

function parseShopCategory(value: string | null): LineShopListing | null {
  return value && Object.hasOwn(CATEGORY_LABELS, value) ? value as LineShopListing : null;
}

export async function replyShopCategory(
  replyToken: string,
  category: LineShopListing,
  page = 1,
) {
  try {
    const ready = await listCheckoutReadyLineShopProducts(category);
    const special = category === 'group_buy' || category === 'gifts_custom';
    const publicProducts = special ? await listLineShopListing(category) : [];
    const products = special ? specialCategoryBrowseProducts(category, publicProducts, ready) : ready;
    const publicProductsAvailable = special ? publicProducts.length > 0 : undefined;
    await replyLineMessage(
      replyToken,
      buildShopProductMessages(category, products, { page, publicProductsAvailable }),
    );
  } catch (err) {
    console.error('[line/shop] catalog unavailable', err);
    await replyLineMessage(replyToken, buildShopFallbackMessages(category));
  }
}

export async function replyShopSearch(replyToken: string, query: string, page = 1) {
  try {
    const products = filterLineShopSearch(await listCheckoutReadyLineShopProducts('all'), query);
    await replyLineMessage(replyToken, buildShopProductMessages('all', products, { page, search: query }));
  } catch (err) {
    console.error('[line/shop] search unavailable', err);
    await replyLineMessage(replyToken, buildShopSearchFailureMessages({ query, page }));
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

export async function handleLinePostback(
  replyToken: string,
  lineUserId: string,
  data: string,
): Promise<void> {
  const params = parseLinePostbackData(data);
  const action = params.get('jd');
  if (action === 'fm_club' || action === 'fm_card') {
    const context = await resolveLineMemberContext(lineUserId).catch(() => null);
    if (!context) {
      await replyLineText(replyToken, '目前無法查詢會員資料，請稍後再試，不用重新註冊。');
      return;
    }
    const linked = Boolean(context.customer);
    if (action === 'fm_club' && await showClubMenu(lineUserId, linked)) return;
    if (context.customer) {
      const snapshot = await loadVaultSnapshot(context.customer);
      await replyLineMessage(replyToken, buildMemberHubMessages(snapshot, {
        refillLiffUrl: getLiffUrlIfConfigured('refill'),
      }));
    } else {
      await replyLineMessage(replyToken, [{
        type: 'flex',
        altText: '會員中心｜登入註冊與會員服務',
        contents: {
          type: 'bubble',
          header: {
            type: 'box', layout: 'vertical', backgroundColor: '#FFCC32', paddingAll: '16px',
            contents: [{ type: 'text', text: '會員中心', size: 'xl', weight: 'bold', color: '#30271D', wrap: true }],
          },
          body: {
            type: 'box', layout: 'vertical', backgroundColor: '#FFFEFA', spacing: 'md', paddingAll: '16px',
            contents: [
              { type: 'text', text: '已有官網會員，請不要重複註冊。', size: 'md', weight: 'bold', color: '#30271D', wrap: true },
              { type: 'text', text: '申請綁定由客服協助核對，不會立即完成。官網登入不等同 LINE 已綁定。', size: 'sm', color: '#30271D', wrap: true },
            ],
          },
          footer: {
            type: 'box', layout: 'vertical', backgroundColor: '#FFFEFA', spacing: 'sm', paddingAll: '16px',
            contents: [
              { type: 'button', style: 'primary', color: '#30271D', height: 'md', action: { type: 'uri', label: '前往官網登入／註冊', uri: 'https://furmosa.com/account' } },
              { type: 'button', style: 'secondary', height: 'md', action: { type: 'postback', label: '已有官網會員，申請綁定', data: 'jd=fm_bind', displayText: '申請綁定' } },
              { type: 'button', style: 'secondary', height: 'md', action: { type: 'message', label: '第一次使用 LINE 服務', text: '加入會員' } },
            ],
          },
        },
      }]);
    }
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
  if (action === 'shop_search' || action === 'shop_search_product') {
    const result = await resolveLineShopSearchPostback(
      parseLineShopSearchRequest(data),
      async () => {
        const session = await getLineChatSession(lineUserId);
        if (!session) return null;
        const now = new Date();
        const age = now.getTime() - session.updatedAt.getTime();
        const knownStep = session.flow === 'register'
          ? ['store', 'name', 'phone', 'pet_name', 'species', 'pet_other', 'confirm', 'breed', 'birthday'].includes(session.step)
          : session.flow === 'jiba_unbox'
            ? (Object.values(FLOW_STATE) as string[]).includes(session.step)
            : session.flow === 'shop' && /^(CART|(?:PAUSED_)?(?:ASK_NAME|ASK_PHONE|ASK_DESTINATION|CONFIRM_ORDER|ASK_LAST5))$/u.test(session.step);
        return { flow: session.flow, step: session.step, knownStep, recent: isLineSessionRecent(session, now), knownTime: Number.isFinite(age) && age >= 0 };
      },
      () => listCheckoutReadyLineShopProducts('all'),
    );
    switch (result.kind) {
      case 'prompt':
      case 'invalid':
        await replyLineText(replyToken, '請輸入「找 商品關鍵字」（最多20字），例如：找 牛肉、找 雞霸。');
        break;
      case 'blocked':
        await replyLineText(replyToken, '目前有其他進行中的流程，請先完成原流程，再搜尋商品。');
        break;
      case 'session_unavailable':
        await replyLineText(replyToken, '目前無法確認購物流程，請稍後再試。');
        break;
      case 'catalog_unavailable':
        await replyLineMessage(replyToken, buildShopSearchFailureMessages(result.location));
        break;
      case 'detail':
        await replyLineMessage(replyToken, buildShopProductDetailMessages(result.product, 'all', result.location));
        break;
      case 'list':
      case 'stale':
        await replyLineMessage(replyToken, [
          ...(result.kind === 'stale' ? [{ type: 'text' as const, text: '這個規格目前不在可選購的搜尋結果中，已回到原搜尋。' }] : []),
          ...buildShopProductMessages('all', result.products, { page: result.location.page, search: result.location.query }),
        ]);
        break;
    }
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
    const parsedCategory = parseShopCategory(params.get('category'));
    const category = parsedCategory ?? 'all';
    const navigation = parsedCategory ? { page: parseShopDetailReturnPage(params) } : { unknownCategory: true };
    try {
      const snapshot = await getLineShopProductDetailSnapshot(variantId, category);
      if (!snapshot || !await isLineShopVariantCheckoutReady(variantId)) {
        await replyLineMessage(replyToken, buildShopDetailFailureMessages(category, variantId, false, navigation));
        return;
      }
      const { product, candidates, hasOtherSpecs } = snapshot;
      if (!hasOtherSpecs) {
        await replyLineMessage(replyToken, buildShopProductDetailMessages(product, category, undefined, undefined, navigation));
        return;
      }
      let options: ReturnType<typeof resolveLineShopDetailOptions>;
      if (!candidates.length) {
        options = { kind: 'ready', choices: [], hasOtherSpecs: true };
      } else {
        try {
          const ready = await readLineShopDetailReadyIds([product.variantId, ...candidates.map(candidate => candidate.variantId)]);
          options = resolveLineShopDetailOptions(snapshot, ready);
          if (options.kind === 'retry') console.warn('[line/shop] detail_options_primary_changed');
        } catch {
          options = { kind: 'retry', reason: 'unavailable' };
          console.warn('[line/shop] detail_options_read_failed');
        }
      }
      await replyLineMessage(replyToken, buildShopProductDetailMessages(product, category, undefined, options, navigation));
    } catch (err) {
      console.error('[line/shop] product detail unavailable', err);
      await replyLineMessage(replyToken, buildShopDetailFailureMessages(category, variantId, true, navigation));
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

  if (action === 'jar_vault' || action === 'vault' || action === 'jar_member') {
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
      await replyLineMessage(replyToken, buildRegisterGateMessages());
      return;
    }
    const groups = await listCouponsForCustomer(customer.id);
    await replyLineMessage(replyToken, buildCouponListMessages(groups));
    return;
  }

  if (action === 'cp_groom') {
    if (!customer) {
      await replyLineMessage(replyToken, buildRegisterGateMessages());
      return;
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
    const stats = await getJarExchangeStatsForCustomer(customer.id);
    if (stats.pointsBalance < GROOMING_COUPON_POINTS) {
      const { progressLine } = rewardProgress(stats.pointsBalance);
      await replyLineText(
        replyToken,
        `還差一點。需 ${GROOMING_COUPON_POINTS} 點（目前 ${stats.pointsBalance}）。\n${progressLine}`,
      );
      return;
    }
    await replyLineMessage(
      replyToken,
      buildGroomingRedeemConfirmMessages({
        storeId,
        storeName,
        pointsBalance: stats.pointsBalance,
        discountAmount: getRefillStoreCouponDiscount(storeId, storeName),
      }),
    );
    return;
  }

  if (action === 'cp_groom_ok') {
    if (!customer) {
      await replyLineText(replyToken, JAR_ENTER_BLOCKED_GUEST);
      return;
    }
    const result = await redeemGroomingCouponForCustomer(customer.id);
    if (!result.ok) {
      await replyLineText(replyToken, result.error);
      return;
    }
    await replyLineTextWithMenu(
      replyToken,
      lineUserId,
      formatGroomingRedeemSuccessMessage({
        couponCode: result.coupon.couponCode,
        storeName: result.coupon.storeName,
        discountAmount: result.coupon.discountAmount,
        expiresAt: result.coupon.expiresAt,
        balanceAfter: result.balanceAfter,
      }),
      { registered: true },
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

  if (action === 'rd' && customer) {
    const rewards = await listActiveRewardsForLine();
    const reward = await resolveRewardFromLineInput(params.get('i') ?? '', rewards);
    if (!reward) {
      await replyLineText(replyToken, `找不到這個，再點「${LINE_BTN.redeem}」試試。`);
      return;
    }
    const result = await redeemRewardForCustomer(customer.id, reward.id);
    if (!result.ok) {
      await replyLineText(replyToken, result.error);
      return;
    }
    await replyLineText(
      replyToken,
      `換到了：${reward.rewardName}\n花 ${result.pointsSpent} 點，剩 ${result.balanceAfter}\n券碼：${result.couponCode}`,
    );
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
