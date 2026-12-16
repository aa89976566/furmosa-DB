import { publicPhoto } from './weekly-public';

export type WeeklyPublicProductSnapshot = Readonly<{
  productId: string;
  variantId: string;
  title: string;
  variantTitle: string;
  imageUrl: string;
  priceMinor: number;
  saleMinor: number;
}>;

export type WeeklyPublicSnapshot = Readonly<{
  version: 2;
  revision: string;
  currency: 'TWD';
  startsAt: number;
  endsAt: number;
  products: readonly WeeklyPublicProductSnapshot[];
}>;

export type WeeklySurfacePublication = Readonly<{
  homepage: WeeklyPublicSnapshot;
  weeklyPage: WeeklyPublicSnapshot;
}>;

type Loader = () => unknown | Promise<unknown>;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : null;
}
function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function money(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && !Object.is(value, -0);
}

// Build one detached, immutable public snapshot per publication attempt. This
// guarantees consistency only for consumers of this return value; cache and
// cross-request consistency remain the loader/integration layer's responsibility.
export async function publishWeeklySurfaces(load: Loader): Promise<WeeklySurfacePublication | null> {
  try {
    const raw = record(await load());
    if (!raw) return null;
    const { version, revision, currency, startsAt, endsAt, products: sourceProducts } = raw;
    if (version !== 2 || currency !== 'TWD' || !nonEmptyString(revision) ||
        !Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt) ||
        (startsAt as number) < 0 || (startsAt as number) >= (endsAt as number) ||
        !Array.isArray(sourceProducts) || sourceProducts.length === 0 ||
        sourceProducts.length > 4) return null;

    const products: WeeklyPublicProductSnapshot[] = [];
    for (const value of sourceProducts) {
      const item = record(value);
      if (!item) return null;
      const { productId, variantId, title, variantTitle, imageUrl, priceMinor, saleMinor } = item;
      const safeImageUrl = nonEmptyString(imageUrl) ? publicPhoto(imageUrl) : null;
      if (!nonEmptyString(productId) || !nonEmptyString(variantId) ||
          !nonEmptyString(title) || typeof variantTitle !== 'string' || !safeImageUrl ||
          !money(priceMinor) || !money(saleMinor) || saleMinor > priceMinor) return null;

      products.push(Object.freeze({
        productId,
        variantId,
        title,
        variantTitle,
        imageUrl: safeImageUrl,
        priceMinor,
        saleMinor,
      }));
    }

    const snapshot: WeeklyPublicSnapshot = Object.freeze({
      version: 2,
      revision,
      currency: 'TWD',
      startsAt: startsAt as number,
      endsAt: endsAt as number,
      products: Object.freeze(products),
    });
    return Object.freeze({ homepage: snapshot, weeklyPage: snapshot });
  } catch {
    return null;
  }
}
