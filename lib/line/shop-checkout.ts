import { FLOW_STATE } from '@/lib/campaigns/jiba-two-piece/constants';
import { buildLineShopCardPaymentMessage } from '@/lib/line/shop-card-payment';
import { acceptsLineShopCardPayments, lineShopPaymentUrl, registerLineShopPayment } from '@/lib/line/shop-card-payment-service';
import { buildShopFallbackMessages, buildShopHomeMessages, buildShopProductMessages, shopCategoryQuickReplies, shoppingNavigationRows } from '@/lib/line/shop-flex';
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
  isLineSessionRecent,
  isRegisterSessionExpired,
  parseLineShopDraft,
  type LineShopCartItem,
  type LineShopDraft,
  upsertLineChatSession,
} from '@/lib/line/chat-session';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import {
  findLineShopProduct,
  isLambwolfPreorderProduct,
  listLineShopListing,
  listLineShopProducts,
  withLinePimSummaries,
  selectLineShopVariant,
  type LineShopListing,
  type LineShopProduct,
} from '@/lib/line/shop-catalog';
import { isVendorDirectProduct, isVendorDirectVariantId, vendorDirectWebsiteProducts } from '@/lib/line/vendor-direct';
import type { LineReplyMessage } from '@/lib/line/reply';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { nextSourceOrderNumber, SOURCE_ORDER_PREFIX } from '@/lib/orders/source-order-number';
import { isLambwolfPreorderSku } from '@/lib/orders/line-shop-handoff';
import { prisma } from '@/lib/prisma';
import { SHIPPING_FEE_HOME_BLACK_CAT } from '@/lib/shipping-policy';

export const LINE_SHOP_FREE_SHIPPING_THRESHOLD = 1199;
export const LINE_SHOP_711_FEE = 60;
export const LINE_SHOP_FIVE_PACK_MIN_QUANTITY = 5;
export const LINE_SHOP_FIVE_PACK_DISCOUNT_RATE = 10;

type CheckoutStep = 'ASK_NAME' | 'ASK_PHONE' | 'ASK_DESTINATION' | 'CONFIRM_ORDER' | 'ASK_LAST5';
type ShopStep = 'CART' | CheckoutStep | `PAUSED_${CheckoutStep}`;
const EXPLICIT_CART_RECOVERY_MS = 24 * 60 * 60 * 1000;
const LINE_CART_CAS_MAX_ATTEMPTS = 3;

export type LineCartCasResult<R> =
  | { status: 'committed'; payload: LineShopDraft; attempts: number }
  | { status: 'rejected'; result: R; attempts: number }
  | { status: 'conflict_exhausted'; attempts: number };

type LineCartCasMutation<R> =
  | { status: 'write'; payload: LineShopDraft }
  | { status: 'rejected'; result: R };

/** Internal LINE cart CAS core; exported only for deterministic node:test coverage. */
export async function runLineCartCas<TSnapshot, R>(options: {
  load: () => Promise<{ snapshot: TSnapshot; payload: LineShopDraft }>;
  mutate: (payload: LineShopDraft, snapshot: TSnapshot) => Promise<LineCartCasMutation<R>> | LineCartCasMutation<R>;
  commit: (snapshot: TSnapshot, payload: LineShopDraft) => Promise<'ok' | 'conflict'>;
  maxAttempts?: number;
  sleep?: (attempt: number) => Promise<void>;
}): Promise<LineCartCasResult<R>> {
  const maxAttempts = options.maxAttempts ?? LINE_CART_CAS_MAX_ATTEMPTS;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError('LINE_CART_CAS_MAX_ATTEMPTS_INVALID');
  }
  const sleep = options.sleep ?? (async () => {
    await new Promise(resolve => setTimeout(resolve, 10 + Math.floor(Math.random() * 31)));
  });

  for (let attempts = 1; attempts <= maxAttempts; attempts += 1) {
    const loaded = await options.load();
    const payload = parseLineShopDraft(JSON.stringify(loaded.payload));
    const mutation = await options.mutate(payload, loaded.snapshot);
    if (mutation.status === 'rejected') {
      return { status: 'rejected', result: mutation.result, attempts };
    }
    if (await options.commit(loaded.snapshot, mutation.payload) === 'ok') {
      return { status: 'committed', payload: mutation.payload, attempts };
    }
    if (attempts < maxAttempts) await sleep(attempts);
  }
  return { status: 'conflict_exhausted', attempts: maxAttempts };
}

/** Internal Prisma error classifier; exported only for deterministic node:test coverage. */
export function isLineSessionUniqueConflict(error: unknown) {
  return typeof error === 'object' && error !== null &&
    'code' in error && (error as { code?: unknown }).code === 'P2002';
}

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

async function replyCheckout(replyToken: string, text: string, items = [
  checkoutAction('暫停結帳'),
  checkoutAction('人工客服'),
] as NonNullable<LineReplyMessage['quickReply']>['items'], showNavigation = false) {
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

function isFivePackItem(item: Pick<LineShopCartItem, 'category' | 'fixedWeekly' | 'preorder'>) {
  return !item.preorder && !item.fixedWeekly && (item.category === 'weekly' || item.category === 'five_pack');
}

function fivePackUnitPrice(price: number) {
  return Math.round(price * (100 - LINE_SHOP_FIVE_PACK_DISCOUNT_RATE) / 100);
}

export function mergedCartCategory(previous: LineShopListing | undefined, incoming: LineShopListing) {
  if (previous === 'weekly' || incoming === 'weekly') return 'weekly';
  if (previous === 'five_pack' || incoming === 'five_pack') return 'five_pack';
  return incoming;
}

export function resolveLineShopShipping(subtotal: number) {
  return subtotal >= LINE_SHOP_FREE_SHIPPING_THRESHOLD
    ? { mode: 'home' as const, fee: 0, label: '宅配免運' }
    : { mode: '711' as const, fee: LINE_SHOP_711_FEE, label: '7-ELEVEN 取貨' };
}

export function computeLineShopCartSummary(items: LineShopCartItem[]) {
  const regularSubtotal = shopCartSubtotal(items);
  const eligibleQuantity = items.reduce((sum, item) => sum + (isFivePackItem(item) ? item.quantity : 0), 0);
  const discount = eligibleQuantity >= LINE_SHOP_FIVE_PACK_MIN_QUANTITY
    ? items.reduce((sum, item) => sum + (isFivePackItem(item)
      ? (item.price - fivePackUnitPrice(item.price)) * item.quantity : 0), 0)
    : 0;
  const subtotal = regularSubtotal - discount;
  const shipping = resolveLineShopShipping(subtotal);
  return {
    regularSubtotal,
    eligibleQuantity,
    discount,
    subtotal,
    shippingMode: shipping.mode,
    shippingFee: shipping.fee,
    shippingLabel: shipping.label,
    freeShippingGap: Math.max(0, LINE_SHOP_FREE_SHIPPING_THRESHOLD - subtotal),
    total: subtotal + shipping.fee,
  };
}

export function priceLineShopOrderItems(items: LineShopCartItem[]) {
  const summary = computeLineShopCartSummary(items);
  return items.map((item) => {
    const unitPrice = summary.discount && isFivePackItem(item)
      ? fivePackUnitPrice(item.price) : item.price;
    return { item, unitPrice, subtotal: unitPrice * item.quantity };
  });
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

async function checkoutCatalog(draft: LineShopDraft) {
  const [products, offers] = await Promise.all([
    listLineShopProducts('all', { limit: Infinity, forceRefresh: true }),
    draft.items.some(item => item.fixedWeekly)
      ? listLineShopListing('weekly', { forceRefresh: true }) : Promise.resolve([]),
  ]);
  return { products, offers };
}

export function revalidateLineShopDraft(
  draft: LineShopDraft, products: LineShopProduct[], offers: LineShopProduct[] = [],
) {
  const unavailableTitles: string[] = [];
  let changed = false;
  const items = draft.items.map((item) => {
    const product = products.find((entry) =>
      entry.variantId === item.variantId || entry.variants?.some((variant) => variant.id === item.variantId));
    let selected = product && !isVendorDirectVariantId(item.variantId) ? selectLineShopVariant(product, item.variantId) : null;
    // The catalog already checks the exact active preorder offer, and fails closed if
    // the promotion feed is unavailable. Revalidate both promo entry points and ordinary
    // price restoration, so expiry triggers review instead of blocking the rolling preorder.
    if (product && selected?.available && isLambwolfPreorderProduct(product)) {
      if (product.id !== item.productId) {
        unavailableTitles.push(item.title);
        return item;
      }
      const currentFixed = selected.fixedWeekly === true && selected.preorderWeekly === true &&
        product.variantId === item.variantId;
      if (selected.price === item.price && selected.variantTitle === item.variantTitle &&
          item.preorder === true && !!item.fixedWeekly === currentFixed) return item;
      changed = true;
      return { ...item, price: selected.price, variantTitle: selected.variantTitle,
        preorder: true, fixedWeekly: currentFixed };
    }
    if (item.fixedWeekly) {
      // Only a current promotion for the exact in-stock SKU may keep its fixed price.
      const offer = offers.find(p => p.fixedWeekly && p.available && p.id === item.productId &&
        p.variantId === item.variantId && p.price > 0);
      selected = selected?.available && offer && offer.id === selected.id && offer.price <= selected.price
        ? offer : null;
    }
    if (!selected?.available) {
      unavailableTitles.push(`${item.title}${item.variantTitle && item.variantTitle !== '單一規格' ? `｜${item.variantTitle}` : ''}`);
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
const CART_PAGE_SIZE = 5;

function cartPostback(label: string, data: string, displayText = label) {
  return { type: 'postback' as const, label, data, displayText };
}

function cartAmount(label: string, amount: number, total = false, deduction = false) {
  return { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
    { type: 'text', text: label, color: CART_INK, size: total ? 'md' : 'sm', wrap: true, weight: total ? 'bold' : 'regular' },
    { type: 'text', text: deduction ? `−${money(amount)}` : money(amount), color: CART_INK, size: total ? 'xl' : 'sm', align: 'end', flex: 0, weight: 'bold' },
  ] };
}

function cartItemRow(item: LineShopCartItem, page: number, editable: boolean) {
  const variant = item.variantTitle?.trim();
  const title = variant && variant !== '單一規格' && !item.title.normalize('NFKC').includes(variant.normalize('NFKC'))
    ? `${item.title}｜${variant}` : item.title;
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
  const fivePackLabel = draft.items.some(item => item.fixedWeekly || item.category === 'five_pack')
    ? '九折專區商品' : '本週優惠商品';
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
      }] },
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
    ? `訂單 ${draft.orderNumber ?? ''} 已建立｜待付款`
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
        ...visibleItems.map(item => cartItemRow(item, page, !draft.orderId && checkoutStep !== 'ASK_LAST5')),
        ...(draft.items.some(item => item.preorder) ? [{ type: 'text', text: '含 Lambwolf 預購商品：不設截單日，累積採購、到貨後整筆訂單一起出貨。', size: 'sm', color: CART_INK, wrap: true }] : []),
        ...(pageCount > 1 ? [{ type: 'box', layout: 'horizontal', alignItems: 'center', contents: [
          ...(page > 1 ? [{ type: 'button', height: 'sm', action: cartPostback('上一頁', `jd=shop_cart&page=${page - 1}`) }] : []),
          { type: 'text', text: `${page} / ${pageCount}`, color: CART_INK, size: 'sm', align: 'center' },
          ...(page < pageCount ? [{ type: 'button', height: 'sm', action: cartPostback('下一頁', `jd=shop_cart&page=${page + 1}`) }] : []),
        ] }] : []),
        ...(summary.eligibleQuantity > 0 && summary.eligibleQuantity < LINE_SHOP_FIVE_PACK_MIN_QUANTITY ? [{
          type: 'text', text: `再選 ${LINE_SHOP_FIVE_PACK_MIN_QUANTITY - summary.eligibleQuantity} 包${fivePackLabel}，即享任選 5 包 9 折`,
          size: 'sm', color: CART_INK, wrap: true,
        }] : []),
        { type: 'text', text: summary.freeShippingGap ? `再買 ${money(summary.freeShippingGap)} 即享宅配免運` : '已享宅配免運',
          size: 'sm', color: CART_INK, wrap: true },
        ...(summary.discount ? [
          cartAmount('商品原價', summary.regularSubtotal),
          cartAmount('任選 5 包 9 折', summary.discount, false, true),
        ] : []),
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
  const session = await getLineChatSession(lineUserId);
  if (!session || session.flow !== 'shop') return null;
  if (!isLineSessionRecent(session)) {
    const age = Date.now() - session.updatedAt.getTime();
    if (!explicitRecovery || age < 0 || age > EXPLICIT_CART_RECOVERY_MS) return null;
  }
  return { session, draft: parseLineShopDraft(session.payload) };
}

export async function pauseLineShopForNavigation(lineUserId: string) {
  const current = await currentShop(lineUserId);
  if (current && isCheckoutStep(current.session.step)) {
    await save(lineUserId, `PAUSED_${current.session.step}`, current.draft);
  }
}

export async function getLineShopCartMessages(lineUserId: string, onlyResumable = false, page = 1) {
  const pending = await findPendingLineShopCardPayment(lineUserId);
  if (pending) {
    const card = savedLineShopPaymentCard(pending, true);
    if (card) return [card];
  }
  const current = await currentShop(lineUserId, true);
  const step = current ? resumableStep(current.session.step) : undefined;
  if (onlyResumable && (!step || !current?.draft.items.length)) return [];
  return buildLineShopCartMessages(current?.draft ?? { items: [] }, step, page);
}

async function checkoutReadyVariantIds(variantIds: string[]) {
  variantIds = variantIds.filter(id => !isVendorDirectVariantId(id));
  if (!variantIds.length) return new Set<string>();
  const tiers = await prisma.productPriceTier.findMany({
    where: { shopifyVariantId: { in: variantIds }, status: 'active' },
    select: { shopifyVariantId: true },
  });
  const counts = new Map<string, number>();
  for (const { shopifyVariantId } of tiers) {
    if (shopifyVariantId) counts.set(shopifyVariantId, (counts.get(shopifyVariantId) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count === 1).map(([id]) => id));
}

export async function listCheckoutReadyLineShopProducts(category: LineShopListing) {
  const listed = await listLineShopListing(category);
  const directProducts = ['all', 'lifestyle', 'care'].includes(category)
    ? listed.filter(isVendorDirectProduct).flatMap(vendorDirectWebsiteProducts) : [];
  const products = listed.filter(product => !isVendorDirectProduct(product));
  if (!products.length) return directProducts;
  const ready = await checkoutReadyVariantIds(products.map(product => product.variantId));
  if (category === 'weekly' || category === 'budget') return products.map(product => ({
    ...product, websiteOnly: !product.available || !ready.has(product.variantId),
  }));
  const readyProducts = products.filter(product => ready.has(product.variantId));
  const enriched = ['all','treats','toys','gifts','lifestyle'].includes(category)
    ? await withLinePimSummaries(readyProducts) : readyProducts;
  return [...directProducts, ...enriched];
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

export async function isLineShopVariantCheckoutReady(variantId: string) {
  return (await checkoutReadyVariantIds([variantId])).has(variantId);
}

const registerCartSteps = new Set(['name', 'phone', 'store', 'pet_name', 'species', 'pet_other', 'confirm', 'breed', 'birthday']);
const jibaCartSteps = new Set<string>(Object.values(FLOW_STATE));

type CartAddSession = Pick<NonNullable<Awaited<ReturnType<typeof getLineChatSession>>>, 'flow' | 'step' | 'updatedAt'>;

/** Re-evaluated for the snapshot used by each add-to-cart compare-and-swap attempt. */
export function lineCartAddSessionDecision(session: CartAddSession | null, now: Date) {
  if (!session) return 'fresh';
  const elapsed = now.getTime() - session.updatedAt.getTime();
  if (!Number.isFinite(elapsed)) return 'unknown';
  // A concurrent DB write can have a timestamp slightly ahead of the worker clock.
  const effectiveNow = elapsed < 0 ? session.updatedAt : now;
  const recent = isLineSessionRecent(session, effectiveNow);
  switch (session.flow) {
    case 'register':
      if (!registerCartSteps.has(session.step)) return 'unknown';
      return isRegisterSessionExpired(session, effectiveNow) ? 'fresh' : 'active';
    case 'jiba_unbox':
      if (!jibaCartSteps.has(session.step)) return 'unknown';
      return recent && session.step !== FLOW_STATE.CANCELLED ? 'active' : 'fresh';
    case 'shop': {
      if (session.step === 'CART') return recent ? 'keep_cart' : 'fresh';
      const step = resumableStep(session.step);
      if (!step) return 'unknown';
      if (elapsed > EXPLICIT_CART_RECOVERY_MS) return 'fresh';
      return step === 'ASK_LAST5' ? 'verify_order' : 'active';
    }
    default:
      return 'unknown';
  }
}

async function lineCartCanRestartAfterPayment(draft: LineShopDraft) {
  if (!draft.orderId || !draft.checkoutKey) return false;
  const paid = await prisma.order.findFirst({
    where: {
      id: draft.orderId,
      source: 'line',
      externalStore: 'line-chat',
      externalOrderId: draft.checkoutKey,
      paymentStatus: 'paid',
    },
    select: { id: true },
  });
  return paid !== null;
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
  if (!product) return { ok: false as const, refresh: true as const, error: '這張商品卡已更新，目前無法加入購物車。' };
  if (!await isLineShopVariantCheckoutReady(variantId)) {
    return { ok: false as const, refresh: true as const, error: '這張商品卡已更新，目前無法加入購物車。' };
  }
  const outcome = await runLineCartCas<
    { session: Awaited<ReturnType<typeof getLineChatSession>>; now: Date },
    { ok: false; error: string }
  >({
    load: async () => {
      const session = await getLineChatSession(lineUserId);
      const now = new Date();
      return {
        snapshot: { session, now },
        payload: session ? parseLineShopDraft(session.payload) : { items: [] },
      };
    },
    mutate: async (previousDraft, { session, now }) => {
      const decision = lineCartAddSessionDecision(session, now);
      const reject = (error: string) => ({ status: 'rejected' as const, result: { ok: false as const, error } });
      if (decision === 'unknown') return reject('目前無法確認你正在使用的流程，商品尚未加入。請聯繫客服。');
      if (decision === 'active') return reject(session?.flow === 'shop'
        ? '商品尚未加入。請先按「繼續結帳」，或聯繫客服。'
        : '商品尚未加入。請先完成目前的步驟，再回來選購。');
      if (decision === 'verify_order') {
        try {
          if (!await lineCartCanRestartAfterPayment(previousDraft)) {
            return reject('前一筆訂單尚無法確認已結束，商品尚未加入。可按「繼續結帳」查看，若訂單已取消請聯繫客服。');
          }
        } catch {
          return reject('暫時無法確認原訂單，商品尚未加入。請稍後再試。');
        }
      }
      const draft: LineShopDraft = decision === 'keep_cart' ? previousDraft : { items: [] };
      const existing = draft.items.find((item) => item.variantId === variantId);
      if (existing) {
        existing.quantity += 1;
        if (product.fixedWeekly || !existing.fixedWeekly) existing.price = product.price;
        if (product.fixedWeekly) existing.fixedWeekly = true;
        if (isLambwolfPreorderProduct(product)) existing.preorder = true;
        existing.category = mergedCartCategory(existing.category, category);
      }
      else draft.items.push({
        productId: product.id,
        title: product.title,
        variantId: product.variantId,
        variantTitle: product.variantTitle,
        price: product.price,
        ...(product.fixedWeekly ? { fixedWeekly: true } : {}),
        ...(isLambwolfPreorderProduct(product) ? { preorder: true } : {}),
        quantity: 1,
        imageUrl: product.imageUrl,
        category,
      });
      delete draft.checkoutHintStep;
      delete draft.editingCheckoutField;
      delete draft.shippingMode;
      delete draft.recipientName;
      delete draft.phone;
      delete draft.addressOrStore;
      delete draft.storeId;
      delete draft.orderId;
      delete draft.orderNumber;
      delete draft.checkoutKey;
      return { status: 'write', payload: draft };
    },
    commit: async ({ session }, draft) => {
      if (!session) {
        try {
          await prisma.lineChatSession.create({
            data: { lineUserId, flow: 'shop', step: 'CART', payload: JSON.stringify(draft) },
          });
          return 'ok';
        } catch (error) {
          if (isLineSessionUniqueConflict(error)) return 'conflict';
          throw error;
        }
      }
      const updated = await prisma.lineChatSession.updateMany({
        where: {
          lineUserId,
          flow: session.flow,
          step: session.step,
          payload: session.payload,
          updatedAt: session.updatedAt,
        },
        data: { flow: 'shop', step: 'CART', payload: JSON.stringify(draft) },
      });
      return updated.count === 1 ? 'ok' : 'conflict';
    },
  });
  if (outcome.status === 'conflict_exhausted') {
    console.warn('[line/shop] line_cart_cas_exhausted', { attempts: outcome.attempts });
    return {
      ok: false as const,
      error: '購物車剛好同時有更新，這次沒有加入，請再點一次商品的「加入」。',
    };
  }
  if (outcome.status === 'rejected') return outcome.result;
  return { ok: true as const, draft: outcome.payload };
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
  const { session, draft } = current;
  if (draft.orderId || resumableStep(session.step) === 'ASK_LAST5') return '訂單已送出，需要修改請聯繫客服。';
  const item = draft.items.find(entry => entry.variantId === variantId);
  if (!item || item.quantity !== from) return '購物車已更新，請使用最新的購物車。';

  if (to > from) {
    const product = await findLineShopProduct(variantId, item.category ?? 'all', true);
    if (!product) return '這項商品目前無法再增加，請重新開啟商品列表。';
    if (!await isLineShopVariantCheckoutReady(variantId)) return '這項商品目前無法再增加，需要協助可以聯繫客服。';
    if (item.fixedWeekly && !product.fixedWeekly) return '本週優惠已更新，請重新選購。';
    if (product.fixedWeekly) item.fixedWeekly = true;
    item.price = product.price;
  }
  item.quantity = to;
  if (to === 0) draft.items = draft.items.filter(entry => entry.variantId !== variantId);

  const previous = resumableStep(session.step);
  let step = previous ? `PAUSED_${previous}` : session.step;
  if (draft.shippingMode) {
    const { shippingMode } = computeLineShopCartSummary(draft.items);
    if (shippingMode !== draft.shippingMode) {
      draft.shippingMode = shippingMode;
      delete draft.addressOrStore;
      delete draft.storeId;
      delete draft.editingCheckoutField;
      if (previous === 'CONFIRM_ORDER' || previous === 'ASK_DESTINATION') step = 'PAUSED_ASK_DESTINATION';
    }
  }

  const updated = await prisma.lineChatSession.updateMany({
    where: { lineUserId, flow: 'shop', step: session.step, payload: session.payload, updatedAt: session.updatedAt },
    data: draft.items.length
      ? { step, payload: JSON.stringify(draft) }
      : { step: 'CART', payload: JSON.stringify({ items: [] }) },
  });
  if (updated.count !== 1) return '購物車已更新，請使用最新的購物車。';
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
  if (current?.draft.orderId && resumableStep(current.session.step) === 'ASK_LAST5') {
    await replyLineShopPayment(replyToken, current.draft, true);
    return;
  }
  if (!current || current.draft.items.length === 0) {
    await replyLineMessage(replyToken, buildLineShopCartMessages({ items: [] }), { lineUserId });
    return;
  }
  let catalog: Awaited<ReturnType<typeof checkoutCatalog>>;
  try {
    catalog = await checkoutCatalog(current.draft);
  } catch (error) {
    console.error('[line/shop] checkout catalog refresh failed', error);
    await replyLineText(replyToken, '目前無法確認最新商品資料，訂單尚未建立。請稍後再試。');
    return;
  }
  const validation = revalidateLineShopDraft(current.draft, catalog.products, catalog.offers);
  if (validation.status === 'unavailable') {
    await replyLineText(replyToken, `以下商品目前無法購買：${validation.unavailableTitles.join('、')}。請回購物車移除或改選其他規格。`);
    return;
  }
  if (validation.status === 'changed') {
    await save(lineUserId, 'CART', validation.draft);
    await replyLineMessage(replyToken, buildLineShopCartMessages(validation.draft), { lineUserId });
    return;
  }
  const summary = computeLineShopCartSummary(validation.draft.items);
  const draft: LineShopDraft = {
    ...validation.draft,
    shippingMode: summary.shippingMode,
    checkoutKey: validation.draft.checkoutKey ?? randomUUID(),
  };
  const step = resumableStep(current.session.step) ?? 'ASK_NAME';
  delete draft.checkoutHintStep;
  if (step === 'CONFIRM_ORDER' && !draft.editingCheckoutField && acceptsLineShopCardPayments()) {
    await save(lineUserId, step, draft);
    await createAndReplyLineShopPayment(replyToken, lineUserId, draft);
    return;
  }
  await save(lineUserId, step, draft);
  const intro = step === 'ASK_NAME'
    ? `商品小計 ${money(summary.subtotal)}，${summary.shippingLabel}，運費 ${money(summary.shippingFee)}，合計 ${money(summary.total)}。\n\n`
    : '';
  await promptCheckout(replyToken, step, draft, intro);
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

export function lineShopPaymentText(orderNumber: string, total: number, transfer: JibaTransferAccount) {
  return `訂單 ${orderNumber}｜應付 ${money(total)}\n\n匯款資訊\n銀行：${transfer.bankName}（${transfer.bankCode}）\n帳號：${transfer.account}\n\n匯款後請回覆轉出帳號末 5 碼。我們確認入帳後會安排出貨。`;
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
    items: order.items.map((item) => `${isLambwolfPreorderSku(item.sku) ? '【預購】' : ''}${item.productName} ×${item.quantity}`),
    delivery: order.items.some(item => isLambwolfPreorderSku(item.sku)) ? `${delivery}｜到貨後整單出貨` : delivery,
    paymentUrl,
    resumed,
  });
}

async function replyLineShopPayment(replyToken: string, draft: LineShopDraft, resumed = false) {
  const payment = draft.orderId ? await prisma.lineShopPayment.findUnique({
    where: { orderId: draft.orderId }, include: { order: { include: { items: true } } },
  }) : null;
  if (payment?.order.paymentStatus === 'paid') {
    return replyLineText(replyToken, `訂單 ${payment.order.orderNumber} 已付款，我們會接續處理。`);
  }
  if (payment && (payment.order.deletedAt || payment.order.archivedAt || payment.order.status === 'cancelled' ||
      payment.order.paymentStatus !== 'unpaid' || payment.order.total !== payment.amount)) {
    return replyCheckout(replyToken, '目前無法開啟這筆訂單的付款。請聯繫客服查詢。', [checkoutAction('人工客服')]);
  }
  if (payment && payment.status !== 'transfer') {
    if (!acceptsLineShopCardPayments() || payment.expiresAt <= new Date()) {
      return replyCheckout(replyToken, '目前無法開啟這筆訂單的付款。請聯繫客服查詢。', [checkoutAction('人工客服')]);
    }
    const card = savedLineShopPaymentCard(payment, resumed);
    if (card) return replyLineMessage(replyToken, [card]);
  }
  const transfer = requireLineShopTransferAccount();
  const total = payment?.amount ?? computeLineShopCartSummary(draft.items).total;
  return replyCheckout(replyToken, transfer
    ? (draft.items.some(item => item.preorder) || payment?.order.items.some(item => isLambwolfPreorderSku(item.sku))
      ? `${lineShopPaymentText(draft.orderNumber ?? '', total, transfer).replace('我們確認入帳後會安排出貨。', '確認入帳後保留預購，累積採購、到貨後整筆訂單一起出貨。')}`
      : lineShopPaymentText(draft.orderNumber ?? '', total, transfer))
    : '目前無法讀取轉帳資料，請在這裡聯繫客服。', [checkoutAction('人工客服')]);
}

export async function selectLineShopBankTransfer(replyToken: string, lineUserId: string, paymentId: string) {
  const current = await currentShop(lineUserId, true);
  if (!current?.draft.orderId || !paymentId) {
    await replyLineText(replyToken, '請從目前的訂單重新開啟付款方式。');
    return;
  }
  if (!requireLineShopTransferAccount()) {
    await replyLineText(replyToken, '目前無法讀取轉帳資料，請在這裡聯繫客服。');
    return;
  }
  await prisma.lineShopPayment.updateMany({
    where: { id: paymentId, lineUserId, orderId: current.draft.orderId, status: 'ready',
      order: { paymentStatus: 'unpaid', status: { not: 'cancelled' }, deletedAt: null, archivedAt: null },
    },
    data: { status: 'transfer' },
  });
  await replyLineShopPayment(replyToken, current.draft);
}

async function promptCheckout(replyToken: string, step: CheckoutStep, draft: LineShopDraft, intro = '') {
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
      checkoutAction('人工客服'),
    ], true);
  }
  switch (step) {
    case 'ASK_NAME':
      if (draft.shippingMode === '711') {
        return replyCheckout(replyToken,
          `${intro}請一次填好取貨資料。\n\n收件人：\n手機：\n7-ELEVEN 門市名稱：\n7-ELEVEN 門市店號：`, [
            { type: 'action', action: { type: 'uri', label: '查詢 7-ELEVEN 門市', uri: SEVEN_ELEVEN_STORE_FINDER_URL } },
            checkoutAction('暫停結帳'),
            checkoutAction('人工客服'),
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
        checkoutAction('暫停結帳'),
        checkoutAction('人工客服'),
      ]);
    case 'CONFIRM_ORDER': {
      const summary = computeLineShopCartSummary(draft.items);
      return replyCheckout(replyToken,
        `${intro}請確認取貨資料\n${draft.recipientName}｜手機末 3 碼 ${draft.phone?.slice(-3)}\n${draft.addressOrStore}${draft.storeId ? `（${draft.storeId}）` : ''}\n商品 ${money(summary.subtotal)} ＋ 運費 ${money(summary.shippingFee)} ＝ ${money(summary.total)}\n${draft.items.some(item => item.preorder) ? '含預購商品：累積採購，整筆訂單到貨後一起出貨。\n' : ''}確認下單後會顯示匯款帳號。`,
        [
          checkoutAction('確認下單'),
          ...Object.values(checkoutFieldEdits).map(({ action }) => checkoutAction(action)),
          checkoutAction('人工客服'),
        ], true,
      );
    }
    case 'ASK_LAST5':
      return replyLineShopPayment(replyToken, draft);
  }
}

async function showCheckoutConfirmation(replyToken: string, lineUserId: string, draft: LineShopDraft) {
  if (!acceptsLineShopCardPayments()) {
    await save(lineUserId, 'CONFIRM_ORDER', draft);
    await promptCheckout(replyToken, 'CONFIRM_ORDER', draft);
    return;
  }
  // Persist the checkout key before making the unpaid order so a retry uses the same order.
  draft.checkoutKey ??= randomUUID();
  await save(lineUserId, 'CONFIRM_ORDER', draft);
  let catalog: Awaited<ReturnType<typeof checkoutCatalog>>;
  try {
    catalog = await checkoutCatalog(draft);
  } catch {
    await replyLineText(replyToken, '目前無法核對最新商品價格，請輸入「繼續結帳」再試。');
    return;
  }
  const checked = revalidateLineShopDraft(draft, catalog.products, catalog.offers);
  if (checked.status === 'unavailable') {
    await replyLineText(replyToken, `以下商品目前無法購買：${checked.unavailableTitles.join('、')}。請回購物車調整。`);
    return;
  }
  if (checked.status === 'changed') {
    await save(lineUserId, 'CART', checked.draft);
    await replyLineMessage(replyToken, buildLineShopCartMessages(checked.draft), { lineUserId });
    return;
  }
  await createAndReplyLineShopPayment(replyToken, lineUserId, checked.draft);
}

function validLast5(text: string) {
  const match = /^(?:(?:帳號)?末\s*[5五]\s*碼[:： ]*)?(\d{5})$/.exec(text);
  return match?.[1] ?? null;
}

export function lineShopOrderCreationErrorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message === 'SHOP_VENDOR_DIRECT_WEBSITE_ONLY') return '貓的娘家貓砂請至匠寵官網結帳（本島宅配免運），LINE 訂單未建立。https://furmosa.com/products/catshome-natural-tofu-litter';
  if (!message.startsWith('SHOP_VARIANT_NOT_LINKED:')) return null;
  const titles = message.split(':').slice(1).join(':').trim();
  return `以下商品尚未完成 HQ 規格對應，訂單沒有建立：${titles || '未知商品'}。請聯絡客服協助。`;
}

async function createLineShopOrder(lineUserId: string, draft: LineShopDraft) {
  if (draft.items.some(item => isVendorDirectVariantId(item.variantId))) throw new Error('SHOP_VENDOR_DIRECT_WEBSITE_ONLY');
  if (!draft.checkoutKey) throw new Error('SHOP_CHECKOUT_KEY_MISSING');
  const summary = computeLineShopCartSummary(draft.items);
  const shipping = resolveLineShopShipping(summary.subtotal);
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
    const tiers = await tx.productPriceTier.findMany({
      where: { shopifyVariantId: { in: draft.items.map((item) => item.variantId) }, status: 'active' },
      include: { product: true },
    });
    const byVariant = new Map(tiers.map((tier) => [tier.shopifyVariantId, tier]));
    const missing = draft.items.filter((item) => !byVariant.has(item.variantId));
    if (missing.length > 0) throw new Error(`SHOP_VARIANT_NOT_LINKED:${missing.map((item) => item.title).join('、')}`);
    // Compare the fresh HQ SKU rather than trusting a cart flag to authorize a preorder.
    const hasPreorder = draft.items.some(item => {
      const tier = byVariant.get(item.variantId)!;
      return isLambwolfPreorderSku(tier.sku || tier.shopifySku);
    });
    if (draft.items.some(item => {
      const tier = byVariant.get(item.variantId)!;
      return !!item.preorder !== isLambwolfPreorderSku(tier.sku || tier.shopifySku);
    })) throw new Error('SHOP_VARIANT_NOT_LINKED:預購規格需重新核對');
    const subtotal = summary.subtotal;
    const note = [
      acceptsLineShopCardPayments() ? '[LINE 對話購物｜待付款]' : '[LINE 對話購物｜人工轉帳待核帳]',
      ...(hasPreorder ? ['[Lambwolf 預購｜已收單待採購／到貨前勿出貨]'] : []),
      ...(summary.discount ? [`任選 5 包 9 折：折抵 ${money(summary.discount)}`] : []),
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
          create: priceLineShopOrderItems(draft.items).map(({ item, unitPrice, subtotal: itemSubtotal }) => {
            const tier = byVariant.get(item.variantId)!;
            return {
              variantKey: tier.variantKey || tier.sku || null,
              productId: tier.productId,
              productName: tier.product.name,
              sku: tier.sku || tier.shopifySku || `SHOPIFY-${item.variantId}`,
              quantity: item.quantity,
              unitPrice,
              subtotal: itemSubtotal,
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

async function createAndReplyLineShopPayment(replyToken: string, lineUserId: string, draft: LineShopDraft) {
  try {
    const order = await createLineShopOrder(lineUserId, draft);
    draft.orderId = order.id;
    draft.orderNumber = order.orderNumber;
    await save(lineUserId, 'ASK_LAST5', draft);
    await replyLineShopPayment(replyToken, draft, order.externalOrderId !== draft.checkoutKey);
  } catch (error) {
    const customerMessage = lineShopOrderCreationErrorText(error);
    if (!customerMessage) throw error;
    await replyLineText(replyToken, customerMessage);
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

async function pauseCheckout(
  replyToken: string,
  lineUserId: string,
  step: CheckoutStep,
  draft: LineShopDraft,
  message: string,
) {
  await save(lineUserId, `PAUSED_${step}`, draft);
  const [cart] = buildLineShopCartMessages(draft, step);
  // Keep the button in the chat history after the quick-reply row is dismissed.
  const text = `${message} 之後可從 LINE 選單點「線上購物」，或直接輸入「結帳」。`;
  if (!cart) {
    await replyLineText(replyToken, text);
    return;
  }
  await replyLineMessage(replyToken, [{ type: 'text', text }, cart]);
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
    await promptCheckout(replyToken, step, draft);
    return;
  }
  await pauseCheckout(replyToken, lineUserId, step, draft,
    '先把結帳停在這裡。你可以直接留言聊，有需要再點「繼續結帳」。');
}

export async function handleLineShopMessage(
  replyToken: string,
  lineUserId: string,
  rawText: string,
  acceptsCheckoutInput = true,
): Promise<boolean> {
  const text = normalizeCheckoutText(rawText);
  const intent = checkoutConversationIntent(text);
  if (intent === 'resume') {
    await startLineShopCheckout(replyToken, lineUserId);
    return true;
  }
  const current = await currentShop(lineUserId);
  if (!current) return false;
  const { draft, session } = current;
  if (session.step.startsWith('PAUSED_')) return acceptsCheckoutInput;
  if (!acceptsCheckoutInput || !isCheckoutStep(session.step)) return false;
  const step = session.step;
  if (intent === 'pause' || intent === 'support') {
    await pauseCheckout(replyToken, lineUserId, step, draft, intent === 'pause'
      ? '好，這次結帳先暫停。想接著買時，點「繼續結帳」。'
      : '已暫停自動結帳。你可以在這裡留言，讓客服看前面的對話協助你。');
    return true;
  }
  if (intent === 'delivery') {
    await replyCheckout(replyToken, '目前還沒確認到貨日，需依商品備貨與物流安排。若有指定的日期，可以請客服先確認。', [
      checkoutAction('繼續結帳'),
      checkoutAction('人工客服'),
    ]);
    return true;
  }
  if (intent === 'ack') return true;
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
    await promptCheckout(replyToken, next, draft);
    return true;
  }
  if (step === 'ASK_DESTINATION') {
    if (!readCheckoutName(draft.recipientName ?? '') || !readCheckoutPhone(draft.phone ?? '')) {
      await save(lineUserId, 'ASK_NAME', draft);
      await promptCheckout(replyToken, 'ASK_NAME', draft);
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
      await promptCheckout(replyToken, 'CONFIRM_ORDER', draft);
      return true;
    }
    const field = (Object.keys(checkoutFieldEdits) as CheckoutField[])
      .find((key) => checkoutFieldEdits[key].action === text);
    if (field) {
      draft.editingCheckoutField = field;
      delete draft.checkoutHintStep;
      const editStep = checkoutFieldEdits[field].step;
      await save(lineUserId, editStep, draft);
      await promptCheckout(replyToken, editStep, draft);
      return true;
    }
    if (text === '修改收件資料') {
      delete draft.recipientName;
      delete draft.phone;
      delete draft.addressOrStore;
      delete draft.storeId;
      await save(lineUserId, 'ASK_NAME', draft);
      await promptCheckout(replyToken, 'ASK_NAME', draft);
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
        checkoutAction('人工客服'),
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
    if (!draft.orderId || !draft.orderNumber) {
      await clearLineChatSession(lineUserId);
      await replyLineText(replyToken, '找不到這次訂單，請重新從購物車結帳。');
      return true;
    }
    const payment = await prisma.lineShopPayment.findUnique({
      where: { orderId: draft.orderId }, select: { status: true },
    });
    if (payment && payment.status !== 'transfer') {
      await replyLineShopPayment(replyToken, draft);
      return true;
    }
    await prisma.order.update({
      where: { id: draft.orderId },
      data: {
        note: { set: `${(await prisma.order.findUnique({ where: { id: draft.orderId }, select: { note: true } }))?.note ?? ''}\n轉帳末五碼：${last5}\n顧客已回報，待人工核帳` },
      },
    });
    await clearLineChatSession(lineUserId);
    await replyLineText(replyToken, `收到末五碼 ${last5}。\n訂單 ${draft.orderNumber} 目前是「待人工核帳」，確認入帳後才會安排出貨。`);
    return true;
  }
  return false;
}
