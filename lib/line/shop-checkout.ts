import { randomUUID } from 'node:crypto';
import { SEVEN_ELEVEN_STORE_FINDER_URL } from '@/lib/campaigns/jiba-two-piece/store-search';
import {
  checkoutConversationIntent,
  normalizeCheckoutText,
  looksLikeCheckoutField,
  readCheckoutContact,
  readCheckoutName,
  readCheckoutPhone,
  readCheckoutStore,
} from '@/lib/line/shop-checkout-input';
import { requireJibaTransferAccount } from '@/lib/campaigns/jiba-two-piece/transfer-env';
import {
  clearLineChatSession,
  getLineChatSession,
  isLineSessionRecent,
  parseLineShopDraft,
  type LineShopCartItem,
  type LineShopDraft,
  upsertLineChatSession,
} from '@/lib/line/chat-session';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import { listLineShopProducts } from '@/lib/line/shop-catalog';
import type { LineReplyMessage } from '@/lib/line/reply';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { nextSourceOrderNumber, SOURCE_ORDER_PREFIX } from '@/lib/orders/source-order-number';
import { prisma } from '@/lib/prisma';
import { SHIPPING_FEE_HOME_BLACK_CAT } from '@/lib/shipping-policy';

export const LINE_SHOP_FREE_SHIPPING_THRESHOLD = 1199;
export const LINE_SHOP_711_FEE = 60;

type CheckoutStep = 'ASK_NAME' | 'ASK_PHONE' | 'ASK_DESTINATION' | 'CONFIRM_ORDER' | 'ASK_LAST5';
type ShopStep = 'CART' | CheckoutStep | `PAUSED_${CheckoutStep}`;
const EXPLICIT_CART_RECOVERY_MS = 24 * 60 * 60 * 1000;

const checkoutStepLabel: Record<CheckoutStep, string> = {
  ASK_NAME: '填收件人姓名',
  ASK_PHONE: '填收件人手機',
  ASK_DESTINATION: '填取貨門市或宅配地址',
  CONFIRM_ORDER: '確認訂單',
  ASK_LAST5: '回報轉帳末五碼',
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

function shoppingNavigationRows() {
  const postback = (label: string, action: string) => ({
    type: 'postback', label, data: `jd=${action}`, displayText: label,
  });
  const button = (action: Record<string, string>) => ({ type: 'button', style: 'link', height: 'sm', action });
  return [
    { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
      button(postback('購物車', 'shop_cart')),
      button(postback('繼續逛街', 'shop_browse')),
    ] },
    { type: 'box', layout: 'horizontal', spacing: 'sm', contents: [
      button({ type: 'uri', label: '進入官網', uri: 'https://furmosa.com' }),
      button(postback('聯繫客服', 'shop_support')),
    ] },
  ];
}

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

function money(value: number) {
  return `NT$${Math.round(value).toLocaleString('zh-TW')}`;
}

export function buildLineShopCartMessages(
  draft: LineShopDraft,
  checkoutStep?: CheckoutStep,
): LineReplyMessage[] {
  const summary = computeLineShopCartSummary(draft.items);
  if (draft.items.length === 0) return [{
    type: 'flex',
    altText: '購物車目前是空的｜回商品分類逛逛',
    contents: {
      type: 'bubble', size: 'kilo',
      styles: { body: { backgroundColor: '#F8F6EF' }, footer: { backgroundColor: '#F8F6EF' } },
      body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', contents: [
        { type: 'text', text: '購物車目前是空的', size: 'lg', color: '#203E54', weight: 'bold', wrap: true },
        { type: 'text', text: '先從商品分類挑一樣喜歡的。', size: 'sm', color: '#60717D', wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', paddingAll: '18px', paddingTop: '0px', contents: [{
        type: 'button', style: 'primary', color: '#203E54', height: 'sm',
        action: { type: 'postback', label: '開始逛商品', data: 'jd=shop_home', displayText: '開始逛商品' },
      }] },
    },
  }];
  const lines = draft.items.map((item) => {
    const variant = item.variantTitle && item.variantTitle !== '單一規格' ? `｜${item.variantTitle}` : '';
    return `${item.title}${variant} × ${item.quantity}　${money(item.price * item.quantity)}`;
  });
  const shippingLine = summary.shippingMode === 'home'
    ? `目前寄送：宅配到府，運費 NT$0（已達免運）`
    : `目前寄送：7-ELEVEN 取貨，運費 ${money(summary.shippingFee)}\n再買 ${money(summary.freeShippingGap)} → 改宅配到府、免運`;
  const checkoutLabel = checkoutStep === 'ASK_LAST5' ? '查看付款資訊'
    : checkoutStep ? '繼續結帳' : '結帳';
  const nextStep = checkoutStep === 'ASK_DESTINATION'
    ? summary.shippingMode === '711' ? '選 7-ELEVEN 取貨門市' : '填宅配地址'
    : checkoutStep ? checkoutStepLabel[checkoutStep] : undefined;
  const progress = checkoutStep === 'ASK_LAST5'
    ? `訂單 ${draft.orderNumber ?? ''} 已建立｜待回報轉帳末五碼`
    : nextStep ? `上次停在：${nextStep}` : '尚未下單，金額以結帳確認為準。';
  const checkoutButton = {
    type: 'postback' as const, label: checkoutLabel, data: 'jd=shop_checkout', displayText: checkoutLabel,
  };
  return [{
    type: 'flex',
    altText: `購物車 ${draft.items.reduce((sum, item) => sum + item.quantity, 0)} 件｜小計 ${money(summary.subtotal)}`,
    contents: {
      type: 'bubble', size: 'mega',
      styles: { body: { backgroundColor: '#F8F6EF' }, footer: { backgroundColor: '#F8F6EF' } },
      body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', contents: [
        { type: 'text', text: '購物車', size: 'xl', color: '#203E54', weight: 'bold' },
        { type: 'text', text: lines.join('\n'), size: 'sm', color: '#203E54', wrap: true },
        { type: 'separator', color: '#DEDBD5' },
        { type: 'text', text: `商品小計 ${money(summary.subtotal)}`, size: 'lg', color: '#203E54', weight: 'bold', wrap: true },
        { type: 'text', text: shippingLine, size: 'sm', color: '#60717D', wrap: true },
        { type: 'text', text: `含運合計 ${money(summary.total)}`, size: 'md', weight: 'bold', color: '#203E54', wrap: true },
        { type: 'text', text: progress, size: 'sm', color: '#60717D', wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', paddingTop: '0px', contents: [
        { type: 'button', style: 'primary', color: '#203E54', height: 'sm', action: checkoutButton },
        ...shoppingNavigationRows(),
      ] },
    },
    quickReply: { items: [
      { type: 'action', action: checkoutButton },
      { type: 'action', action: { type: 'postback', label: '繼續逛街', data: 'jd=shop_browse', displayText: '繼續逛街' } },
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

export async function getLineShopCartMessages(lineUserId: string, onlyResumable = false) {
  const current = await currentShop(lineUserId, true);
  const step = current ? resumableStep(current.session.step) : undefined;
  if (onlyResumable && (!step || !current?.draft.items.length)) return [];
  return buildLineShopCartMessages(current?.draft ?? { items: [] }, step);
}

export async function addLineShopItem(lineUserId: string, variantId: string) {
  const products = await listLineShopProducts('all', { limit: 100 });
  const product = products.find((entry) => entry.variantId === variantId);
  if (!product) return { ok: false as const, error: '這項商品目前無法加入，請重新開啟商品列表。' };
  const current = await currentShop(lineUserId);
  const draft: LineShopDraft = current?.draft ?? { items: [] };
  const existing = draft.items.find((item) => item.variantId === variantId);
  if (existing) existing.quantity += 1;
  else draft.items.push({
    productId: product.id,
    title: product.title,
    variantId: product.variantId,
    variantTitle: product.variantTitle,
    price: product.price,
    quantity: 1,
    imageUrl: product.imageUrl,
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
  await save(lineUserId, 'CART', draft);
  return { ok: true as const, draft };
}

export async function startLineShopCheckout(replyToken: string, lineUserId: string) {
  const current = await currentShop(lineUserId, true);
  if (!current || current.draft.items.length === 0) {
    await replyLineMessage(replyToken, buildLineShopCartMessages({ items: [] }), { lineUserId });
    return;
  }
  const summary = computeLineShopCartSummary(current.draft.items);
  const draft: LineShopDraft = {
    ...current.draft,
    shippingMode: summary.shippingMode,
    checkoutKey: current.draft.checkoutKey ?? randomUUID(),
  };
  const step = resumableStep(current.session.step) ?? 'ASK_NAME';
  delete draft.checkoutHintStep;
  await save(lineUserId, step, draft);
  const intro = step === 'ASK_NAME'
    ? `商品小計 ${money(summary.subtotal)}，${summary.shippingLabel}，運費 ${money(summary.shippingFee)}，合計 ${money(summary.total)}。\n\n`
    : '';
  await promptCheckout(replyToken, step, draft, intro);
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
        `${intro}請確認取貨資料\n${draft.recipientName}｜手機末 3 碼 ${draft.phone?.slice(-3)}\n${draft.addressOrStore}${draft.storeId ? `（${draft.storeId}）` : ''}\n商品 ${money(summary.subtotal)} ＋ 運費 ${money(summary.shippingFee)} ＝ ${money(summary.total)}`,
        [
          checkoutAction('確認下單'),
          ...Object.values(checkoutFieldEdits).map(({ action }) => checkoutAction(action)),
          checkoutAction('人工客服'),
        ], true,
      );
    }
    case 'ASK_LAST5': {
      const transfer = requireJibaTransferAccount();
      const orderLine = `訂單 ${draft.orderNumber ?? ''}｜應付 ${money(computeLineShopCartSummary(draft.items).total)}`;
      return replyCheckout(replyToken, transfer
        ? `${orderLine}\n銀行 ${transfer.bankName}（${transfer.bankCode}）\n帳號 ${transfer.account}\n轉帳後請回覆轉出帳號末 5 碼。`
        : `${orderLine}\n目前無法讀取轉帳資料，請聯絡客服協助。`);
    }
  }
}

function validLast5(text: string) {
  const match = /^(?:(?:帳號)?末\s*[5五]\s*碼[:： ]*)?(\d{5})$/.exec(text);
  return match?.[1] ?? null;
}

async function createLineShopOrder(lineUserId: string, draft: LineShopDraft) {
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
    const subtotal = shopCartSubtotal(draft.items);
    const note = [
      '[LINE 對話購物｜人工轉帳待核帳]',
      `收件人：${draft.recipientName}`,
      `手機：${draft.phone}`,
      shipping.mode === 'home' ? `宅配地址：${draft.addressOrStore}` : `7-ELEVEN 門市：${draft.addressOrStore}`,
    ].join('\n');
    return tx.order.create({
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
              variantKey: tier.variantKey || tier.sku || null,
              productId: tier.productId,
              productName: tier.product.name,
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
  });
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
  if (session.step.startsWith('PAUSED_')) return true;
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
    await save(lineUserId, 'CONFIRM_ORDER', draft);
    await promptCheckout(replyToken, 'CONFIRM_ORDER', draft);
    return true;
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
    await save(lineUserId, 'CONFIRM_ORDER', draft);
    await promptCheckout(replyToken, 'CONFIRM_ORDER', draft);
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
    const transfer = requireJibaTransferAccount();
    if (!transfer) {
      await replyCheckout(replyToken, '目前無法取得轉帳資料，這次尚未完成下單。取貨資料已暫存，可以稍後再試，或在這裡請客服協助。', [
        checkoutAction('確認下單'),
        checkoutAction('人工客服'),
      ]);
      return true;
    }
    try {
      const order = await createLineShopOrder(lineUserId, draft);
      draft.orderId = order.id;
      draft.orderNumber = order.orderNumber;
      await save(lineUserId, 'ASK_LAST5', draft);
      await replyLineText(replyToken,
        `訂單 ${order.orderNumber} 已保留，應付 ${money(order.total)}。\n\n人工轉帳\n銀行：${transfer.bankName}（${transfer.bankCode}）\n帳號：${transfer.account}\n\n轉帳後請回覆帳號末 5 碼。款項仍會保持待核帳，確認入帳後才會進入出貨。`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('SHOP_VARIANT_NOT_LINKED:')) {
        await replyLineText(replyToken, `以下商品尚未完成 HQ 規格對應，訂單沒有建立：${message.split(':').slice(1).join(':')}。請聯絡客服協助。`);
        return true;
      }
      throw err;
    }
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
