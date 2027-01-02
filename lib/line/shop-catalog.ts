import { canonicalPimNodeId, linePimSummary, readProductionPim } from '../shopify/pim-read.ts';

export type LineShopCategory = 'treats' | 'toys' | 'gifts' | 'lifestyle' | 'budget' | 'all';

const STORE_COLLECTIONS = {
  five_pack: '零食任選-5-包-9-折',
  group_buy: '團購優惠',
  snacks: '寵物零食與凍乾',
  care: '寵物清潔與洗護',
  gifts_custom: '特殊與客製商品',
};

export const CHRISTMAS_HANDLE = 'furmosa-christmas-pet-party-set';
const CHRISTMAS_ID = 16021756707193;

const FEATURED_PRODUCTS = {
  christmas: [CHRISTMAS_HANDLE],
  chicken: ['chicken-fillet'],
  weekly: [] as string[],
};

type StoreListing = keyof typeof STORE_COLLECTIONS | keyof typeof FEATURED_PRODUCTS;
export type LineShopListing = LineShopCategory | StoreListing;

export function isStoreListing(category: LineShopListing): category is StoreListing {
  return Object.hasOwn(STORE_COLLECTIONS, category) || Object.hasOwn(FEATURED_PRODUCTS, category);
}

export type LineShopProduct = {
  id: string;
  title: string;
  handle: string;
  productType: string;
  pimSummary?: string;
  tags: string[];
  imageUrl: string | null;
  variantId: string;
  variantTitle: string;
  price: number;
  available: boolean;
  description?: string;
  websiteOnly?: boolean;
  inquiryOnly?: boolean;
  fixedWeekly?: boolean;
  preorderWeekly?: boolean;
  variants?: LineShopVariant[];
};

export type LineShopVariant = {
  id: string;
  title: string;
  price: number;
  available: boolean;
};

type ShopifyProductJson = {
  id: number | string;
  title: string;
  handle: string;
  product_type?: string;
  published_at?: string;
  body_html?: string;
  tags?: string[];
  images?: Array<{ src?: string }>;
  image?: { src?: string } | null;
  variants?: Array<{
    id: number | string;
    title?: string;
    price?: string | number;
    available?: boolean;
  }>;
};

type ShopifyProductsResponse = { products?: ShopifyProductJson[] };

function plainDescription(value?: string) {
  return (value ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

// These partner pages use the first h3 as a section delimiter in Liquid.
// Keep the copy but omit the layout label from LINE text.
const JOLLEY_PRODUCT_IDS = new Set([
  '16086566371705', '16086566535545', '16086566699385', '16086570172793', '16086570533241',
  '16086570729849', '16086570828153', '16086571057529', '16086571221369', '16086571385209',
  '16086571516281', '16086572007801', '16086572237177', '16086572368249', '16086572564857',
  '16086572695929', '16086572892537', '16086573056377', '16086573252985', '16086573777273',
  '16086573941113', '16086574072185', '16086574236025', '16086574432633', '16086574530937',
  '16086574662009', '16086574825849', '16086575481209', '16086575513977', '16086575579513',
  '16086575612281', '16086575645049', '16086575743353', '16086575776121', '16086575808889',
  '16086575841657', '16086575874425', '16086575907193', '16086575939961', '16086575972729',
  '16086576005497', '16086576038265', '16086576071033', '16086576136569', '16086576169337',
  '16086576202105', '16086576234873', '16086576267641', '16086576300409', '16086576333177',
  '16086576365945', '16086576497017', '16086576595321', '16086576660857', '16086576726393',
  '16086576759161', '16086576791929', '16086576824697', '16086576857465', '16086576923001',
  '16086576955769', '16086576988537', '16086577021305', '16086577054073', '16086577086841',
  '16086577119609', '16086577152377', '16086577185145', '16086577217913', '16086577250681',
  '16086577283449', '16086577316217', '16086577348985', '16086577381753', '16086577414521',
  '16086587539833', '16086587736441', '16086587965817', '16086588162425', '16086588359033',
  '16086588621177', '16086588850553', '16086589112697', '16086589702521', '16086589931897',
  '16086590128505', '16086590325113', '16086590587257', '16086590783865', '16086590947705',
  '16086591144313', '16086591701369', '16086591963513', '16086592127353', '16086592291193',
  '16086592487801', '16086592586105', '16086592782713', '16086592979321', '16086593372537',
  '16086593536377', '16086593700217', '16086593896825', '16086593995129', '16086594158969',
  '16086594322809', '16086594519417', '16086595305849', '16086595502457', '16086595633529',
  '16086595895673', '16086596026745', '16086596157817', '16086596256121',
  '16086596649337', '16086596813177', '16086596845945', '16086596944249', '16086597042553',
  '16086597108089', '16086597173625', '16086597271929', '16086597435769', '16086597501305',
  '16086597566841', '16086597632377', '16086540190073', '16086597665145',
  '16086597730681', '16086597763449', '16086597796217', '16086597861753', '16086597894521',
  '16086597927289', '16086597960057', '16086539960697', '16086597992825', '16086598025593',
  '16086598156665',
]);

function isJolleyProduct(product: { id: string | number; tags?: string[] }) {
  return JOLLEY_PRODUCT_IDS.has(String(product.id)) &&
    Array.isArray(product.tags) && product.tags.includes('fm-partner-v2');
}

function lineProductDescription(product: ShopifyProductJson) {
  if (!isJolleyProduct(product)) return plainDescription(product.body_html);
  const copy = product.body_html
    ?.replace(/<h3>\s*為什麼選這款[？?]\s*<\/h3>/gu, ' ')
    .split(/<h3>\s*關於品牌[｜|]/u, 1)[0];
  return plainDescription(copy);
}

const SHOP_ORIGIN = (process.env.LINE_SHOP_URL?.trim() || 'https://furmosa.com')
  .replace(/\/collections\/.*$/, '')
  .replace(/\/$/, '');
function firstAvailableVariant(product: ShopifyProductJson) {
  const variants = product.variants ?? [];
  return (
    variants.find((variant) => variant.available !== false) ?? variants[0] ?? null
  );
}

export function normalizeShopifyProducts(
  payload: ShopifyProductsResponse,
): LineShopProduct[] {
  return (payload.products ?? []).flatMap((product) => {
    const variants = (product.variants ?? []).flatMap((entry) => {
      const price = Number(entry.price ?? 0);
      if (!entry.id || !Number.isFinite(price) || price < 0) return [];
      return [{
        id: String(entry.id),
        title: entry.title?.trim() || '單一規格',
        price,
        available: entry.available !== false,
      } satisfies LineShopVariant];
    });
    const variant = firstAvailableVariant(product);
    if (!product.handle || !variant?.id) return [];
    const price = Number(variant.price ?? 0);
    if (!Number.isFinite(price) || price < 0) return [];
    return [
      {
        id: String(product.id),
        title: product.title.trim(),
        handle: product.handle,
        productType: product.product_type?.trim() ?? '',
        tags: Array.isArray(product.tags) ? product.tags : [],
        imageUrl: product.images?.[0]?.src ?? product.image?.src ?? null,
        variantId: String(variant.id),
        variantTitle: variant.title?.trim() || '單一規格',
        price,
        available: variant.available !== false,
        description: lineProductDescription(product),
        variants,
      } satisfies LineShopProduct,
    ];
  });
}

export function selectLineShopVariant(
  product: LineShopProduct,
  variantId: string,
): LineShopProduct | null {
  const variant = product.variants?.find((entry) => entry.id === variantId);
  if (!variant) {
    return product.variantId === variantId ? product : null;
  }
  return {
    ...product,
    variantId: variant.id,
    variantTitle: variant.title,
    price: variant.price,
    available: variant.available,
  };
}

export function productMatchesCategory(
  product: LineShopProduct,
  category: LineShopCategory,
) {
  const productType = product.productType.toLowerCase();
  const haystack = [product.title, productType, ...product.tags].join(' ').toLowerCase();
  const isService = /服務|預約|溝通|課程|活動|體驗/.test(haystack);
  const isGift = /禮品|禮盒|吊飾|鑰匙圈|客製|畫作|藝術|聯名|蠟燭|送禮/.test(haystack);
  const isToy =
    /玩具|飛盤|拉扯|嗅聞|互動/.test(productType) ||
    /玩具|飛盤|拉扯|嗅聞/.test(haystack);
  const isLifestyle =
    /生活用品|清潔用品|洗澡用品|美容用品|外出用品|居家用品|清潔|洗澡|美容|梳|刷|碗|餐具|牽繩|胸背|外出|收納|居家/.test(haystack);
  // Shopify is now the source of truth for products with a single canonical kind.
  // Keep the legacy fallback only for genuinely unclassified products; do not
  // infer food from words like 藏食 or use product names to override the kind.
  const kinds = [...new Set(product.tags.filter(t => /^fm-kind-(food|health|care|toy|apparel|travel|feeding|habitat|home|gift|custom|service|bundle|charity)$/.test(t)))];
  if (kinds.length > 1) return category === 'all' && !isService;
  if (kinds.length === 1) {
    const kind = kinds[0]!.slice('fm-kind-'.length);
    if (kind === 'service') return false;
    if (category === 'all') return true;
    if (category === 'budget') return product.price > 0 && product.price <= 100;
    const human = product.tags.includes('fm-audience-human');
    if (category === 'toys') return !human && kind === 'toy';
    if (category === 'treats') return !human && kind === 'food' &&
      !product.tags.some(t => ['fm-food-main','fm-food-hay','fm-food-side','fm-food-topper','fm-food-review'].includes(t)) &&
      product.tags.some(t => ['fm-food-treat','fm-food-dried'].includes(t));
    if (category === 'gifts') return ['gift','custom'].includes(kind) || (kind === 'bundle' || kind === 'charity') && isGift;
    return ['care','apparel','travel','feeding','habitat','home'].includes(kind);
  }
  if (category === 'all') return !isService;
  if (category === 'budget') return !isService && product.price > 0 && product.price <= 100;
  if (category === 'gifts') return !isService && isGift;
  if (isJolleyProduct(product)) {
    if (category === 'toys') return !isService && product.tags.includes('fm-kind-toy');
    if (category === 'lifestyle') {
      return !isService && !isGift &&
        product.tags.some(t => /^fm-kind-(feeding|habitat|travel|apparel|care)$/.test(t));
    }
    if (category === 'treats') return false;
  }
  if (category === 'toys') return !isService && isToy;
  if (category === 'lifestyle') {
    return !isService && !isGift && !isToy && isLifestyle;
  }
  return !isService && !isGift && !isToy && !isLifestyle &&
    /零食|肉乾|凍乾|潔牙|咬咬|食/.test(haystack);
}

export function getProductUrl(product: Pick<LineShopProduct, 'handle'>) {
  return `${SHOP_ORIGIN}/products/${encodeURIComponent(product.handle)}`;
}

export function getCartUrl(product: Pick<LineShopProduct, 'variantId'>) {
  return `${SHOP_ORIGIN}/cart/${encodeURIComponent(product.variantId)}:1`;
}

export function getCollectionUrl(category: LineShopCategory) {
  if (category === 'all') return `${SHOP_ORIGIN}/collections/all`;
  if (category === 'budget') return `${SHOP_ORIGIN}/collections/under-100`;
  const query = {
    treats: '零食',
    toys: '玩具',
    gifts: '禮品',
    lifestyle: '生活用品',
  }[category];
  return `${SHOP_ORIGIN}/search?q=${encodeURIComponent(query)}&type=product`;
}

// Read each collection on demand. Never treat a partial response as a complete
// catalog during checkout, even when Shopify repeats a page or times out.
async function collectionProducts(handle: string) {
  const signal = AbortSignal.timeout(6000);
  const seen = new Set<string>();
  const products: LineShopProduct[] = [];
  const published = new Map<string, number>();
  for (let page = 1; page <= 50; page++) {
    const payload = await fetchStorefrontJson<ShopifyProductsResponse>(
      `/collections/${encodeURIComponent(handle)}/products.json?limit=100&page=${page}`,
      signal,
    );
    if (!Array.isArray(payload.products)) throw new Error('Shopify 商品清單格式錯誤');
    const fresh = payload.products.filter(product => {
      const id = String(product.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (payload.products.length && !fresh.length) throw new Error('Shopify 商品分頁重複');
    if (handle === 'under-100') {
      for (const product of fresh) {
        published.set(String(product.id), Date.parse(product.published_at ?? '') || 0);
      }
    }
    products.push(...normalizeShopifyProducts({ products: fresh }));
    if (payload.products.length < 100) {
      if (handle === 'under-100') {
        // Match the homepage. Keep charity items accessible after ordinary picks.
        const charity = (p: LineShopProduct) => Number(p.handle.startsWith('hotac-2027-') ||
          p.handle === '拼圖喵廚房主食餐包-180g');
        products.reverse().sort((a, b) => charity(a) - charity(b) ||
          (published.get(b.id) ?? 0) - (published.get(a.id) ?? 0));
      }
      return products;
    }
  }
  throw new Error('Shopify 商品分頁超過讀取上限');
}

export async function listLineShopProducts(
  category: LineShopCategory,
  options: { limit?: number; forceRefresh?: boolean } = {},
) {
  if (category === 'budget') {
    return (await collectionProducts('under-100')).flatMap(product => {
      const variants = (product.variants ?? [])
        .filter(v => v.available && v.price > 0 && v.price <= 100)
        .sort((a, b) => a.price - b.price);
      if (!variants.length || !product.imageUrl) return [];
      const pick = selectLineShopVariant({ ...product, variants }, variants[0].id);
      if (!pick || !productMatchesCategory(pick, 'budget')) return [];
      const spec = pick.variantTitle;
      if (spec !== 'Default Title' && spec !== '單一規格' && !pick.title.includes(spec)) {
        pick.description = spec + (pick.description ? '｜' + pick.description : '');
      }
      return [pick];
    }).slice(0, options.limit ?? 8);
  }
  const products = (await collectionProducts('all'))
    .filter(product => product.available && productMatchesCategory(product, category));
  return (await synchronizeLambwolfOffers(products)).slice(0, options.limit ?? 8);
}

type ShopifyAjaxProduct = {
  id: number;
  title: string;
  handle: string;
  type: string;
  description: string;
  tags: string[];
  featured_image?: string | null;
  variants: Array<{ id: number; title: string; price: number; available: boolean }>;
};

async function fetchStorefrontJson<T>(path: string, signal = AbortSignal.timeout(4500)): Promise<T> {
  const response = await fetch(SHOP_ORIGIN + path, {
    headers: { Accept: 'application/json' },
    signal, cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Shopify 商品讀取失敗 (${response.status})`);
  return (await response.json()) as T;
}

async function featuredProduct(handle: string) {
  const signal = AbortSignal.timeout(4500);
  const read = (slug: string) =>
    fetchStorefrontJson<ShopifyAjaxProduct>(`/products/${encodeURIComponent(slug)}.js`, signal);
  if (handle !== CHRISTMAS_HANDLE) return read(handle);

  // A handle may change or be reused. Only accept the original Shopify product.
  const product = await read(handle).catch(() => null);
  if (product?.id === CHRISTMAS_ID) return product;
  const results = await fetchStorefrontJson<{
    resources: { results: { products: Array<{ id: number | string; handle: string }> } };
  }>(`/search/suggest.json?q=${encodeURIComponent('毛孩聖誕派對禮')}&resources[type]=product&resources[limit]=10`, signal);
  const match = results.resources.results.products.find(item => Number(item.id) === CHRISTMAS_ID);
  if (match?.handle && match.handle !== handle) {
    const updated = await read(match.handle);
    if (updated.id === CHRISTMAS_ID) return updated;
  }
  throw new Error('找不到指定的聖誕禮盒');
}

type WeeklyOfferJson = ShopifyProductJson & {
  // Optional per-offer expiry for overlapping campaigns. Legacy feeds remain valid.
  offer_ends_at?: string;
  offer_preorder?: boolean;
};

type WeeklyFeed = ShopifyProductsResponse & {
  version: number; currency: string; label: string; ends: string; rate: number; pricing?: string;
  fixedOffers?: WeeklyOfferJson[];
};

function weeklyUntil(ends: string) {
  return ends ? ' 至 ' + new Date(ends).toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }) : '';
}

export function weeklyProducts(feed: WeeklyFeed, now = Date.now()): LineShopProduct[] {
  if (feed.version !== 1 || feed.currency !== 'TWD' || !feed.label || !Array.isArray(feed.products)) {
    throw new Error('本週優惠資料格式錯誤');
  }
  const envelopeEnd = feed.ends ? Date.parse(feed.ends) : Infinity;
  if (!(envelopeEnd > now)) return [];
  const fixed = feed.pricing === 'fixed';
  if (fixed && (feed.rate !== 0 || !feed.ends)) return [];
  const seen = new Set<string>();
  const products: WeeklyOfferJson[] = fixed ? feed.fixedOffers ?? feed.products : feed.products;
  // Validate time boundaries on each raw row before normalization can lose them.
  return products.flatMap(raw => {
    const hasOwnEnd = Object.prototype.hasOwnProperty.call(raw, 'offer_ends_at');
    const end = hasOwnEnd ? raw.offer_ends_at : feed.ends;
    if (hasOwnEnd && (!fixed || typeof end !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(end) ||
      !(Date.parse(end) > now) || Date.parse(end) > envelopeEnd)) return [];
    return normalizeShopifyProducts({ products: [raw] }).flatMap(product => {
      if (!/^\d+$/.test(product.id) || !/^\d+$/.test(product.variantId) || seen.has(product.id) ||
          (!product.available && !(fixed && feed.fixedOffers)) || !product.imageUrl?.startsWith('https://') || product.price <= 0 ||
          !productMatchesCategory(product, 'all')) return [];
      seen.add(product.id);
      const estimate = feed.rate > 0 && feed.rate < 100
        ? '，約 NT$' + Math.round(product.price * (100 - feed.rate) / 100) + '／件' : '';
      const spec = product.variantTitle === 'Default Title' ? '' : product.variantTitle + '｜';
      if (!product.available) {
        return [{ ...product, websiteOnly: true, description: spec + '待到貨，暫不開放購買' }];
      }
      const preorder = raw.offer_preorder === true ? '預購｜累積採購、到貨統一出貨｜' : '';
      return [{ ...product, ...(fixed ? { fixedWeekly: true } : {}),
        ...(fixed && raw.offer_preorder === true ? { preorderWeekly: true } : {}),
        description: spec + preorder + (fixed ? '本週單包價，不併九折' : '官網' + feed.label + estimate) + weeklyUntil(end ?? '') }];
    });
  });
}

async function weeklyListing() {
  const response = await fetch(SHOP_ORIGIN + '/pages/weekly-deals?view=fm-week-feed', {
    headers: { Accept: 'text/html' }, cache: 'no-store', signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error('無法取得本週優惠');
  return weeklyProducts(await response.json());
}

const LAMBWOLF_BATCH_TAG = 'lambwolf-quote-20270102';

export function isLambwolfPreorderProduct(product: Pick<LineShopProduct, 'tags'>) {
  return product.tags.includes(LAMBWOLF_BATCH_TAG);
}

/** Apply only a verified current preorder offer for the exact published SKU.
 * The Shopify variant retains its regular price for the native expiry.
 * Unrelated campaigns and variants are unchanged. */
export function applyLambwolfWeeklyOffers(products: LineShopProduct[], offers: LineShopProduct[]) {
  return products.map(product => {
    if (!product.tags.includes(LAMBWOLF_BATCH_TAG) || !product.available) return product;
    const matches = offers.filter(offer => offer.fixedWeekly && offer.preorderWeekly && offer.available &&
      offer.id === product.id && offer.handle === product.handle && offer.variantId === product.variantId &&
      offer.price > 0 && offer.price <= product.price);
    if (matches.length !== 1) return product;
    const offer = matches[0];
    return { ...product, price: offer.price, fixedWeekly: true, preorderWeekly: true,
      description: offer.description,
      variants: product.variants?.map(v => v.id === offer.variantId ? { ...v, price: offer.price } : v) };
  });
}

async function synchronizeLambwolfOffers(products: LineShopProduct[]) {
  if (!products.some(product => product.tags.includes(LAMBWOLF_BATCH_TAG))) return products;
  // Do not show a potentially incorrect price if the promotion feed is unavailable.
  try {
    return applyLambwolfWeeklyOffers(products, await weeklyListing());
  } catch {
    return products.filter(product => !product.tags.includes(LAMBWOLF_BATCH_TAG));
  }
}

export async function listLineShopListing(
  category: LineShopListing,
  { forceRefresh = false } = {},
): Promise<LineShopProduct[]> {
  if (category === 'weekly') return weeklyListing();
  if (!isStoreListing(category)) return listLineShopProducts(category, { limit: Infinity, forceRefresh });

  if (Object.hasOwn(STORE_COLLECTIONS, category)) {
    const handle = STORE_COLLECTIONS[category as keyof typeof STORE_COLLECTIONS];
    const products = (await collectionProducts(handle))
      .filter(product => product.available && productMatchesCategory(product, 'all'));
    return synchronizeLambwolfOffers(products);
  }

  const handles = FEATURED_PRODUCTS[category as keyof typeof FEATURED_PRODUCTS];
  const featured = await Promise.allSettled(handles.map(async handle => {
    const product = await featuredProduct(handle);
    return normalizeShopifyProducts({ products: [{
      id: product.id,
      title: product.title,
      handle: product.handle,
      tags: product.tags,
      product_type: product.type,
      body_html: product.description,
      image: product.featured_image ? { src: new URL(product.featured_image, SHOP_ORIGIN).href } : null,
      variants: product.variants.filter(variant => variant.available)
        .map(variant => ({ ...variant, price: variant.price / 100 })),
    }] }).filter(item => productMatchesCategory(item, 'all'));
  }));
  const products = featured.flatMap(result => result.status === 'fulfilled' ? result.value : []);
  if (!products.length && featured.some(result => result.status === 'rejected')) {
    throw new Error('Shopify 主打商品暫時無法讀取');
  }
  if (category === 'christmas' || category === 'chicken') {
    // These dedicated listings must expose every available Shopify variant.
    return products.flatMap(product => (product.variants ?? []).flatMap(variant => {
      const selected = selectLineShopVariant(product, variant.id);
      return selected?.available
        ? [category === 'christmas' ? { ...selected, title: variant.title } : selected]
        : [];
    }));
  }
  return products;
}

export async function findLineShopProduct(
  variantId: string,
  category: LineShopListing = 'all',
  forceRefresh = false,
) {
  if (!/^\d+$/.test(variantId)) return undefined;
  const products = await listLineShopListing(category, { forceRefresh });
  return findLineShopProductInListing(variantId, category, products);
}

// Original checkout lookup against one already-read listing.
export function findLineShopProductInListing(
  variantId: string,
  category: LineShopListing,
  products: LineShopProduct[],
) {
  if (!/^\d+$/.test(variantId)) return undefined;
  const match = products.find(product => product.available && product.variantId === variantId);
  if (match || !['all', 'toys', 'lifestyle'].includes(category)) return match;
  const parent = products.find(product => product.available && isJolleyProduct(product) &&
    product.variants?.some(variant => variant.id === variantId && variant.available));
  if (!parent) return undefined;
  const selected = selectLineShopVariant(parent, variantId);
  return selected?.available ? selected : undefined;
}

export function isOrdinaryLineShopListing(category: LineShopListing) {
  return ['all', 'toys', 'lifestyle', 'treats', 'gifts', 'snacks', 'care'].includes(category);
}

export type LineShopDetailSnapshot = {
  product: LineShopProduct;
  candidates: LineShopProduct[];
  hasOtherSpecs: boolean;
};

export async function getLineShopProductDetailSnapshot(
  variantId: string,
  category: LineShopListing,
): Promise<LineShopDetailSnapshot | undefined> {
  if (!/^\d+$/.test(variantId)) return undefined;
  const products = await listLineShopListing(category, { forceRefresh: false });
  return lineShopDetailInListing(variantId, category, products);
}

export function lineShopDetailInListing(
  variantId: string,
  category: LineShopListing,
  products: LineShopProduct[],
): LineShopDetailSnapshot | undefined {
  const product = findLineShopProductInListing(variantId, category, products);
  if (!product) return undefined;
  const otherSpecs = isOrdinaryLineShopListing(category)
    ? (product.variants ?? []).filter(spec => spec.id !== product.variantId) : [];
  const candidates: LineShopProduct[] = [];
  const counts = new Map<string, number>();
  for (const spec of product.variants ?? []) counts.set(spec.id, (counts.get(spec.id) ?? 0) + 1);
  if (['all', 'toys', 'lifestyle'].includes(category) && isJolleyProduct(product)) {
    for (const spec of otherSpecs) {
      if (!spec.available || counts.get(spec.id) !== 1) continue;
      const selected = findLineShopProductInListing(spec.id, category, products);
      if (selected?.id === product.id && selected.variantId === spec.id &&
          selected.variantTitle === spec.title && selected.price === spec.price) candidates.push(selected);
    }
  }
  return { product, candidates, hasOtherSpecs: otherSpecs.length > 0 };
}

export type LineShopDetailOptions =
  | { kind: 'ready'; choices: LineShopProduct[]; hasOtherSpecs: boolean }
  | { kind: 'retry'; reason: 'changed' | 'unavailable' };

// Presentation-only. Keep the existing checkout gate and its final recheck.
export function uniqueLineShopDetailTierIds(tiers: { shopifyVariantId: string | null }[]) {
  const counts = new Map<string, number>();
  for (const { shopifyVariantId } of tiers) {
    if (shopifyVariantId) counts.set(shopifyVariantId, (counts.get(shopifyVariantId) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count === 1).map(([id]) => id));
}

export function resolveLineShopDetailOptions(
  snapshot: LineShopDetailSnapshot,
  readyIds: ReadonlySet<string>,
): LineShopDetailOptions {
  if (!readyIds.has(snapshot.product.variantId)) return { kind: 'retry', reason: 'changed' };
  const choices = snapshot.candidates.filter(candidate => readyIds.has(candidate.variantId));
  const otherCount = (snapshot.product.variants ?? []).filter(spec => spec.id !== snapshot.product.variantId).length;
  return { kind: 'ready', choices, hasOtherSpecs: snapshot.hasOtherSpecs && choices.length < otherCount };
}

// Classification is display-only, so a failed PIM request never changes
// availability, variant identity, pricing, discount or checkout validation.
export async function withLinePimSummaries(products: LineShopProduct[]): Promise<LineShopProduct[]> {
  const ids = products.map(p => canonicalPimNodeId(p.id, 'Product')).filter((id): id is string => !!id);
  const data = await readProductionPim(ids);
  return products.map(product => {
    const id = canonicalPimNodeId(product.id, 'Product');
    const pim = id && data.get(id);
    return pim ? { ...product, pimSummary: linePimSummary(pim.pim) } : product;
  });
}

// Search only the existing checkout-ready public listing supplied by the caller.
// This neither grants new checkout eligibility nor assigns a promotional category.
export type LineShopSearchLocation = { query: string; page: number };
export type LineShopSearchRequest =
  | { kind: 'prompt' | 'invalid' }
  | { kind: 'results'; location: LineShopSearchLocation; variantId?: string };

export const LINE_SHOP_SEARCH_PAGE_SIZE = 5;
const EXACT_VARIANT = /^\d{1,20}$/u;
const SEARCH_DATA_MAX = 300;

export function normalizeLineShopSearchQuery(raw: string): string | null {
  if (/[\u0000-\u001f\u007f-\u009f\ufffd]/u.test(raw)) return null;
  const query = raw.normalize('NFKC').trim();
  if (!query || [...query].length > 20) return null;
  try {
    const encoded = encodeURIComponent(query);
    const longest = 'jd=shop_search_product&variant=' + '9'.repeat(20) + '&query=' + encoded + '&page=9999';
    return longest.length <= SEARCH_DATA_MAX ? query : null;
  } catch { return null; }
}

export function parseLineShopSearch(raw: string): string | null {
  const match = raw.match(/^\s*找[ \u3000]+([^\r\n]+)$/u);
  return match ? normalizeLineShopSearchQuery(match[1]) : null;
}

export function lineShopSearchPage(raw: string | number | null | undefined): number {
  const str = String(raw ?? '');
  if (!/^\d+$/u.test(str)) return 1;
  return Math.max(1, Math.min(9999, Number(str)));
}

export function buildLineShopSearchData(location: LineShopSearchLocation, variantId?: string): string {
  const query = normalizeLineShopSearchQuery(location.query);
  if (!query || (variantId !== undefined && !EXACT_VARIANT.test(variantId))) return 'jd=shop_search';
  return 'jd=' + (variantId === undefined ? 'shop_search' : 'shop_search_product&variant=' + variantId)
    + '&query=' + encodeURIComponent(query) + '&page=' + lineShopSearchPage(location.page);
}

export function parseLineShopSearchRequest(data: string): LineShopSearchRequest {
  if (data.length > SEARCH_DATA_MAX || /[^\x20-\x7e]/u.test(data) || /%(?![0-9a-f]{2})/iu.test(data)) return { kind: 'invalid' };
  const params = new URLSearchParams(data);
  if (['jd', 'variant', 'query', 'page'].some(key => params.getAll(key).length > 1)) return { kind: 'invalid' };
  const action = params.get('jd');
  if (action !== 'shop_search' && action !== 'shop_search_product') return { kind: 'invalid' };
  if (action === 'shop_search' && !params.has('query') && !params.has('variant') && !params.has('page')) return { kind: 'prompt' };
  const query = normalizeLineShopSearchQuery(params.get('query') ?? '');
  const variantId = params.get('variant');
  if (!query || (action === 'shop_search_product' ? !variantId || !EXACT_VARIANT.test(variantId) : variantId !== null)) return { kind: 'invalid' };
  return { kind: 'results', location: { query, page: lineShopSearchPage(params.get('page')) }, ...(variantId ? { variantId } : {}) };
}

type SearchSession = { flow: string; step: string; recent: boolean; knownTime: boolean; knownStep: boolean };
type SearchResult =
  | { kind: 'prompt' | 'invalid' | 'blocked' | 'session_unavailable' }
  | { kind: 'catalog_unavailable'; location: LineShopSearchLocation }
  | { kind: 'list' | 'stale'; location: LineShopSearchLocation; products: LineShopProduct[] }
  | { kind: 'detail'; location: LineShopSearchLocation; product: LineShopProduct };

export async function resolveLineShopSearchPostback(
  request: LineShopSearchRequest,
  loadSession: () => Promise<SearchSession | null>,
  loadProducts: () => Promise<LineShopProduct[]>,
): Promise<SearchResult> {
  let session: SearchSession | null;
  try { session = await loadSession(); } catch { return { kind: 'session_unavailable' }; }
  if (session) {
    const knownFlow = ['register', 'jiba_unbox', 'shop'].includes(session.flow);
    if (!session.knownTime || !knownFlow || !session.knownStep
        || (session.recent && !(session.flow === 'shop' && session.step === 'CART'))) return { kind: 'blocked' };
  }
  if (request.kind !== 'results') return { kind: request.kind };
  let products: LineShopProduct[];
  try { products = filterLineShopSearch(await loadProducts(), request.location.query); }
  catch { return { kind: 'catalog_unavailable', location: request.location }; }
  const location = { ...request.location, page: Math.min(request.location.page, Math.max(1, Math.ceil(products.length / LINE_SHOP_SEARCH_PAGE_SIZE))) };
  if (request.variantId) {
    const product = products.find(p => p.variantId === request.variantId);
    return product ? { kind: 'detail', location, product } : { kind: 'stale', location, products };
  }
  return { kind: 'list', location, products };
}

export function filterLineShopSearch(products: LineShopProduct[], query: string): LineShopProduct[] {
  const terms = query.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return products.filter(product => {
    if (!product.available || product.websiteOnly || !EXACT_VARIANT.test(product.variantId)) return false;
    const haystack = [product.title, product.variantTitle, product.productType, ...product.tags].join(' ').normalize('NFKC').toLowerCase();
    return terms.every(term => haystack.includes(term));
  });
}

// Expand only already-public collection entries for display. An exact variant
// is LINE-purchasable only if the existing checkout-ready listing already
// includes it; this helper does not widen checkout eligibility.
export function specialCategoryBrowseProducts(
  category: 'group_buy' | 'gifts_custom',
  publicProducts: LineShopProduct[],
  checkoutReady: LineShopProduct[],
): LineShopProduct[] {
  const ready = new Map(checkoutReady.filter(p => p.available && !p.websiteOnly).map(p => [p.variantId, p]));
  const seen = new Set<string>();
  return publicProducts.flatMap(parent => {
    const inquiryOnly = category === 'gifts_custom' && (parent.tags.includes('fm-kind-custom') ||
      /客製|委託/.test(parent.productType));
    const variants = parent.variants?.length ? parent.variants.map(v => selectLineShopVariant(parent, v.id)) : [parent];
    return variants.flatMap(selected => {
      if (!selected?.available || selected.price <= 0 || !/^\d+$/.test(selected.variantId) || seen.has(selected.variantId)) return [];
      seen.add(selected.variantId);
      const verified = ready.get(selected.variantId);
      const safe = !inquiryOnly && verified?.id === selected.id && verified.price === selected.price;
      return [{ ...selected, websiteOnly: !safe, ...(inquiryOnly ? { inquiryOnly: true } : {}) }];
    });
  });
}
