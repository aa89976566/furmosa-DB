import type { Prisma } from '@prisma/client';
import { reportShopTransfer, shopPaymentState, type ShopDraft, type TransferRef } from './shop-transfer';
import { buildLineShopCardPaymentMessage } from '@/lib/line/shop-card-payment';
import { acceptsLineShopCardPayments, lineShopPaymentUrl, registerLineShopPayment } from '@/lib/line/shop-card-payment-service';
import { buildShopHomeMessages, buildShopProductMessages, buildShopFallbackMessages, shopCategoryQuickReplies, shoppingNavigationRows } from '@/lib/line/shop-flex';
import { randomUUID } from 'node:crypto';
import { SEVEN_ELEVEN_STORE_FINDER_URL } from '@/lib/campaigns/jiba-two-piece/store-search';
import {
  checkoutConversationIntent,
  normalizeCheckoutText,
  looksLikeCheckoutField,
  readCheckoutContact,
  readCheckout711Details,
  readCheckoutName,
  readCheckoutPhone,
  readCheckoutStore,
} from '@/lib/line/shop-checkout-input';
import { requireJibaTransferAccount, type JibaTransferAccount } from '@/lib/campaigns/jiba-two-piece/transfer-env';
import {
  clearLineChatSession,
  getLineChatSession,
  isShopCartExpired,
  restoreSavedCart,
  isLineSessionRecent,
  parseLineShopDraft,
  type LineShopCartItem,
  upsertLineChatSession,
} from '@/lib/line/chat-session';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import {
  findLineShopProduct,
  listLineShopListing,
  listLineShopProducts,
  selectLineShopVariant,
  type LineShopListing,
  type LineShopProduct,
} from '@/lib/line/shop-catalog';
import type { LineReplyMessage } from '@/lib/line/reply';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { nextSourceOrderNumber, SOURCE_ORDER_PREFIX } from '@/lib/orders/source-order-number';
import { prisma } from '@/lib/prisma';
import { SHIPPING_FEE_HOME_BLACK_CAT } from '@/lib/shipping-policy';

export const LINE_SHOP_FREE_SHIPPING_THRESHOLD = 1199;
export const LINE_SHOP_711_FEE = 60;

// Older carts omit this field. A new selection must remain mapped to the same HQ tier.
type LineShopDraft = Omit<ShopDraft, 'items'> & {
  items: Array<LineShopCartItem & { priceTierId?: string }>;
};

type CheckoutStep = 'ASK_NAME' | 'ASK_PHONE' | 'ASK_DESTINATION' | 'CONFIRM_ORDER' | 'ASK_LAST5';
type ShopStep = 'CART' | CheckoutStep | `PAUSED_${CheckoutStep}`;
const expiredCartText = '上次的購物車已超過 24 小時，請重新選購。已成立的訂單不受影響。';

const checkoutStepLabel: Record<CheckoutStep, string> = {
  ASK_NAME: '填收件人姓名',
  ASK_PHONE: '填收件人手機',
  ASK_DESTINATION: '填取貨門市或宅配地址',
  CONFIRM_ORDER: '確認訂單',
  ASK_LAST5: '付款',
};

type CheckoutField = NonNullable<LineShopDraft['editingCheckoutField']>;
const checkoutFieldEdits: Record<CheckoutField, { action: string; step: CheckoutStep }> = {
  name: { action: '改姓名', step: 'ASK_NAME' },
  phone: { action: '改手機', step: 'ASK_PHONE' },
  destination: { action: '改取貨資料', step: 'ASK_DESTINATION' },
};
const returnToConfirmation = '返回訂單確認';

function resumableStep(step: string) {
  const savedStep = step.replace(/^PAUSED_/, '');
  return isCheckoutStep(savedStep) ? savedStep : undefined;
}

function isCheckoutStep(step: string): step is CheckoutStep {
  return ['ASK_NAME', 'ASK_PHONE', 'ASK_DESTINATION', 'CONFIRM_ORDER', 'ASK_LAST5'].includes(step);
}

const checkoutAction = (label: string) => ({
  type: 'action' as const,
  action: { type: 'message' as const, label, text: label },
});

async function replyCheckout(
  replyToken: string, text: string,
  actions: NonNullable<LineReplyMessage['quickReply']>['items'] = [],
  showNavigation = false,
) {
  const items = [...actions, checkoutAction('回購物車'), checkoutAction('取消結帳'), checkoutAction('人工客服')];
  if (!showNavigation) {
    await replyLineMessage(replyToken, [{ type: 'text', text, quickReply: { items } }]);
    return;
  }
  const navigation: LineReplyMessage = {
    type: 'flex',
    altText: '購物車｜繼續逛街｜進入官網｜聯繫客服',
    contents: {
      type: 'bubble', size: 'kilo',
      body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: shoppingNavigationRows() },
    },
    quickReply: { items },
  };
  await replyLineMessage(replyToken, [{ type: 'text', text }, navigation]);
}

export function shopCartSubtotal(items: LineShopCartItem[]) {
  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function resolveLineShopShipping(subtotal: number) {
  return subtotal >= LINE_SHOP_FREE_SHIPPING_THRESHOLD
    ? { mode: 'home' as const, fee: 0, label: '宅配免運' }
    : { mode: '711' as const, fee: LINE_SHOP_711_FEE, label: '7-ELEVEN 取貨' };
}

export function computeLineShopCartSummary(items: LineShopCartItem[]) {
  const subtotal = shopCartSubtotal(items);
  const shipping = resolveLineShopShipping(subtotal);
  return {
    subtotal,
    shippingMode: shipping.mode,
    shippingFee: shipping.fee,
    shippingLabel: shipping.label,
    freeShippingGap: Math.max(0, LINE_SHOP_FREE_SHIPPING_THRESHOLD - subtotal),
    total: subtotal + shipping.fee,
  };
}

function resetDraftAfterCatalogChange(draft: LineShopDraft, items: LineShopCartItem[]): LineShopDraft {
  const next: LineShopDraft = { ...draft, items };
  delete next.checkoutHintStep;
  delete next.editingCheckoutField;
  delete next.shippingMode;
  delete next.recipientName;
  delete next.phone;
  delete next.addressOrStore;
  delete next.storeId;
  delete next.orderId;
  delete next.orderNumber;
  delete next.checkoutKey;
  return next;
}

export function revalidateLineShopDraft(
  draft: LineShopDraft, products: LineShopProduct[], tiers?: ReadonlyMap<string, { id: string } | null>,
) {
  const unavailableTitles: string[] = [];
  let changed = false;
  const items = draft.items.map((item) => {
    const matches = products.filter((entry) =>
      entry.variantId === item.variantId || entry.variants?.some((variant) => variant.id === item.variantId));
    const selected = matches.length === 1 ? selectLineShopVariant(matches[0], item.variantId) : null;
    const tier = tiers?.get(item.variantId);
    if (!selected?.available || selected.id !== item.productId ||
        (tiers && (!tier || (item.priceTierId && tier.id !== item.priceTierId))) ||
        !Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
        !Number.isSafeInteger(selected.price) || selected.price <= 0 ||
        !Number.isSafeInteger(selected.price * item.quantity)) {
      unavailableTitles.push(titleWithVariant(item.title, item.variantTitle));
      return item;
    }
    if (selected.price === item.price && selected.variantTitle === item.variantTitle) return item;
    changed = true;
    return { ...item, price: selected.price, variantTitle: selected.variantTitle };
  });
  if (unavailableTitles.length > 0) return { status: 'unavailable' as const, draft, unavailableTitles };
  if (!changed) return { status: 'valid' as const, draft, unavailableTitles };
  return {
    status: 'changed' as const,
    draft: resetDraftAfterCatalogChange(draft, items),
    unavailableTitles,
  };
}

function money(value: number) {
  return `NT$${Math.round(value).toLocaleString('zh-TW')}`;
}

const CART_INK = '#25231F';
const CART_YELLOW = '#FFD84D';
const CART_LINE = '#E5E1DA';
// Leave room for variation names, unit prices, thumbnails and controls in a Flex bubble.
const CART_PAGE_SIZE = 4;

function cartPostback(label: string, data: string, displayText = label) {
  return { type: 'postback' as const, label, data, displayText };
}

function cartAmount(label: string, amount: number, total = false) {
  return { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
    { type: 'text', text: label, color: CART_INK, size: total ? 'md' : 'sm', wrap: true, weight: total ? 'bold' : 'regular' },
    { type: 'text', text: money(amount), color: CART_INK, size: total ? 'xl' : 'sm', align: 'end', flex: 0, weight: 'bold' },
  ] };
}

function titleWithVariant(title: string, variant?: string) {
  return variant && !['單一規格', 'Default Title'].includes(variant) && !title.normalize('NFKC').includes(variant.normalize('NFKC'))
    ? `${title}｜${variant}` : title;
}

function cartItemRow(item: LineShopCartItem, page: number, editable: boolean) {
  const title = titleWithVariant(item.title, item.variantTitle?.trim());
  const quantityButton = (label: string, quantity: number, displayText: string) => ({
    type: 'box', layout: 'vertical', width: '32px', height: '36px', justifyContent: 'center',
    action: cartPostback(label, `jd=shop_cart_qty&variant=${encodeURIComponent(item.variantId)}&from=${item.quantity}&to=${quantity}&page=${page}`, displayText),
    contents: [{ type: 'text', text: label, color: CART_INK, size: 'sm', align: 'center' }],
  });
  const image = item.imageUrl?.startsWith('https://') ? [{
    type: 'box', layout: 'vertical', width: '48px', height: '48px', cornerRadius: '6px',
    contents: [{ type: 'image', url: item.imageUrl, size: 'full', aspectRatio: '1:1', aspectMode: 'cover' }],
  }] : [];
  const quantity = {
    type: 'box', layout: 'horizontal', alignItems: 'center', flex: 0,
    borderWidth: '1px', borderColor: CART_LINE, cornerRadius: '8px',
    contents: [
      quantityButton('−', item.quantity - 1, item.quantity === 1 ? '移除商品' : '減少一件'),
      { type: 'text', text: String(item.quantity), color: CART_INK, size: 'sm', align: 'center', flex: 0 },
      quantityButton('＋', item.quantity + 1, '增加一件'),
    ],
  };
  return { type: 'box', layout: 'vertical', spacing: 'xs', contents: [
    { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
      ...image,
      { type: 'box', layout: 'vertical', spacing: 'xs', contents: [
        { type: 'text', text: title, weight: 'bold', color: CART_INK, size: 'sm', wrap: true, maxLines: 2 },
        { type: 'text', text: `單價 ${money(item.price)}`, size: 'xs', color: CART_INK },
        { type: 'box', layout: 'horizontal', spacing: 'sm', alignItems: 'center', contents: [
          ...(editable ? [quantity] : [{ type: 'text', text: `數量 ${item.quantity}`, size: 'sm', color: CART_INK }]),
          { type: 'text', text: money(item.price * item.quantity), color: CART_INK, size: 'md', weight: 'bold', align: 'end', flex: 0 },
        ] },
      ] },
    ] },
    { type: 'separator', color: CART_LINE, margin: 'sm' },
  ] };
}

export function buildLineShopCartMessages(
  draft: LineShopDraft,
  checkoutStep?: CheckoutStep,
  requestedPage = 1,
): LineReplyMessage[] {
  const summary = computeLineShopCartSummary(draft.items);
  const previous = draft.previousTransfer;
  const previousButton = previous ? [{
    type: 'button', height: 'sm', style: 'link',
    action: { type: 'postback', label: '查看上筆訂單', data: `jd=fm_line_orders&number=${encodeURIComponent(previous.orderNumber)}` },
  }] : [];
  if (draft.items.length === 0) return [{
    type: 'flex',
    altText: '購物車目前是空的｜回商品分類逛逛',
    contents: {
      type: 'bubble', size: 'kilo',
      body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', contents: [
        { type: 'text', text: '購物車目前是空的', size: 'lg', color: CART_INK, weight: 'bold', wrap: true },
        { type: 'text', text: '先從商品分類挑一樣喜歡的。', size: 'sm', color: CART_INK, wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', paddingAll: '18px', paddingTop: '0px', contents: [{
        type: 'button', style: 'primary', color: CART_YELLOW, height: 'sm',
        action: cartPostback('開始逛商品', 'jd=shop_home'),
      }, ...previousButton] },
    },
  }];
  const pageCount = Math.ceil(draft.items.length / CART_PAGE_SIZE);
  const page = Math.min(pageCount, Math.max(1, requestedPage));
  const visibleItems = draft.items.slice((page - 1) * CART_PAGE_SIZE, page * CART_PAGE_SIZE);
  const checkoutLabel = checkoutStep === 'ASK_LAST5' ? '查看付款資訊'
    : checkoutStep ? '繼續結帳' : '確認金額，繼續結帳';
  const nextStep = checkoutStep === 'ASK_DESTINATION'
    ? summary.shippingMode === '711' ? '選 7-ELEVEN 取貨門市' : '填宅配地址'
    : checkoutStep ? checkoutStepLabel[checkoutStep] : undefined;
  const progress = checkoutStep === 'ASK_LAST5'
    ? `訂單 ${draft.orderNumber ?? ''}｜查看最新付款進度`
    : nextStep ? `上次停在：${nextStep}` : undefined;
  const checkoutButton = cartPostback(checkoutLabel, 'jd=shop_checkout');
  const browse = cartPostback('繼續逛街', 'jd=shop_browse');
  const support = cartPostback('聯繫客服', 'jd=shop_support');
  return [{
    type: 'flex',
    altText: `購物車 ${draft.items.reduce((sum, item) => sum + item.quantity, 0)} 件｜小計 ${money(summary.subtotal)}`,
    contents: {
      type: 'bubble', size: 'mega',
      styles: { body: { backgroundColor: '#FFFFFF' }, footer: { backgroundColor: '#FFFFFF' } },
      body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '16px', contents: [
        { type: 'text', text: '匠寵購物車', size: 'xl', color: CART_INK, weight: 'bold' },
        ...(draft.items.some(item => item.category === 'weekly' || item.category === 'five_pack') ? [{
          type: 'text', text: '官網限定優惠不適用於 LINE，以下按原價計算。', size: 'sm', color: CART_INK, wrap: true,
        }] : []),
        ...visibleItems.map(item => cartItemRow(item, page, !draft.orderId && checkoutStep !== 'ASK_LAST5')),
        ...(pageCount > 1 ? [{ type: 'box', layout: 'horizontal', alignItems: 'center', contents: [
          ...(page > 1 ? [{ type: 'button', height: 'sm', action: cartPostback('上一頁', `jd=shop_cart&page=${page - 1}`) }] : []),
          { type: 'text', text: `${page} / ${pageCount}`, color: CART_INK, size: 'sm', align: 'center' },
          ...(page < pageCount ? [{ type: 'button', height: 'sm', action: cartPostback('下一頁', `jd=shop_cart&page=${page + 1}`) }] : []),
        ] }] : []),
        { type: 'text', text: summary.freeShippingGap ? `再買 ${money(summary.freeShippingGap)} 即享宅配免運` : '已享宅配免運',
          size: 'sm', color: CART_INK, wrap: true },
        cartAmount('商品小計', summary.subtotal),
        cartAmount(summary.shippingMode === 'home' ? '宅配運費' : '7-ELEVEN 取貨運費', summary.shippingFee),
        { type: 'separator', color: CART_LINE },
        cartAmount('應付總額', summary.total, true),
        ...(progress ? [{ type: 'text', text: progress, size: 'sm', color: CART_INK, wrap: true }] : []),
      ] },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '16px', paddingTop: '0px', contents: [
        { type: 'box', layout: 'vertical', height: '44px', cornerRadius: '8px', justifyContent: 'center',
          backgroundColor: CART_YELLOW, action: checkoutButton, contents: [
            { type: 'text', text: checkoutLabel, color: CART_INK, size: 'md', weight: 'bold', align: 'center', wrap: true },
          ] },
        ...previousButton,
        { type: 'box', layout: 'horizontal', contents: [browse, support].map(action => ({
          type: 'box', layout: 'vertical', paddingAll: '8px', action, contents: [
            { type: 'text', text: action.label, color: CART_INK, size: 'sm', weight: 'bold', align: 'center' },
          ],
        })) },
      ] },
    },
    quickReply: { items: [
      { type: 'action', action: checkoutButton },
      { type: 'action', action: browse },
      ...shopCategoryQuickReplies(),
    ] },
  }];
}

async function save(lineUserId: string, step: ShopStep, draft: LineShopDraft) {
  return upsertLineChatSession(lineUserId, 'shop', step, draft);
}

async function currentShop(lineUserId: string, explicitRecovery = false) {
  let session = await getLineChatSession(lineUserId);
  if (session && session.flow !== 'shop' && explicitRecovery) session = await restoreSavedCart(session);
  if (!session || session.flow !== 'shop') return null;
  if (!explicitRecovery && !isLineSessionRecent(session)) return null;
  const expired = isShopCartExpired(session.updatedAt.getTime());
  if (expired) await restoreSavedCart(session); // Forget recipient data; keep only the original expiry clock.
  const draft: LineShopDraft = expired ? { items: [] } : parseLineShopDraft(session.payload);
  return { session, draft, expired };
}

export async function pauseLineShopForNavigation(lineUserId: string, pointsOnly = false) {
  if (!pointsOnly) return clearLineChatSession(lineUserId);
  // Point lookups never load the checkout or change its 24-hour recovery clock.
  await prisma.$executeRaw`
    UPDATE "LineChatSession" SET "step" = 'PAUSED_' || "step"
    WHERE "lineUserId" = ${lineUserId} AND "flow" = 'shop'
      AND "step" IN ('ASK_NAME', 'ASK_PHONE', 'ASK_DESTINATION', 'CONFIRM_ORDER', 'ASK_LAST5')
  `;
}

function expiredCartMessages(onlyNotice = false): LineReplyMessage[] {
  return [{ type: 'text', text: expiredCartText }, ...(onlyNotice ? [] : buildLineShopCartMessages({ items: [] }))];
}

export async function getLineShopCartMessages(lineUserId: string, onlyResumable = false, page = 1) {
  const pending = await findPendingLineShopCardPayment(lineUserId);
  if (pending) {
    const card = savedLineShopPaymentCard(pending, true);
    if (card) return [card];
  }
  const current = await currentShop(lineUserId, true);
  if (current?.expired) return expiredCartMessages(onlyResumable);
  const step = current ? resumableStep(current.session.step) : undefined;
  if (current?.draft.orderId && step === 'ASK_LAST5') {
    return shopPaymentMessages(lineUserId, current.draft.orderNumber ?? '', {
      ref: submittedRef(current.draft), resumed: true, overview: current.draft,
    });
  }
  if (onlyResumable && !current?.draft.items.length) return [];
  return buildLineShopCartMessages(current?.draft ?? { items: [] }, step, page);
}

// Prices come from the current storefront. HQ identifies the exact sellable tier for fulfilment.
async function activeVariantTiers(variantIds: string[], db: Pick<Prisma.TransactionClient, 'productPriceTier'> = prisma) {
  const tiers = await db.productPriceTier.findMany({
    where: {
      shopifyVariantId: { in: [...new Set(variantIds)] }, status: 'active',
      product: { status: 'active', productCategory: 'STANDARD' },
    },
    select: {
      id: true, shopifyVariantId: true, productId: true, product: { select: { name: true } },
      sku: true, shopifySku: true, weightGrams: true, unit: true,
    },
  });
  const unique = new Map<string, (typeof tiers)[number] | null>();
  for (const tier of tiers) {
    const id = tier.shopifyVariantId;
    if (id) unique.set(id, unique.has(id) ? null : tier);
  }
  return unique;
}

type ActiveTiers = Awaited<ReturnType<typeof activeVariantTiers>>;

async function checkoutReadyProducts(products: LineShopProduct[], category: LineShopListing) {
  if (!products.length) return [];
  const ready = await activeVariantTiers(products.flatMap(product =>
    product.variants?.filter(v => v.available).map(v => v.id) ?? [product.variantId]));
  return products.flatMap((product): LineShopProduct[] => {
    if (category === 'weekly') return [{ ...product, websiteOnly: !ready.get(product.variantId) }];
    if (!product.variants) return product.available && ready.get(product.variantId) ? [product] : [];
    const variants = product.variants.filter(v => v.available && ready.get(v.id));
    if (!variants.length) return [];
    const selected = selectLineShopVariant(product, variants.find(v => v.id === product.variantId)?.id ?? variants[0].id);
    return selected ? [{ ...selected, variants }] : [];
  });
}

export async function listCheckoutReadyLineShopProducts(category: LineShopListing) {
  return checkoutReadyProducts(await listLineShopListing(category), category);
}

export async function findCheckoutReadyLineShopProduct(variantId: string, category: LineShopListing = 'all') {
  const product = await findLineShopProduct(variantId, category, true);
  if (!product) return;
  const [ready] = await checkoutReadyProducts([product], category);
  return ready?.variantId === variantId && !ready.websiteOnly ? ready : undefined;
}

export async function currentShopHomeMessages(load = listCheckoutReadyLineShopProducts) {
  const groups = await load('group_buy').catch(() => []);
  return buildShopHomeMessages(groups.length > 0);
}

export async function refreshedShopMessages(load = listCheckoutReadyLineShopProducts): Promise<LineReplyMessage[]> {
  const notice: LineReplyMessage = { type: 'text', text: '這張商品卡已更新，目前無法加入購物車。' };
  try {
    const weekly = await load('weekly');
    if (weekly.length) return [notice, ...buildShopProductMessages('weekly', weekly)];
  } catch {
    // An unavailable promotion feed must not strand the customer.
  }
  try {
    const products = await load('all');
    return [notice, ...buildShopProductMessages('all', products)];
  } catch {
    return [notice, ...buildShopFallbackMessages('all')];
  }
}

async function checkoutTier(variantId: string) {
  return (await activeVariantTiers([variantId])).get(variantId);
}

export async function isLineShopVariantCheckoutReady(variantId: string) {
  return Boolean(await checkoutTier(variantId));
}

export function cartForNewItem(current?: LineShopDraft): LineShopDraft {
  // A submitted basket belongs to its order, never copy its items or recipient into a new one.
  return current?.orderId ? { items: [], previousTransfer: submittedRef(current) }
    : current ?? { items: [] };
}

export async function addLineShopItem(
  lineUserId: string,
  variantId: string,
  category: LineShopListing = 'all',
) {
  if (await findPendingLineShopCardPayment(lineUserId)) {
    return { ok: false as const, error: '你有一筆待付款訂單。輸入「繼續結帳」即可接回原訂單。' };
  }
  const product = await findLineShopProduct(variantId, category, true);
  const tier = product && await checkoutTier(variantId);
  if (!product || !tier) {
    return { ok: false as const, refresh: true as const, error: '這張商品卡已更新，目前無法加入購物車。' };
  }
  const current = await currentShop(lineUserId, true);
  const draft = cartForNewItem(current?.draft);
  const existing = draft.items.find((item) => item.variantId === variantId);
  if (existing) {
    if (existing.productId !== product.id || (existing.priceTierId && existing.priceTierId !== tier.id)) {
      return { ok: false as const, error: '規格已更新，請回購物車移除原品項後重新選購。' };
    }
    existing.priceTierId = tier.id;
    existing.quantity += 1;
    existing.price = product.price;
    existing.category = category;
  }
  else draft.items.push({
    productId: product.id,
    priceTierId: tier.id,
    title: product.title,
    variantId: product.variantId,
    variantTitle: product.variantTitle,
    price: product.price,
    quantity: 1,
    imageUrl: product.imageUrl,
    category,
  });
  const previous = current && !current.expired && !current.draft.orderId
    ? resumableStep(current.session.step) : undefined;
  const step = pausedAfterCartChange(draft, previous);
  await save(lineUserId, step, draft);
  return { ok: true as const, draft, step: resumableStep(step), notice: current?.expired ? expiredCartText : undefined };
}

function pausedAfterCartChange(draft: LineShopDraft, previous?: CheckoutStep): ShopStep {
  delete draft.checkoutHintStep;
  if (!previous || previous === 'ASK_LAST5') return 'CART';
  const { shippingMode } = computeLineShopCartSummary(draft.items);
  if (shippingMode !== draft.shippingMode) {
    draft.shippingMode = shippingMode;
    delete draft.addressOrStore;
    delete draft.storeId;
    delete draft.editingCheckoutField;
    if (!readCheckoutName(draft.recipientName ?? '')) return 'PAUSED_ASK_NAME';
    if (!readCheckoutPhone(draft.phone ?? '')) return 'PAUSED_ASK_PHONE';
    return 'PAUSED_ASK_DESTINATION';
  }
  return `PAUSED_${previous}`;
}

export async function changeLineShopCartQuantity(
  lineUserId: string, variantId: string, from: number, to: number,
): Promise<string | undefined> {
  if (!/^\d+$/.test(variantId) || !Number.isSafeInteger(from) || from < 1 ||
      !Number.isSafeInteger(to) || to < 0 || Math.abs(to - from) !== 1) {
    return '這個數量按鈕已失效，請使用最新的購物車。';
  }
  const current = await currentShop(lineUserId, true);
  if (!current) return '原本的購物車已過期，可以重新逛商品。';
  if (current.expired) return; // the refreshed cart already includes the expiry notice
  const { session, draft } = current;
  if (draft.orderId || resumableStep(session.step) === 'ASK_LAST5') return '訂單已送出，需要修改請聯繫客服。';
  const item = draft.items.find(entry => entry.variantId === variantId);
  if (!item || item.quantity !== from) return '購物車已更新，請使用最新的購物車。';

  if (to > from) {
    const product = await findLineShopProduct(variantId, item.category ?? 'all', true);
    if (!product || product.id !== item.productId) return '這項商品目前無法再增加，請重新開啟商品列表。';
    const tier = await checkoutTier(variantId);
    if (!tier || (item.priceTierId && item.priceTierId !== tier.id)) return '規格已更新，請移除原品項後重新選購。';
    item.priceTierId = tier.id;
    item.price = product.price;
  }
  item.quantity = to;
  if (to === 0) draft.items = draft.items.filter(entry => entry.variantId !== variantId);

  const step = pausedAfterCartChange(draft, resumableStep(session.step));
  const updated = await prisma.lineChatSession.updateMany({
    where: { lineUserId, flow: 'shop', step: session.step, payload: session.payload, updatedAt: session.updatedAt },
    data: draft.items.length
      ? { step, payload: JSON.stringify(draft) }
      : { step: 'CART', payload: JSON.stringify({ items: [], previousTransfer: draft.previousTransfer }) },
  });
  if (updated.count !== 1) return '購物車已更新，請使用最新的購物車。';
}

async function replyUnavailableVariants(replyToken: string, titles: string) {
  await replyCheckout(replyToken,
    `以下規格目前無法購買，訂單尚未建立：${titles}。請回購物車移除或改選其他規格。`, [], true);
}

async function verifyCheckoutDraft(replyToken: string, lineUserId: string, draft: LineShopDraft) {
  let catalog: LineShopProduct[];
  let tiers: ActiveTiers;
  try {
    [catalog, tiers] = await Promise.all([
      listLineShopProducts('all', { limit: Infinity, forceRefresh: true }),
      activeVariantTiers(draft.items.map(item => item.variantId)),
    ]);
  } catch (error) {
    console.error('[line/shop] checkout catalog refresh failed', error);
    await replyLineText(replyToken, '目前無法確認最新商品資料，訂單尚未建立。請稍後再試。');
    return;
  }
  const validation = revalidateLineShopDraft(draft, catalog, tiers);
  if (validation.status === 'unavailable') {
    await replyUnavailableVariants(replyToken, validation.unavailableTitles.join('、'));
    return;
  }
  if (validation.status === 'changed') {
    await save(lineUserId, 'CART', validation.draft);
    await replyLineMessage(replyToken, [
      { type: 'text', text: '商品價格或規格已更新，訂單尚未建立。請重新確認購物車後再結帳。' },
      ...buildLineShopCartMessages(validation.draft),
    ], { lineUserId });
    return;
  }
  // The payment ledger uses a positive PostgreSQL integer amount.
  const { total } = computeLineShopCartSummary(draft.items);
  if (!draft.items.length || !Number.isSafeInteger(total) || total < 1 || total > 2_147_483_647) {
    await replyLineText(replyToken, '目前無法確認訂單金額，請回購物車確認商品與數量。');
    return;
  }
  return tiers;
}

export async function startLineShopCheckout(replyToken: string, lineUserId: string) {
  const pending = await findPendingLineShopCardPayment(lineUserId);
  if (pending) {
    const card = savedLineShopPaymentCard(pending, true);
    if (card) {
      await replyLineMessage(replyToken, [card]);
      return;
    }
  }
  const current = await currentShop(lineUserId, true);
  if (current?.expired) {
    await replyLineMessage(replyToken, expiredCartMessages(), { lineUserId });
    return;
  }
  if (current?.draft.orderId && resumableStep(current.session.step) === 'ASK_LAST5') {
    return resumeLineShopPayment(replyToken, lineUserId, current);
  }
  if (!current || current.draft.items.length === 0) {
    await replyLineMessage(replyToken, buildLineShopCartMessages({ items: [] }), { lineUserId });
    return;
  }
  const tiers = await verifyCheckoutDraft(replyToken, lineUserId, current.draft);
  if (!tiers) return;
  const summary = computeLineShopCartSummary(current.draft.items);
  const draft: LineShopDraft = {
    ...current.draft,
    shippingMode: summary.shippingMode,
    checkoutKey: current.draft.checkoutKey ?? randomUUID(),
  };
  const step = resumableStep(current.session.step) ?? 'ASK_NAME';
  delete draft.checkoutHintStep;
  if (step === 'CONFIRM_ORDER' && !draft.editingCheckoutField && acceptsLineShopCardPayments()) {
    await save(lineUserId, step, draft);
    await createAndReplyLineShopPayment(replyToken, lineUserId, draft, tiers);
    return;
  }
  await save(lineUserId, step, draft);
  const intro = step !== 'CONFIRM_ORDER'
    ? `商品小計 ${money(summary.subtotal)}，${summary.shippingLabel}，運費 ${money(summary.shippingFee)}，合計 ${money(summary.total)}。\n\n`
    : '';
  await promptCheckout(replyToken, lineUserId, step, draft, intro);
}

const lineTransferKeys = ['LINE_SHOP_TRANSFER_BANK_NAME', 'LINE_SHOP_TRANSFER_BANK_CODE', 'LINE_SHOP_TRANSFER_ACCOUNT'] as const;

function requireLineShopTransferAccount() {
  if (!lineTransferKeys.some(key => process.env[key] !== undefined)) return requireJibaTransferAccount();
  return requireJibaTransferAccount({
    JIBA_TRANSFER_BANK_NAME: process.env.LINE_SHOP_TRANSFER_BANK_NAME,
    JIBA_TRANSFER_BANK_CODE: process.env.LINE_SHOP_TRANSFER_BANK_CODE,
    JIBA_TRANSFER_ACCOUNT: process.env.LINE_SHOP_TRANSFER_ACCOUNT,
    NODE_ENV: process.env.NODE_ENV,
  });
}

export function lineShopPaymentText(orderNumber: string, total: number, transfer: JibaTransferAccount, detached = false) {
  const reply = detached ? `匯款後請回覆「${orderNumber} 末五碼 12345」，把 12345 換成轉出帳號末 5 碼。`
    : `匯款後請回覆轉出帳號末 5 碼。稍後可輸入「查看付款資訊 ${orderNumber}」。`;
  return `訂單 ${orderNumber}｜應付 ${money(total)}\n\n匯款資訊\n銀行：${transfer.bankName}（${transfer.bankCode}）\n帳號：${transfer.account}\n\n${reply}我們確認入帳後會安排出貨。`;
}

async function findPendingLineShopCardPayment(lineUserId: string) {
  if (!acceptsLineShopCardPayments()) return null;
  return prisma.lineShopPayment.findFirst({
    where: {
      lineUserId,
      status: { in: ['ready', 'card_open'] },
      expiresAt: { gt: new Date() },
      order: { paymentStatus: 'unpaid', status: { not: 'cancelled' }, deletedAt: null, archivedAt: null },
    },
    orderBy: { createdAt: 'desc' },
    include: { order: { include: { items: true } } },
  });
}

function savedLineShopPaymentCard(
  payment: NonNullable<Awaited<ReturnType<typeof findPendingLineShopCardPayment>>>,
  resumed: boolean,
) {
  if (payment.order.total !== payment.amount) return null;
  const paymentUrl = lineShopPaymentUrl(payment);
  if (!paymentUrl) return null;
  const { order } = payment;
  const delivery = order.shippingMethod === 'home'
    ? '宅配'
    : ['7-ELEVEN 取貨', order.cvsStoreName].filter(Boolean).join(' ');
  return buildLineShopCardPaymentMessage({
    orderNumber: order.orderNumber,
    total: payment.amount,
    items: order.items.map((item) => `${item.productName} ${money(item.unitPrice)} ×${item.quantity}`),
    delivery: `${delivery}｜商品小計 ${money(order.subtotal)} ＋ 運費 ${money(order.shippingFee)}`,
    paymentUrl,
    resumed,
  });
}

function submittedRef(draft: LineShopDraft): TransferRef | undefined {
  return draft.orderId && draft.orderNumber ? {
    orderId: draft.orderId, orderNumber: draft.orderNumber,
    checkoutKey: draft.checkoutKey, amount: computeLineShopCartSummary(draft.items).total,
  } : undefined;
}

async function shopPaymentMessages(
  lineUserId: string, orderNumber: string,
  { ref, resumed = false, digits, detached, overview }: {
    ref?: TransferRef; resumed?: boolean; digits?: string; detached?: boolean; overview?: LineShopDraft;
  },
): Promise<LineReplyMessage[]> {
  const order = orderNumber ? await prisma.order.findUnique({
    where: {
      orderNumber, source: 'line', externalStore: 'line-chat',
      OR: [
        { lineShopPayment: { lineUserId } },
        ...(ref?.checkoutKey ? [{
          id: ref.orderId, externalOrderId: ref.checkoutKey, lineShopPayment: null,
          OR: [{ customerId: null }, { customer: { lineUserId } }],
        }] : []),
      ],
    },
    include: { lineShopPayment: true, items: true, customer: { select: { lineUserId: true } } },
  }) : null;
  const state = shopPaymentState(order, lineUserId, ref);
  const notice = (text: string, canReturn = false): LineReplyMessage[] => [{
    type: 'text', text, quickReply: { items: [
      ...(canReturn ? [checkoutAction('回購物車')] : []), checkoutAction('人工客服'),
    ] },
  }];
  const unavailable = () => notice('目前無法開啟這筆訂單的付款。請勿重複匯款，如有疑問請聯繫客服。');
  if (!order || state === 'unavailable') return unavailable();
  if (state === 'paid') return notice(`訂單 ${orderNumber} 已付款，我們會接續處理。`);
  if (state === 'reported') return notice(`訂單 ${orderNumber} 已收到末五碼，待人工核帳，請勿重複匯款。`);
  if (state === 'card') {
    const payment = order.lineShopPayment;
    if (!payment || !acceptsLineShopCardPayments() || payment.expiresAt <= new Date()) return unavailable();
    const card = savedLineShopPaymentCard({ ...payment, order }, resumed);
    return card ? [card] : unavailable();
  }
  if (overview) return buildLineShopCartMessages(overview, 'ASK_LAST5');
  if (digits) {
    const saved = await reportShopTransfer(prisma, order, lineUserId, ref, digits);
    return notice(saved
      ? `收到末五碼。訂單 ${orderNumber} 待人工核帳，確認入帳後才會安排出貨。`
      : '訂單狀態已更新，請重新查看付款資訊。請勿重複匯款。');
  }
  const transfer = requireLineShopTransferAccount();
  if (!transfer) return notice('目前無法讀取轉帳資料，請在這裡聯繫客服。');
  return notice(lineShopPaymentText(orderNumber, order.total, transfer, detached), true);
}

async function replyLineShopPayment(replyToken: string, lineUserId: string, draft: LineShopDraft, resumed = false) {
  return replyLineMessage(replyToken, await shopPaymentMessages(
    lineUserId, draft.orderNumber ?? '', { ref: submittedRef(draft), resumed },
  ));
}

async function resumeLineShopPayment(
  replyToken: string, lineUserId: string, { session, draft }: NonNullable<Awaited<ReturnType<typeof currentShop>>>,
) {
  const resumed = await prisma.lineChatSession.updateMany({
    where: { lineUserId, flow: 'shop', step: session.step, payload: session.payload, updatedAt: session.updatedAt },
    data: { step: 'ASK_LAST5' },
  });
  if (resumed.count !== 1) {
    await replyLineText(replyToken, '購物車已更新，請重新查看付款資訊。');
    return;
  }
  await replyLineShopPayment(replyToken, lineUserId, draft, true);
}

export async function selectLineShopBankTransfer(replyToken: string, lineUserId: string, paymentId: string) {
  const current = await currentShop(lineUserId, true);
  if (!current?.draft.orderId || resumableStep(current.session.step) !== 'ASK_LAST5' || !paymentId) {
    await replyLineText(replyToken, '請從目前的訂單重新開啟付款方式。');
    return;
  }
  if (!requireLineShopTransferAccount()) {
    await replyLineText(replyToken, '目前無法讀取轉帳資料，請在這裡聯繫客服。');
    return;
  }
  const where = {
    id: paymentId, lineUserId, orderId: current.draft.orderId,
    order: { paymentStatus: 'unpaid', status: { not: 'cancelled' }, deletedAt: null, archivedAt: null },
  } as const;
  const changed = await prisma.lineShopPayment.updateMany({
    where: { ...where, status: 'ready' },
    data: { status: 'transfer' },
  });
  if (!changed.count && !await prisma.lineShopPayment.findFirst({
    where: { ...where, status: 'transfer' }, select: { id: true },
  })) {
    await replyLineText(replyToken, '請從目前的訂單重新開啟付款方式。');
    return;
  }
  await resumeLineShopPayment(replyToken, lineUserId, current);
}

async function promptCheckout(replyToken: string, lineUserId: string, step: CheckoutStep, draft: LineShopDraft, intro = '') {
  if (draft.editingCheckoutField) {
    const destination = draft.shippingMode === 'home' ? '完整的新宅配地址' : '新的 7-ELEVEN 門市名稱與 6 碼店號';
    const instructions: Record<CheckoutField, string> = {
      name: '收件人新姓名',
      phone: '收件人新手機（09 開頭的 10 位數）',
      destination,
    };
    return replyCheckout(replyToken, `${intro}請輸入${instructions[draft.editingCheckoutField]}。其他資料會保留。`, [
      ...(draft.editingCheckoutField === 'destination' && draft.shippingMode === '711'
        ? [{ type: 'action' as const, action: { type: 'uri' as const, label: '查詢 7-ELEVEN 門市', uri: SEVEN_ELEVEN_STORE_FINDER_URL } }]
        : []),
      checkoutAction(returnToConfirmation),
    ], true);
  }
  switch (step) {
    case 'ASK_NAME':
      if (draft.phone) return replyCheckout(replyToken, `${intro}已有收件人手機，請提供收件人姓名。`);
      if (draft.shippingMode === '711') {
        return replyCheckout(replyToken,
          `${intro}請一次填好取貨資料。\n\n收件人：\n手機：\n7-ELEVEN 門市名稱：\n7-ELEVEN 門市店號：`, [
            { type: 'action', action: { type: 'uri', label: '查詢 7-ELEVEN 門市', uri: SEVEN_ELEVEN_STORE_FINDER_URL } },
          ]);
      }
      return replyCheckout(replyToken, `${intro}請提供收件人姓名。也可以把姓名和手機一起貼上。`);
    case 'ASK_PHONE':
      return replyCheckout(replyToken, `${intro}請提供收件人手機，09 開頭的 10 位數。`);
    case 'ASK_DESTINATION':
      if (draft.shippingMode === 'home') {
        return replyCheckout(replyToken, `${intro}請提供宅配地址，包含縣市、區域、街路、門牌，有樓層也請一起填寫。`);
      }
      return replyCheckout(replyToken, `${intro}請提供 7-ELEVEN 門市名稱和 6 碼店號。可先查門市，再回到這裡貼上。`, [
        { type: 'action', action: { type: 'uri', label: '查詢 7-ELEVEN 門市', uri: SEVEN_ELEVEN_STORE_FINDER_URL } },
      ]);
    case 'CONFIRM_ORDER': {
      const summary = computeLineShopCartSummary(draft.items);
      const items = draft.items.slice(0, 10).map(item =>
        `${titleWithVariant(item.title, item.variantTitle)} ${money(item.price)} ×${item.quantity}`).join('、');
      const more = draft.items.length > 10 ? ` 等 ${draft.items.length} 項` : '';
      return replyCheckout(replyToken,
        `${intro}請確認取貨資料｜${summary.shippingLabel}\n${draft.recipientName}｜手機末 3 碼 ${draft.phone?.slice(-3)}\n${draft.addressOrStore}${draft.storeId ? `（${draft.storeId}）` : ''}\n${items}${more}\n商品 ${money(summary.subtotal)} ＋ 運費 ${money(summary.shippingFee)} ＝ ${money(summary.total)}\n確認下單後會顯示匯款帳號。`,
        [
          checkoutAction('確認下單'),
          ...Object.values(checkoutFieldEdits).map(({ action }) => checkoutAction(action)),
        ], true,
      );
    }
    case 'ASK_LAST5':
      return replyLineShopPayment(replyToken, lineUserId, draft);
  }
}

async function showCheckoutConfirmation(replyToken: string, lineUserId: string, draft: LineShopDraft) {
  if (!acceptsLineShopCardPayments()) {
    await save(lineUserId, 'CONFIRM_ORDER', draft);
    await promptCheckout(replyToken, lineUserId, 'CONFIRM_ORDER', draft);
    return;
  }
  // Persist the checkout key before making the unpaid order so a retry uses the same order.
  draft.checkoutKey ??= randomUUID();
  await save(lineUserId, 'CONFIRM_ORDER', draft);
  await createAndReplyLineShopPayment(replyToken, lineUserId, draft);
}

function validLast5(text: string) {
  const match = /^(?:(?:帳號)?末\s*[5五]\s*碼[:： ]*)?(\d{5})$/.exec(text);
  return match?.[1] ?? null;
}

async function createLineShopOrder(lineUserId: string, draft: LineShopDraft, expected: ActiveTiers) {
  if (!draft.checkoutKey) throw new Error('SHOP_CHECKOUT_KEY_MISSING');
  const shipping = resolveLineShopShipping(shopCartSubtotal(draft.items));
  const customer = await findCustomerByLineUserId(lineUserId);
  return prisma.$transaction(async (tx) => {
    const prefix = SOURCE_ORDER_PREFIX.line;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-number:${prefix}`}))`;
    const existing = await tx.order.findUnique({
      where: {
        externalStore_externalOrderId: {
          externalStore: 'line-chat',
          externalOrderId: draft.checkoutKey!,
        },
      },
    });
    if (existing) return existing;
    const pending = acceptsLineShopCardPayments() ? await tx.lineShopPayment.findFirst({
      where: {
        lineUserId,
        status: { in: ['ready', 'card_open'] },
        expiresAt: { gt: new Date() },
        order: { paymentStatus: 'unpaid', status: { not: 'cancelled' }, deletedAt: null, archivedAt: null },
      },
      orderBy: { createdAt: 'desc' },
      include: { order: true },
    }) : null;
    if (pending) return pending.order;
    const last = await tx.order.findFirst({
      where: { orderNumber: { startsWith: prefix } },
      orderBy: { createdAt: 'desc' },
      select: { orderNumber: true },
    });
    const orderNumber = nextSourceOrderNumber(prefix, last?.orderNumber);
    const byVariant = await activeVariantTiers(draft.items.map(item => item.variantId), tx);
    const missing = draft.items.filter(item => {
      const current = byVariant.get(item.variantId);
      const prior = expected.get(item.variantId);
      return !current || !prior || current.id !== prior.id || current.productId !== prior.productId;
    });
    if (missing.length > 0) throw new Error(`SHOP_VARIANT_NOT_LINKED:${missing.map(item => titleWithVariant(item.title, item.variantTitle)).join('、')}`);
    const subtotal = shopCartSubtotal(draft.items);
    const note = [
      acceptsLineShopCardPayments() ? '[LINE 對話購物｜待付款]' : '[LINE 對話購物｜人工轉帳待核帳]',
      `收件人：${draft.recipientName}`,
      `手機：${draft.phone}`,
      shipping.mode === 'home' ? `宅配地址：${draft.addressOrStore}` : `7-ELEVEN 門市：${draft.addressOrStore}`,
    ].join('\n');
    const order = await tx.order.create({
      data: {
        orderNumber,
        source: 'line',
        externalStore: 'line-chat',
        externalOrderId: draft.checkoutKey,
        status: 'draft',
        paymentStatus: 'unpaid',
        shippingFeeType: shipping.fee === 0 ? 'free' : 'unpaid',
        fulfillmentStatus: 'pending',
        customerId: customer?.id ?? null,
        subtotal,
        shippingFee: shipping.fee,
        companyShippingCost: shipping.mode === 'home' ? SHIPPING_FEE_HOME_BLACK_CAT : 0,
        total: subtotal + shipping.fee,
        shippingMethod: shipping.mode === 'home' ? 'home' : 'convenience',
        shippingAddress: draft.addressOrStore,
        cvsBrand: shipping.mode === '711' ? '711' : null,
        cvsStoreId: shipping.mode === '711' ? draft.storeId : null,
        cvsStoreName: shipping.mode === '711' ? draft.addressOrStore : null,
        note,
        items: {
          create: draft.items.map((item) => {
            const tier = byVariant.get(item.variantId)!;
            return {
              variantKey: tier.id,
              productId: tier.productId,
              productName: titleWithVariant(tier.product.name, item.variantTitle),
              sku: tier.sku || tier.shopifySku || `SHOPIFY-${item.variantId}`,
              quantity: item.quantity,
              unitPrice: item.price,
              subtotal: item.price * item.quantity,
              weightGrams: tier.weightGrams,
              unit: tier.unit,
            };
          }),
        },
      },
    });
    await registerLineShopPayment(tx, order, lineUserId);
    return order;
  });
}

async function createAndReplyLineShopPayment(
  replyToken: string, lineUserId: string, draft: LineShopDraft, verified?: ActiveTiers,
) {
  const tiers = verified ?? await verifyCheckoutDraft(replyToken, lineUserId, draft);
  if (!tiers) return;
  try {
    const order = await createLineShopOrder(lineUserId, draft, tiers);
    draft.orderId = order.id;
    draft.orderNumber = order.orderNumber;
    await save(lineUserId, 'ASK_LAST5', draft);
    await replyLineShopPayment(replyToken, lineUserId, draft, order.externalOrderId !== draft.checkoutKey);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith('SHOP_VARIANT_NOT_LINKED:')) throw error;
    await replyUnavailableVariants(replyToken, message.slice('SHOP_VARIANT_NOT_LINKED:'.length));
  }
}

function readDestination(draft: LineShopDraft, text: string) {
  if (draft.shippingMode === 'home') {
    return text.length <= 160 && /[縣市].*(?:\d+|[一二三四五六七八九十]+)(?:之\d+)?\s*號/.test(text)
      ? { addressOrStore: text, storeId: undefined }
      : null;
  }
  const store = readCheckoutStore(text);
  return store ? { addressOrStore: store.name, storeId: store.id } : null;
}

function readCheckoutEdit(field: CheckoutField, draft: LineShopDraft, text: string) {
  if (field === 'destination') return readDestination(draft, text);
  if (field === 'phone') {
    const phone = readCheckoutPhone(text);
    return phone ? { phone } : null;
  }
  const recipientName = readCheckoutName(text);
  return recipientName ? { recipientName } : null;
}

async function returnToCart(replyToken: string, lineUserId: string, message?: string) {
  await pauseLineShopForNavigation(lineUserId);
  const cart = await getLineShopCartMessages(lineUserId);
  await replyLineMessage(replyToken, message ? [{ type: 'text', text: message }, ...cart] : cart);
}

async function cancelCheckout(replyToken: string, lineUserId: string) {
  const session = await getLineChatSession(lineUserId);
  if (session?.flow !== 'shop') {
    await replyLineText(replyToken, '目前沒有進行中的結帳。已成立的訂單不受影響。');
    return;
  }
  const step = resumableStep(session.step);
  const draft: LineShopDraft = parseLineShopDraft(session.payload);
  if (draft.orderId || step === 'ASK_LAST5') {
    return returnToCart(replyToken, lineUserId, '已離開付款步驟，不會取消已成立的訂單。如需取消訂單，請聯絡客服。');
  }
  if (!step || isShopCartExpired(session.updatedAt.getTime())) return returnToCart(replyToken, lineUserId);
  // Only discard the unsubmitted checkout. A concurrent submission or a newer cart wins.
  const cart = { items: draft.items, previousTransfer: draft.previousTransfer };
  const updated = await prisma.lineChatSession.updateMany({
    where: { lineUserId, flow: 'shop', step: session.step, payload: session.payload, updatedAt: session.updatedAt },
    data: { step: 'CART', payload: JSON.stringify(cart), updatedAt: session.updatedAt },
  });
  if (updated.count !== 1) {
    await replyLineText(replyToken, '結帳狀態已更新，請重新查看購物車。');
    return;
  }
  await replyLineMessage(replyToken, [
    { type: 'text', text: '已取消這次結帳，商品都留在購物車。' },
    ...buildLineShopCartMessages(cart),
  ]);
}

async function handleCheckoutMismatch(
  replyToken: string,
  lineUserId: string,
  step: CheckoutStep,
  draft: LineShopDraft,
  text: string,
) {
  if (draft.checkoutHintStep !== step && looksLikeCheckoutField(step, text)) {
    draft.checkoutHintStep = step;
    await save(lineUserId, step, draft);
    await promptCheckout(replyToken, lineUserId, step, draft);
    return;
  }
  await returnToCart(replyToken, lineUserId,
    '先把結帳停在這裡。你可以直接留言聊，有需要再點「繼續結帳」。');
}

export async function handleLineShopMessage(
  replyToken: string,
  lineUserId: string,
  rawText: string,
  acceptsCheckoutInput = true,
): Promise<boolean> {
  const text = normalizeCheckoutText(rawText);
  // Recover a specific prior transfer without replacing the current cart/checkout.
  const lookup = /^查看付款資訊\s+(LINE-\d+)$/i.exec(text);
  const report = /^(LINE-\d+)\s+末[五5]碼\s*(\d{5})$/i.exec(text);
  if (lookup || report) {
    const number = (lookup ?? report)![1].toUpperCase();
    const current = await currentShop(lineUserId, true);
    const draft: LineShopDraft | undefined = current?.draft;
    const ref = draft && [submittedRef(draft), draft.previousTransfer].find(entry => entry?.orderNumber === number);
    await replyLineMessage(replyToken, await shopPaymentMessages(lineUserId, number, {
      ref, resumed: true, digits: report?.[2], detached: true,
    }));
    return true;
  }
  const intent = checkoutConversationIntent(text);
  if (intent === 'cart' || intent === 'cancel') {
    if (intent === 'cancel') await cancelCheckout(replyToken, lineUserId);
    else await returnToCart(replyToken, lineUserId);
    return true;
  }
  if (intent === 'resume') {
    if (text === '查看付款資訊') {
      const current = await currentShop(lineUserId, true);
      const draft: LineShopDraft | undefined = current?.draft;
      const ref = draft?.previousTransfer;
      if (ref && !draft.orderId) {
        await replyLineMessage(replyToken, await shopPaymentMessages(lineUserId, ref.orderNumber, {
          ref, resumed: true, detached: true,
        }));
        return true;
      }
    }
    await startLineShopCheckout(replyToken, lineUserId);
    return true;
  }
  // An explicit bot command cannot consume checkout fields. Leave the cart intact.
  if (!acceptsCheckoutInput) return false;
  const current = await currentShop(lineUserId);
  if (!current) return false;
  const { draft, session } = current;
  if (session.step.startsWith('PAUSED_')) return true;
  if (!isCheckoutStep(session.step)) return false;
  const step = session.step;
  if (intent === 'pause' || intent === 'support') {
    await returnToCart(replyToken, lineUserId, intent === 'pause'
      ? '好，這次結帳先暫停。想接著買時，點「繼續結帳」。'
      : '已暫停自動結帳。你可以在這裡留言，讓客服看前面的對話協助你。');
    return true;
  }
  if (intent === 'delivery') {
    await replyCheckout(replyToken, '目前還沒確認到貨日，需依商品備貨與物流安排。若有指定的日期，可以請客服先確認。', [
      checkoutAction('繼續結帳'),
    ]);
    return true;
  }
  if (intent === 'ack') return true;
  if (intent === 'order_action' && step !== 'CONFIRM_ORDER' &&
      !(draft.editingCheckoutField && text === returnToConfirmation)) {
    if (text === '取消訂單') {
      await returnToCart(replyToken, lineUserId, '如需取消已成立的訂單，請聯絡客服。');
    } else {
      await promptCheckout(replyToken, lineUserId, step, draft);
    }
    return true;
  }
  if (draft.editingCheckoutField) {
    if (text !== returnToConfirmation) {
      const update = readCheckoutEdit(draft.editingCheckoutField, draft, text);
      if (!update) {
        await handleCheckoutMismatch(replyToken, lineUserId, step, draft, text);
        return true;
      }
      Object.assign(draft, update);
    }
    delete draft.editingCheckoutField;
    delete draft.checkoutHintStep;
    await showCheckoutConfirmation(replyToken, lineUserId, draft);
    return true;
  }
  if (draft.shippingMode === '711' && (step === 'ASK_NAME' || step === 'ASK_PHONE' || step === 'ASK_DESTINATION')) {
    const details = readCheckout711Details(text);
    if (details) {
      Object.assign(draft, details);
      delete draft.checkoutHintStep;
      await showCheckoutConfirmation(replyToken, lineUserId, draft);
      return true;
    }
  }
  if (step === 'ASK_NAME' || step === 'ASK_PHONE') {
    const contact = readCheckoutContact(text);
    const name = contact?.name ?? readCheckoutName(text);
    const phone = contact?.phone ?? readCheckoutPhone(text);
    const previousName = draft.recipientName;
    if (name && (step === 'ASK_NAME' || contact || !readCheckoutName(draft.recipientName ?? '') || /^(?:收件人(?:姓名)?|姓名|名字)[：: ]/.test(text))) {
      draft.recipientName = name;
    }
    if (phone) draft.phone = phone;
    const next = !readCheckoutName(draft.recipientName ?? '') ? 'ASK_NAME'
      : !draft.phone ? 'ASK_PHONE' : 'ASK_DESTINATION';
    if (!phone && previousName === draft.recipientName) {
      await handleCheckoutMismatch(replyToken, lineUserId, step, draft, text);
      return true;
    }
    await save(lineUserId, next, draft);
    await promptCheckout(replyToken, lineUserId, next, draft);
    return true;
  }
  if (step === 'ASK_DESTINATION') {
    if (!readCheckoutName(draft.recipientName ?? '') || !readCheckoutPhone(draft.phone ?? '')) {
      await save(lineUserId, 'ASK_NAME', draft);
      await promptCheckout(replyToken, lineUserId, 'ASK_NAME', draft);
      return true;
    }
    const destination = readDestination(draft, text);
    if (!destination) {
      await handleCheckoutMismatch(replyToken, lineUserId, step, draft, text);
      return true;
    }
    Object.assign(draft, destination);
    await showCheckoutConfirmation(replyToken, lineUserId, draft);
    return true;
  }
  if (step === 'CONFIRM_ORDER') {
    if (text === '修改收件資料') {
      await promptCheckout(replyToken, lineUserId, 'CONFIRM_ORDER', draft);
      return true;
    }
    const field = (Object.keys(checkoutFieldEdits) as CheckoutField[])
      .find((key) => checkoutFieldEdits[key].action === text);
    if (field) {
      draft.editingCheckoutField = field;
      delete draft.checkoutHintStep;
      const editStep = checkoutFieldEdits[field].step;
      await save(lineUserId, editStep, draft);
      await promptCheckout(replyToken, lineUserId, editStep, draft);
      return true;
    }
    if (text !== '確認下單') {
      await handleCheckoutMismatch(replyToken, lineUserId, step, draft, text);
      return true;
    }
    const transfer = requireLineShopTransferAccount();
    if (!transfer && !acceptsLineShopCardPayments()) {
      await replyCheckout(replyToken, '目前無法取得轉帳資料，這次尚未完成下單。取貨資料已暫存，可以稍後再試，或在這裡請客服協助。', [
        checkoutAction('確認下單'),
      ]);
      return true;
    }
    await createAndReplyLineShopPayment(replyToken, lineUserId, draft);
    return true;
  }
  if (step === 'ASK_LAST5') {
    const last5 = validLast5(text);
    if (!last5) {
      await handleCheckoutMismatch(replyToken, lineUserId, step, draft, text);
      return true;
    }
    await replyLineMessage(replyToken, await shopPaymentMessages(
      lineUserId, draft.orderNumber ?? '', { ref: submittedRef(draft), digits: last5 },
    ));
    return true;
  }
  return false;
}
