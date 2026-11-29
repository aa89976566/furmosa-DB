import { randomUUID } from 'node:crypto';
import type { LineChatSession, Prisma } from '@prisma/client';
import { requireJibaTransferAccount } from '@/lib/campaigns/jiba-two-piece/transfer-env';
import {
  getLineChatSession,
  isLineSessionRecent,
  parseLineShopDraft,
  type LineShopCartItem,
  type LineShopDraft,
} from '@/lib/line/chat-session';
import { listLineShopProducts, type LineShopProduct } from '@/lib/line/shop-catalog';
import type { LineReplyMessage } from '@/lib/line/reply';
import { replyLineMessage } from '@/lib/line/reply';
import { nextSourceOrderNumber, SOURCE_ORDER_PREFIX } from '@/lib/orders/source-order-number';
import { prisma } from '@/lib/prisma';
import { SHIPPING_FEE_HOME_BLACK_CAT } from '@/lib/shipping-policy';

export const LINE_SHOP_FREE_SHIPPING_THRESHOLD = 1199;
export const LINE_SHOP_711_FEE = 60;

type ShopStep = 'CART' | 'ASK_NAME' | 'ASK_PHONE' | 'ASK_DESTINATION' | 'CONFIRM_ORDER' | 'ASK_LAST5';
export type LineShopCartOperation = 'increment' | 'decrement' | 'remove';

export function updateLineShopCartItems(
  items: LineShopCartItem[],
  variantId: string,
  operation: LineShopCartOperation,
): LineShopCartItem[] {
  if (!items.some((item) => item.variantId === variantId)) return items.map((item) => ({ ...item }));
  if (operation === 'remove') return items.filter((item) => item.variantId !== variantId).map((item) => ({ ...item }));
  return items.flatMap((item) => {
    if (item.variantId !== variantId) return [{ ...item }];
    const quantity = operation === 'increment'
      ? Math.min(99, item.quantity + 1)
      : item.quantity - 1;
    return quantity > 0 ? [{ ...item, quantity }] : [];
  });
}

export function resetLineShopDraftAfterCartEdit(
  draft: LineShopDraft,
  items: LineShopCartItem[],
): LineShopDraft {
  const next: LineShopDraft = { ...draft, items };
  delete next.shippingMode;
  delete next.recipientName;
  delete next.phone;
  delete next.addressOrStore;
  delete next.orderId;
  delete next.orderNumber;
  delete next.checkoutKey;
  delete next.checkoutStartedAt;
  return next;
}

const checkoutExitActions = [
  { label: '回購物車', action: 'shop_back_to_cart' },
  { label: '取消結帳', action: 'shop_cancel_checkout' },
] as const;

function isUnsubmittedCheckoutStep(step: string) {
  return step === 'ASK_NAME' || step === 'ASK_PHONE' || step === 'ASK_DESTINATION' || step === 'CONFIRM_ORDER';
}

function hasPendingOrder(step: string, draft: LineShopDraft) {
  return step === 'ASK_LAST5' || Boolean(draft.orderId || draft.orderNumber);
}

export function planLineShopCheckoutExit(step: string, draft: LineShopDraft, checkoutKey?: string) {
  if (hasPendingOrder(step, draft)) return { status: 'locked' as const, draft };
  if (step === 'CART') return { status: 'cart' as const, draft };
  if (!isUnsubmittedCheckoutStep(step) || (checkoutKey !== undefined && checkoutKey !== (draft.checkoutKey ?? ''))) {
    return { status: 'stale' as const, draft };
  }
  return { status: 'reset' as const, draft: resetLineShopDraftAfterCartEdit(draft, draft.items) };
}

function checkoutAction(label: string, action: string, checkoutKey?: string) {
  return {
    type: 'postback' as const,
    label,
    data: new URLSearchParams({ jd: action, checkout: checkoutKey ?? '' }).toString(),
    displayText: label,
  };
}

function checkoutExitPostbacks(checkoutKey?: string) {
  return checkoutExitActions.map(({ label, action }) => checkoutAction(label, action, checkoutKey));
}

export function buildLineShopCheckoutPrompt(text: string, checkoutKey?: string) {
  return {
    type: 'text' as const,
    text: `${text}\n\n也可以輸入「回購物車」或「取消結帳」。`,
    quickReply: {
      items: checkoutExitPostbacks(checkoutKey).map(action => ({ type: 'action' as const, action })),
    },
  };
}

function textReply(text: string): LineReplyMessage[] {
  return [{ type: 'text', text }];
}

function pendingOrderReply(orderNumber?: string) {
  return textReply(`${orderNumber ? `訂單 ${orderNumber}` : '這筆訂單'}已建立。請完成轉帳後回覆帳號末 5 碼，或聯絡客服協助。`);
}

function sameLineShopCartItems(a: LineShopCartItem[], b: LineShopCartItem[]) {
  return a.length === b.length && a.every((item, index) =>
    item.variantId === b[index]?.variantId && item.quantity === b[index]?.quantity);
}

export function planLineShopCartMutation(
  step: string,
  draft: LineShopDraft,
  variantId: string,
  operation: LineShopCartOperation,
) {
  if (step === 'ASK_LAST5' && draft.orderId && draft.orderNumber) {
    return { status: 'locked' as const, draft };
  }
  const items = updateLineShopCartItems(draft.items, variantId, operation);
  if (sameLineShopCartItems(draft.items, items)) {
    return { status: 'unchanged' as const, draft };
  }
  return { status: 'updated' as const, draft: resetLineShopDraftAfterCartEdit(draft, items) };
}

export function addLineShopProductToDraft(
  draft: LineShopDraft,
  product: LineShopProduct,
  quantity = 1,
): LineShopDraft {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return draft;
  const exists = draft.items.some((item) => item.variantId === product.variantId);
  const items = exists
    ? draft.items.map(item => item.variantId === product.variantId
      ? { ...item, quantity: Math.min(99, item.quantity + quantity) }
      : item)
    : [...draft.items, {
      productId: product.id,
      title: product.title,
      variantId: product.variantId,
      variantTitle: product.variantTitle,
      price: product.price,
      quantity,
      imageUrl: product.imageUrl,
    }];
  return sameLineShopCartItems(draft.items, items)
    ? draft
    : resetLineShopDraftAfterCartEdit(draft, items);
}

export function planLineShopProductAddition(
  step: string,
  draft: LineShopDraft,
  product: LineShopProduct,
  quantity = 1,
) {
  if (step === 'ASK_LAST5' && draft.orderId && draft.orderNumber) {
    return { status: 'locked' as const, draft };
  }
  const next = addLineShopProductToDraft(draft, product, quantity);
  return sameLineShopCartItems(draft.items, next.items)
    ? { status: 'unchanged' as const, draft }
    : { status: 'updated' as const, draft: next };
}

const typedShopCategories: Record<string, string> = {
  零食: 'treats', 玩具: 'toys', 禮品: 'gifts', 生活用品: 'lifestyle', 全部: 'all',
};

export function parseLineShopTextAction(raw: string) {
  const text = raw.trim();
  if (text === '我要結帳' || text === '結帳') return 'jd=shop_checkout';
  const page = /^逛(零食|玩具|禮品|生活用品|全部)\s+([1-9]\d{0,5})$/.exec(text);
  if (page) return `jd=shop_more&category=${typedShopCategories[page[1]]}&page=${page[2]}`;
  const add = /^加購\s+(\d{1,24})(?:\s+([1-9]\d?))?$/.exec(text);
  if (add) return `jd=shop_add&variant=${add[1]}&quantity=${add[2] ?? 1}`;
  const item = /^(商品|減少|移除)\s+(\d{1,24})$/.exec(text);
  if (!item) return null;
  const actions = { 商品: 'shop_product', 減少: 'shop_decrement', 移除: 'shop_remove' };
  return `jd=${actions[item[1] as keyof typeof actions]}&variant=${item[2]}`;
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
  { confirmOrder = false }: { confirmOrder?: boolean } = {},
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
  const title = confirmOrder ? '確認訂單' : '購物車';
  const actions = confirmOrder
    ? [checkoutAction('確認下單', 'shop_confirm', draft.checkoutKey), ...checkoutExitPostbacks(draft.checkoutKey)]
    : [
      { type: 'postback' as const, label: '結帳', data: 'jd=shop_checkout', displayText: '我要結帳' },
      { type: 'postback' as const, label: '繼續逛', data: 'jd=shop_home', displayText: '繼續逛' },
    ];
  const quickReply = { items: actions.map(action => ({ type: 'action' as const, action })) };
  const lines = draft.items.map((item) => {
    const variant = item.variantTitle && item.variantTitle !== '單一規格' ? `｜${item.variantTitle}` : '';
    const encodedVariant = encodeURIComponent(item.variantId);
    return {
      type: 'box' as const,
      layout: 'vertical' as const,
      spacing: 'sm' as const,
      contents: [
        { type: 'text' as const, text: `${item.title}${variant} × ${item.quantity}　${money(item.price * item.quantity)}`, size: 'sm' as const, color: '#203E54', wrap: true },
        ...(confirmOrder ? [] : [
          { type: 'text' as const, text: `商品 ${item.variantId}｜可輸入「加購 ${item.variantId}」、「減少 ${item.variantId}」或「移除 ${item.variantId}」。`, size: 'xs' as const, color: '#60717D', wrap: true },
          {
            type: 'box' as const,
            layout: 'horizontal' as const,
            spacing: 'sm' as const,
            contents: [
              { type: 'button' as const, style: 'secondary' as const, height: 'sm' as const, action: { type: 'postback' as const, label: '−', data: `jd=shop_decrement&variant=${encodedVariant}`, displayText: `減少 ${item.title}` } },
              { type: 'button' as const, style: 'secondary' as const, height: 'sm' as const, action: { type: 'postback' as const, label: '+', data: `jd=shop_increment&variant=${encodedVariant}`, displayText: `增加 ${item.title}` } },
              { type: 'button' as const, style: 'link' as const, height: 'sm' as const, action: { type: 'postback' as const, label: '移除', data: `jd=shop_remove&variant=${encodedVariant}`, displayText: `移除 ${item.title}` } },
            ],
          },
        ]),
      ],
    };
  });
  const shippingLine = summary.shippingMode === 'home'
    ? `目前寄送：宅配到府，運費 NT$0（已達免運）`
    : `目前寄送：7-ELEVEN 取貨，運費 ${money(summary.shippingFee)}\n再買 ${money(summary.freeShippingGap)} → 改宅配到府、免運`;
  const summaryBubble = (itemLines: typeof lines): Record<string, unknown> => ({
      type: 'bubble', size: 'mega',
      styles: { body: { backgroundColor: '#F8F6EF' }, footer: { backgroundColor: '#F8F6EF' } },
      body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', contents: [
        { type: 'text', text: title, size: 'xl', color: '#203E54', weight: 'bold' },
        ...itemLines,
        { type: 'separator', color: '#DEDBD5' },
        { type: 'text', text: `商品小計 ${money(summary.subtotal)}`, size: 'lg', color: '#203E54', weight: 'bold', wrap: true },
        { type: 'text', text: shippingLine, size: 'sm', color: '#60717D', wrap: true },
        { type: 'text', text: `應付合計 ${money(summary.total)}`, size: 'lg', color: '#203E54', weight: 'bold', wrap: true },
        { type: 'text', text: confirmOrder
          ? '人工轉帳。請核對商品、運費與總額，再輸入「確認下單」。也可以輸入「回購物車」或「取消結帳」。'
          : '尚未下單。可輸入「我要結帳」。', size: 'xs', color: '#60717D', wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', paddingTop: '0px', contents:
        actions.map((action, index) => ({
          type: 'button', style: index === 0 ? 'primary' : 'secondary', color: '#203E54', height: 'sm', action,
        })),
      },
    });
  const itemCount = draft.items.reduce((sum, item) => sum + item.quantity, 0);
  const altText = `${title} ${itemCount} 件｜小計 ${money(summary.subtotal)}`;
  const pageSize = 6;
  if (lines.length <= pageSize) return [{
    type: 'flex',
    altText,
    contents: summaryBubble(lines),
    quickReply,
  }];

  const itemBubbles: Record<string, unknown>[] = [];
  const pageCount = Math.ceil(lines.length / pageSize);
  for (let page = 0; page < pageCount; page += 1) {
    itemBubbles.push({
      type: 'bubble', size: 'mega',
      styles: { body: { backgroundColor: '#F8F6EF' } },
      body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', contents: [
        { type: 'text', text: `購物車 ${page + 1}/${pageCount}`, size: 'xl', color: '#203E54', weight: 'bold' },
        ...lines.slice(page * pageSize, (page + 1) * pageSize),
      ] },
    });
  }
  const bubbles = [...itemBubbles, summaryBubble([])];
  const messages: LineReplyMessage[] = [];
  for (let index = 0; index < bubbles.length; index += 4) {
    const final = index + 4 >= bubbles.length;
    messages.push({
      type: 'flex',
      altText,
      contents: { type: 'carousel', contents: bubbles.slice(index, index + 4) },
      ...(final ? { quickReply } : {}),
    });
  }
  return messages;
}

function shopSessionWhere(session: LineChatSession) {
  return {
    lineUserId: session.lineUserId,
    id: session.id,
    flow: 'shop',
    step: session.step,
    payload: session.payload,
  };
}

async function save(tx: Prisma.TransactionClient, session: LineChatSession, step: ShopStep, draft: LineShopDraft) {
  await tx.lineChatSession.update({
    where: shopSessionWhere(session),
    data: { step, payload: JSON.stringify(draft) },
  });
}

async function withLineShopLock<T>(lineUserId: string, action: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`line-shop:${lineUserId}`}, 0))`;
    return action(tx);
  });
}

async function findCheckoutOrder(tx: Prisma.TransactionClient, checkoutKey?: string) {
  if (!checkoutKey) return null;
  return tx.order.findUnique({
    where: {
      externalStore_externalOrderId: {
        externalStore: 'line-chat',
        externalOrderId: checkoutKey,
      },
    },
  });
}

async function pendingCheckoutDraft(tx: Prisma.TransactionClient, step: string, draft: LineShopDraft) {
  if (hasPendingOrder(step, draft)) return draft;
  const order = await findCheckoutOrder(tx, draft.checkoutKey);
  return order ? { ...draft, orderId: order.id, orderNumber: order.orderNumber } : null;
}

async function currentShop(lineUserId: string) {
  const session = await getLineChatSession(lineUserId);
  if (!session || session.flow !== 'shop' || !isLineSessionRecent(session)) return null;
  return { session, draft: parseLineShopDraft(session.payload) };
}

export async function getLineShopCart(lineUserId: string) {
  const current = await currentShop(lineUserId);
  return current?.draft ?? { items: [] };
}

export async function addLineShopItem(lineUserId: string, variantId: string, quantity = 1) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
    return { ok: false as const, error: '請選擇 1 到 99 件。' };
  }
  const products = await listLineShopProducts('all');
  const product = products.find((entry) => entry.variantId === variantId);
  if (!product) return { ok: false as const, error: '這項商品目前無法加入，請重新開啟商品列表。' };
  const next = await withLineShopLock(lineUserId, async (tx) => {
    const session = await tx.lineChatSession.findUnique({ where: { lineUserId } });
    const shopDraft = session?.flow === 'shop' ? parseLineShopDraft(session.payload) : null;
    if (session && shopDraft) {
      const pending = await pendingCheckoutDraft(tx, session.step, shopDraft);
      if (pending) return { status: 'locked' as const, draft: pending };
    }
    const active = session?.flow === 'shop' && isLineSessionRecent(session);
    const draft = active && shopDraft ? shopDraft : { items: [] };
    const result = planLineShopProductAddition(active ? session.step : 'CART', draft, product, quantity);
    if (result.status !== 'updated') return result;
    const updated = result.draft;
    await tx.lineChatSession.upsert({
      where: { lineUserId },
      create: { lineUserId, flow: 'shop', step: 'CART', payload: JSON.stringify(updated) },
      update: { flow: 'shop', step: 'CART', payload: JSON.stringify(updated) },
    });
    return { status: 'updated' as const, draft: updated };
  });
  return { ok: true as const, ...next };
}

export async function updateLineShopItem(
  lineUserId: string,
  variantId: string,
  operation: LineShopCartOperation,
) {
  return withLineShopLock(lineUserId, async (tx) => {
    const session = await tx.lineChatSession.findUnique({ where: { lineUserId } });
    if (!session || session.flow !== 'shop') return { status: 'missing' as const, draft: { items: [] } };
    const draft = parseLineShopDraft(session.payload);
    const pending = await pendingCheckoutDraft(tx, session.step, draft);
    if (pending) return { status: 'locked' as const, draft: pending };
    if (!isLineSessionRecent(session)) return { status: 'missing' as const, draft: { items: [] } };
    const result = planLineShopCartMutation(
      session.step,
      draft,
      variantId,
      operation,
    );
    if (result.status === 'updated') {
      await tx.lineChatSession.update({
        where: { lineUserId },
        data: { flow: 'shop', step: 'CART', payload: JSON.stringify(result.draft) },
      });
    }
    return result;
  });
}

export async function startLineShopCheckout(replyToken: string, lineUserId: string) {
  const messages = await withLineShopLock(lineUserId, async (tx) => {
    const session = await tx.lineChatSession.findUnique({ where: { lineUserId } });
    if (!session || session.flow !== 'shop') return buildLineShopCartMessages({ items: [] });
    const draft = parseLineShopDraft(session.payload);
    const pending = await pendingCheckoutDraft(tx, session.step, draft);
    if (pending) return pendingOrderReply(pending.orderNumber);
    if (!isLineSessionRecent(session) || draft.items.length === 0) {
      return buildLineShopCartMessages({ items: [] });
    }
    if (session.step === 'CONFIRM_ORDER') return buildLineShopCartMessages(draft, { confirmOrder: true });
    if (session.step === 'ASK_PHONE' || session.step === 'ASK_DESTINATION') {
      const prompt = session.step === 'ASK_PHONE' ? '2/3 收件人手機？' : destinationPrompt(draft);
      return [buildLineShopCheckoutPrompt(prompt, draft.checkoutKey)];
    }
    const summary = computeLineShopCartSummary(draft.items);
    draft.shippingMode = resolveLineShopShipping(summary.subtotal).mode;
    if (session.step !== 'ASK_NAME' || !draft.checkoutKey) {
      draft.checkoutKey = randomUUID();
      draft.checkoutStartedAt = Date.now();
      await save(tx, session, 'ASK_NAME', draft);
    }
    const shippingText = draft.shippingMode === 'home'
      ? `商品小計 ${money(summary.subtotal)}，宅配到府，運費 NT$0（已達免運）。`
      : `商品小計 ${money(summary.subtotal)}，7-ELEVEN 取貨，運費 ${money(summary.shippingFee)}。`;
    const namePrompt = draft.shippingMode === '711' ? '\n取貨時會核對證件，請填本名。' : '';
    return [buildLineShopCheckoutPrompt(`${shippingText}\n接下來問 3 個問題。\n\n1/3 收件人姓名？${namePrompt}`, draft.checkoutKey)];
  });
  await replyLineMessage(replyToken, messages, { lineUserId });
}

function destinationPrompt(draft: LineShopDraft) {
  return draft.shippingMode === 'home'
    ? '3/3 宅配地址？\n請包含縣市、區域、路段、門牌與樓層。'
    : '3/3 取貨的 7-ELEVEN 門市？\n請輸入「門市名稱＋店號」。';
}

export async function exitLineShopCheckout(
  replyToken: string,
  lineUserId: string,
  checkoutKey?: string,
  eventTimestamp?: number,
) {
  const messages = await withLineShopLock(lineUserId, async (tx) => {
    const session = await tx.lineChatSession.findUnique({ where: { lineUserId } });
    if (!session || session.flow !== 'shop') {
      return textReply('目前沒有可返回的購物車。若已建立訂單，請聯絡客服協助。');
    }
    const draft = parseLineShopDraft(session.payload);
    const result = planLineShopCheckoutExit(session.step, draft, checkoutKey);
    if (result.status === 'locked') return pendingOrderReply(draft.orderNumber);
    const existingOrder = await findCheckoutOrder(tx, draft.checkoutKey);
    if (existingOrder) return pendingOrderReply(existingOrder.orderNumber);
    const olderEvent = eventTimestamp !== undefined && draft.checkoutStartedAt !== undefined
      && eventTimestamp < draft.checkoutStartedAt;
    if (result.status === 'stale' || olderEvent) {
      return textReply('這個結帳操作已失效。請在目前的結帳對話操作，或聯絡客服協助。');
    }
    if (result.status === 'reset') await save(tx, session, 'CART', result.draft);
    if (result.status === 'cart' && !isLineSessionRecent(session)) {
      return textReply('這次購物車已逾時，請重新開啟商品列表。若已建立訂單，請聯絡客服協助。');
    }
    return buildLineShopCartMessages(result.draft);
  });
  await replyLineMessage(replyToken, messages, { lineUserId });
}

function validPhone(text: string) {
  const normalized = text.replace(/[\s()-]/g, '');
  return /^09\d{8}$/.test(normalized) ? normalized : null;
}

function validLast5(text: string) {
  const digits = text.replace(/\D/g, '');
  return digits.length === 5 ? digits : null;
}

async function createLineShopOrder(tx: Prisma.TransactionClient, lineUserId: string, draft: LineShopDraft) {
  if (!draft.checkoutKey) throw new Error('SHOP_CHECKOUT_KEY_MISSING');
  const shipping = resolveLineShopShipping(shopCartSubtotal(draft.items));
  const existing = await findCheckoutOrder(tx, draft.checkoutKey);
  if (existing) return existing;
  const customer = await tx.customer.findFirst({ where: { lineUserId }, select: { id: true } });
  const prefix = SOURCE_ORDER_PREFIX.line;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-number:${prefix}`}))`;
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
}

export async function confirmLineShopOrder(
  replyToken: string,
  lineUserId: string,
  checkoutKey?: string,
  eventTimestamp?: number,
) {
  const messages = await withLineShopLock(lineUserId, async (tx) => {
    const session = await tx.lineChatSession.findUnique({ where: { lineUserId } });
    if (!session || session.flow !== 'shop') return textReply('目前沒有可確認的結帳。請從購物車開始。');
    const draft = parseLineShopDraft(session.payload);
    const pending = await pendingCheckoutDraft(tx, session.step, draft);
    if (pending) return pendingOrderReply(pending.orderNumber);
    if (session.step !== 'CONFIRM_ORDER' || !isLineSessionRecent(session) || !draft.checkoutKey
        || (checkoutKey !== undefined && checkoutKey !== draft.checkoutKey)
        || (eventTimestamp !== undefined && eventTimestamp < session.updatedAt.getTime())) {
      return textReply('這個確認操作已失效，請依目前的結帳提示操作。');
    }
    if (!draft.items.length || !draft.recipientName || !draft.phone || !draft.addressOrStore) {
      return textReply('結帳資料不完整。請回購物車重新結帳。');
    }
    const transfer = requireJibaTransferAccount();
    if (!transfer) return textReply('轉帳資料暫時無法載入，訂單尚未建立。請稍後再試或聯絡客服。');
    try {
      const order = await createLineShopOrder(tx, lineUserId, draft);
      draft.orderId = order.id;
      draft.orderNumber = order.orderNumber;
      await save(tx, session, 'ASK_LAST5', draft);
      return textReply(
        `訂單 ${order.orderNumber} 已保留，應付 ${money(order.total)}。\n\n人工轉帳\n銀行：${transfer.bankName}（${transfer.bankCode}）\n帳號：${transfer.account}\n\n轉帳後請回覆帳號末 5 碼。款項仍會保持待核帳，確認入帳後才會進入出貨。`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('SHOP_VARIANT_NOT_LINKED:')) {
        const itemNames = message.slice('SHOP_VARIANT_NOT_LINKED:'.length, 4500);
        return [buildLineShopCheckoutPrompt(`以下商品尚未完成 HQ 規格對應，訂單沒有建立：${itemNames}。請聯絡客服協助。`, draft.checkoutKey)];
      }
      throw err;
    }
  });
  await replyLineMessage(replyToken, messages, { lineUserId });
}

export async function handleLineShopMessage(
  replyToken: string,
  lineUserId: string,
  rawText: string,
  eventTimestamp?: number,
): Promise<boolean> {
  const text = rawText.trim();
  if (text === '確認下單') {
    await confirmLineShopOrder(replyToken, lineUserId, undefined, eventTimestamp);
    return true;
  }
  if (checkoutExitActions.some(({ label }) => label === text)) {
    await exitLineShopCheckout(replyToken, lineUserId, undefined, eventTimestamp);
    return true;
  }
  const current = await currentShop(lineUserId);
  if (!current || current.session.step === 'CART') return false;

  const messages = await withLineShopLock(lineUserId, async (tx) => {
    const session = await tx.lineChatSession.findUnique({ where: { lineUserId } });
    if (!session || session.id !== current.session.id || session.flow !== 'shop'
        || session.step !== current.session.step || session.payload !== current.session.payload) {
      return textReply('結帳進度已更新，請依最新訊息操作。');
    }
    const draft = parseLineShopDraft(session.payload);
    if (eventTimestamp !== undefined && draft.checkoutStartedAt !== undefined
        && eventTimestamp < draft.checkoutStartedAt) {
      return textReply('結帳進度已更新，請依最新訊息操作。');
    }
    if (hasPendingOrder(session.step, draft) && session.step !== 'ASK_LAST5') {
      return pendingOrderReply(draft.orderNumber);
    }
    const prompt = (body: string) => [buildLineShopCheckoutPrompt(body, draft.checkoutKey)];

    if (session.step === 'ASK_NAME') {
      if (text.length < 2 || text.length > 40) return prompt('請輸入收件人姓名（2–40 個字）。');
      draft.recipientName = text;
      await save(tx, session, 'ASK_PHONE', draft);
      return prompt(`✓ 姓名：${text}\n\n2/3 收件人手機？\n例如：0912345678`);
    }
    if (session.step === 'ASK_PHONE') {
      const phone = validPhone(text);
      if (!phone) return prompt('手機格式好像不對，請輸入 09 開頭的 10 位數手機。');
      draft.phone = phone;
      await save(tx, session, 'ASK_DESTINATION', draft);
      return prompt(`✓ 手機：${phone}\n\n${destinationPrompt(draft)}`);
    }
    if (session.step === 'ASK_DESTINATION') {
      if (text.length < 4 || text.length > 160) {
        return prompt(draft.shippingMode === 'home'
          ? '請提供完整宅配地址。'
          : '請提供 7-ELEVEN 門市名稱與店號。');
      }
      draft.addressOrStore = text;
      draft.checkoutKey ??= session.id;
      await save(tx, session, 'CONFIRM_ORDER', draft);
      return buildLineShopCartMessages(draft, { confirmOrder: true });
    }
    if (session.step === 'CONFIRM_ORDER') return buildLineShopCartMessages(draft, { confirmOrder: true });
    if (session.step === 'ASK_LAST5') {
      const last5 = validLast5(text);
      if (!last5) return textReply('請只輸入轉出帳號末 5 碼。');
      if (!draft.orderId || !draft.orderNumber) {
        return textReply('找不到這次訂單的完整資料，請聯絡客服協助。');
      }
      const order = await tx.order.findUnique({ where: { id: draft.orderId }, select: { note: true } });
      await tx.order.update({
        where: { id: draft.orderId },
        data: {
          note: `${order?.note ?? ''}\n轉帳末五碼：${last5}\n顧客已回報，待人工核帳`,
        },
      });
      await tx.lineChatSession.delete({ where: shopSessionWhere(session) });
      return textReply(`收到末五碼 ${last5}。\n訂單 ${draft.orderNumber} 的轉帳資訊已送交人工核對。`);
    }
    return null;
  });
  if (!messages) return false;
  await replyLineMessage(replyToken, messages, { lineUserId });
  return true;
}
