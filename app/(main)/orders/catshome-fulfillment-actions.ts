'use server';

import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { catshomeManualReviewSummary } from '@/lib/orders/catshome-direct';
import { record } from '@/lib/shopify/intake-policy';
import { getShopifyAdminAccessToken, ShopifyAdminAuthError, shopifyAdminAuthConfigFromEnv } from '@/lib/shopify/admin-access-token';
import { CATSHOME_RUNTIME_DOMAIN, CatshomeRuntimeProbeError } from '@/lib/shopify/catshome-runtime-probe';
import { CatshomeGroupReadError, fetchCatshomeFulfillmentGroups, isCatshomeIsolatedReviewEnabled, type CatshomeGroupReview } from '@/lib/shopify/catshome-fulfillment-read';
import { catshomeReviewKey, catshomeReviewStillCurrent } from '@/lib/shopify/catshome-review-consistency';

export type CatshomeGroupsState = { message: string; review?: CatshomeGroupReview; reviewKey?: string };
const reviewSelect = { id: true, updatedAt: true, externalStore: true, externalOrderId: true, shopifySnapshot: true, shopifySourceUpdatedAt: true, deletedAt: true, archivedAt: true, status: true } as const;
const staleMessage = 'HQ 訂單或來源版本已變更，請重新整理訂單頁後再核對；未修改任何貨件。';

/** Only the explicitly enabled isolated candidate may query the source;
 * never update Order, Shipment, stock or Shopify fulfillment in this action. */
export async function readCatshomeGroupsAction(_previous: CatshomeGroupsState, form: FormData): Promise<CatshomeGroupsState> {
  const user = await getCurrentUser();
  if (!user || (await prisma.user.findUnique({ where: { id: user.userId }, select: { role: true } }))?.role !== 'admin') {
    return { message: '限 HQ 管理員核對履約群組。' };
  }
  if (!isCatshomeIsolatedReviewEnabled(process.env)) {
    return { message: '履約來源核對尚未開放；仍須在隔離環境驗收，保持直寄待分流。' };
  }
  const orderId = form.get('orderId');
  if (typeof orderId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(orderId)) return { message: '無效的 HQ 訂單。' };
  const viewedKey = form.get('reviewKey');
  if (typeof viewedKey !== 'string' || !viewedKey || viewedKey.length > 150) return { message: staleMessage };
  const config = shopifyAdminAuthConfigFromEnv();
  const domain = config.domain.trim().toLowerCase();
  if (domain !== CATSHOME_RUNTIME_DOMAIN) return { message: 'HQ Shopify 商店非已核准之匠寵店家；保持直寄待分流。' };

  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: reviewSelect,
    });
    if (!order || order.deletedAt || order.archivedAt || order.status === 'cancelled'
      || order.externalStore?.trim().toLowerCase() !== domain
      || !order.externalOrderId || !/^[1-9]\d*$/.test(order.externalOrderId)) {
      return { message: '訂單並非可核對的本店 Shopify 來源；保持直寄待分流。' };
    }
    const reviewKey = catshomeReviewKey(order);
    if (!reviewKey || reviewKey !== viewedKey) return { message: staleMessage };
    const raw = record(order.shopifySnapshot);
    const snapshotOrder = record(raw.order);
    const summary = catshomeManualReviewSummary(order.shopifySnapshot);
    if (!summary?.hasDirect || raw.schemaVersion !== 1 || String(snapshotOrder.id ?? '') !== order.externalOrderId
      || typeof snapshotOrder.updated_at !== 'string' || !order.shopifySourceUpdatedAt
      || Date.parse(snapshotOrder.updated_at) !== order.shopifySourceUpdatedAt.getTime() || !summary.direct.length || summary.unresolved.length) {
      return { message: '來源規格、版本或訂單識別不完整；請先人工核對 Shopify。' };
    }
    const runtime = {domain, token: await getShopifyAdminAccessToken(config)};
    const review = await fetchCatshomeFulfillmentGroups(runtime, {
      orderId: order.externalOrderId, sourceUpdatedAt: snapshotOrder.updated_at, ...summary,
    });
    const latest = await prisma.order.findUnique({ where: { id: orderId }, select: reviewSelect });
    if (!catshomeReviewStillCurrent(order, latest)) return { message: staleMessage };
    return {
      message: (review.issues.length || review.groups.some(group=>group.sourceProgress.issues.length)) ? '來源資料仍有待核對項目，未修改任何貨件。' : '來源群組已比對；仍須人工確認本島地址及個別貨件狀態，未開放出貨。',
      review, reviewKey,
    };
  } catch (error) {
    return { message: error instanceof CatshomeGroupReadError || error instanceof ShopifyAdminAuthError || error instanceof CatshomeRuntimeProbeError
      ? error.message : '來源讀取未完成；未修改任何貨件，保持直寄待分流。' };
  }
}
