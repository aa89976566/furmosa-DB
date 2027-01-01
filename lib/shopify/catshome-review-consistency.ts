import { isDeepStrictEqual } from 'node:util';

/** Source review is deliberately observational, and must be tied to the
 * exact HQ order version viewed by the operator. No fulfillment state writes. */
export type CatshomeReviewSnapshot = {
  id: string;
  updatedAt: Date;
  shopifySourceUpdatedAt: Date | null;
  externalStore: string | null;
  externalOrderId: string | null;
  shopifySnapshot: unknown;
  deletedAt: Date | null;
  archivedAt: Date | null;
  status: string;
};

function validDate(value: Date | null): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export function catshomeReviewKey(order: CatshomeReviewSnapshot): string | null {
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(order.id) || !validDate(order.updatedAt)
      || !validDate(order.shopifySourceUpdatedAt) || order.deletedAt || order.archivedAt
      || order.status === 'cancelled' || !order.externalStore || !order.externalOrderId) return null;
  return [order.id, order.updatedAt.toISOString(), order.shopifySourceUpdatedAt.toISOString()].join('|');
}

/** Fresh second DB read after remote query; compare exact snapshot as well as
 * both versions. Same timestamps alone never prove equal source contents. */
export function catshomeReviewStillCurrent(before: CatshomeReviewSnapshot, after: CatshomeReviewSnapshot | null): boolean {
  const key = catshomeReviewKey(before);
  return Boolean(key && after && catshomeReviewKey(after) === key
    && before.externalStore === after.externalStore
    && before.externalOrderId === after.externalOrderId
    && before.status === after.status
    && isDeepStrictEqual(before.shopifySnapshot, after.shopifySnapshot));
}
