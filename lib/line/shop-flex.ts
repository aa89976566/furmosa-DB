import type { LineReplyMessage } from '@/lib/line/reply';
import { buildLineShopSearchData, CHRISTMAS_HANDLE, LINE_SHOP_SEARCH_PAGE_SIZE, lineShopSearchPage, isOrdinaryLineShopListing } from './shop-catalog';
import { vendorDirectWebsitePath } from './vendor-direct';
import type { LineShopListing, LineShopProduct, LineShopSearchLocation, LineShopDetailOptions } from './shop-catalog';

const PAPER = '#FFF9EC';
const BLUE = '#123A70';
const SITE_PAPER = '#F8F6EF';
const SITE_SURFACE = '#FFFDF8';
const SITE_BLUE = '#203E54';
const SITE_MUTED = '#60717D';
const SITE_LINE = '#DEDBD5';
const SHOP_HERO_PATH = '/line/shop/bark-sniff-shopping-hero-v1.jpg';

function publicAssetUrl(path: string): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim() || '';
  const looksEphemeral =
    /vercel\.app$/i.test(configured) &&
    !/^https:\/\/furmosa-db\.vercel\.app\/?$/i.test(configured);
  const base = configured && !looksEphemeral ? configured : 'https://hq.furmosa.com';
  const clean = path.startsWith('/') ? path : `/${path}`;
  return `${base.replace(/\/$/, '')}${clean}`;
}

const CATEGORY_LABELS: Record<LineShopListing, string> = {
  treats: '零食點心',
  toys: '玩具用品',
  gifts: '禮品選物',
  lifestyle: '生活用品',
  budget: 'NT$100 以下',
  all: '全部商品',
  christmas: '聖誕禮盒',
  weekly: '本週優惠',
  chicken: '雞霸專區',
  five_pack: '5 包 9 折',
  group_buy: '團購專區',
  snacks: '寵物零食',
  care: '清潔與照顧',
  gifts_custom: '送禮與訂製',
};

export function buildLegacyShopHomeMessages(): LineReplyMessage[] {
  return [{
    type: 'flex',
    altText: '匠寵線上購物｜想找哪一種？',
    contents: {
      type: 'bubble',
      size: 'mega',
      styles: {
        hero: { backgroundColor: PAPER },
        body: { backgroundColor: PAPER },
      },
      hero: {
        type: 'image',
        url: publicAssetUrl(SHOP_HERO_PATH),
        size: 'full',
        aspectRatio: '20:13',
        aspectMode: 'cover',
        backgroundColor: PAPER,
      },
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        paddingAll: '18px',
        contents: [
          {
            type: 'text',
            text: '想找哪一種？',
            size: 'xl',
            weight: 'bold',
            color: BLUE,
          },
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'sm',
            contents: [
              {
                type: 'button', style: 'link', height: 'sm',
                action: { type: 'message', label: '零食', text: '逛零食' },
              },
              {
                type: 'button', style: 'link', height: 'sm',
                action: { type: 'message', label: '玩具', text: '逛玩具' },
              },
            ],
          },
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'sm',
            contents: [
              {
                type: 'button', style: 'link', height: 'sm',
                action: { type: 'message', label: '禮品', text: '逛禮品' },
              },
              {
                type: 'button', style: 'link', height: 'sm',
                action: { type: 'message', label: '生活用品', text: '逛生活用品' },
              },
            ],
          },
        ],
      },
    },
  }];
}

function categoryPostback(category: LineShopListing, label: string) {
  return {
    type: 'action' as const,
    action: {
      type: 'postback' as const,
      label,
      data: `jd=shop_category&category=${category}`,
      displayText: label,
    },
  };
}

export function shopCategoryQuickReplies() {
  return [
    categoryPostback('chicken', '雞霸專區'),
    categoryPostback('weekly', '本週優惠'),
    categoryPostback('group_buy', '團購專區'),
    categoryPostback('five_pack', '5 包 9 折'),
    { type: 'action' as const, action: { ...shopPostbackButton('找商品', 'shop_search').action, type: 'postback' as const } },
    categoryPostback('budget', '百元以下'),
    categoryPostback('snacks', '寵物零食'),
    categoryPostback('toys', '玩具用品'),
    categoryPostback('care', '清潔與照顧'),
    categoryPostback('gifts_custom', '送禮與訂製'),
    categoryPostback('all', '全部商品'),
  ];
}

function cartQuickReply() {
  return {
    type: 'action' as const,
    action: {
      type: 'postback' as const,
      label: '購物車',
      data: 'jd=shop_cart',
      displayText: '查看購物車',
    },
  };
}

function homeAction(label = '換個分類') {
  return {
    type: 'postback' as const,
    label,
    data: 'jd=shop_home',
    displayText: label,
  };
}

function cartAction(label = '查看購物車') {
  return { ...cartQuickReply().action, label };
}

function categoryButton(category: LineShopListing, label: string) {
  return {
    type: 'button' as const,
    style: 'secondary' as const,
    height: 'sm' as const,
    action: categoryPostback(category, label).action,
  };
}

const SHOP_WEBSITE = 'https://furmosa.com';

function shopPostbackButton(label: string, action: string, style = 'secondary') {
  return {
    type: 'button', style, height: 'sm',
    action: { type: 'postback', label, data: `jd=${action}`, displayText: label },
  };
}

function websiteButton(label: string, path = '', style = 'secondary') {
  return {
    type: 'button', style, height: 'sm',
    ...(style === 'primary' ? { color: '#B25624' } : {}),
    action: { type: 'uri', label, uri: SHOP_WEBSITE + path },
  };
}

function shopButtonRow(...contents: Array<Record<string, unknown>>) {
  return { type: 'box', layout: 'horizontal', spacing: 'sm', contents };
}

export function shoppingNavigationRows(fromShopHome = false) {
  return [
    shopButtonRow(
      shopPostbackButton('購物車', 'shop_cart', 'link'),
      shopPostbackButton('繼續逛街', fromShopHome ? 'shop_category&category=all' : 'shop_browse', 'link'),
    ),
    shopButtonRow(
      websiteButton('進入官網', '', 'link'),
      shopPostbackButton('聯繫客服', 'shop_support', 'link'),
    ),
  ];
}

const SHOP_HOME_INK = '#222019';
const SHOP_HOME_YELLOW = '#FFD54A';
function shopHomeButton(action: Record<string, unknown> & { label: string }, treatment: 'outline' | 'primary' | 'link' = 'outline') {
  return {
    type: 'box', layout: 'vertical', justifyContent: 'center',
    backgroundColor: treatment === 'primary' ? SHOP_HOME_YELLOW : '#FFFFFF',
    ...(treatment === 'outline' ? { borderWidth: '1px', borderColor: SITE_LINE } : {}),
    cornerRadius: '8px', paddingAll: '8px', height: '40px', action,
    contents: [{ type: 'text', text: action.label, size: 'sm', weight: 'bold', align: 'center', color: SHOP_HOME_INK, wrap: true }],
  };
}

export function buildShopHomeMessages(_showGroupBuy = true): LineReplyMessage[] {
  return [{
    type: 'flex',
    altText: '匠寵線上購物｜雞霸、優惠、團購、送禮',
    contents: {
      type: 'bubble', size: 'mega',
      styles: { body: { backgroundColor: '#FFFFFF' }, footer: { backgroundColor: '#FFFFFF', separator: true, separatorColor: SITE_LINE } },
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '14px',
        contents: [
          { type: 'text', text: '匠寵線上購物', size: 'lg', weight: 'bold', color: SHOP_HOME_INK },
          shopHomeButton(categoryButton('chicken', '雞霸專區').action, 'primary'),
          shopButtonRow(
            shopHomeButton(shopPostbackButton('本週優惠', 'shop_weekly').action),
            shopHomeButton(categoryButton('group_buy', '團購專區').action),
          ),
          shopButtonRow(
            shopHomeButton(categoryButton('five_pack', '5 包 9 折').action),
            shopHomeButton(categoryButton('budget', '百元以下').action),
          ),
          shopButtonRow(
            shopHomeButton(shopPostbackButton('找商品', 'shop_search').action),
            shopHomeButton(categoryButton('snacks', '寵物零食').action),
          ),
          shopButtonRow(
            shopHomeButton(categoryButton('care', '清潔與照顧').action),
            shopHomeButton(categoryButton('gifts_custom', '送禮與訂製').action),
          ),
          shopHomeButton(websiteButton('新品上架', '/collections/new-arrivals').action),
          shopButtonRow(
            shopHomeButton(websiteButton('公益選物', '/collections/charity-selection').action),
            shopHomeButton(categoryButton('christmas', '聖誕禮盒').action),
          ),
          shopButtonRow(
            shopHomeButton(categoryButton('toys', '玩具用品').action),
            shopHomeButton(categoryButton('all', '全部商品').action),
          ),
        ],
      },
      footer: {
        type: 'box', layout: 'vertical', paddingAll: '6px',
        contents: [
          shopButtonRow(
            shopHomeButton(shopPostbackButton('購物車', 'shop_cart').action, 'link'),
            shopHomeButton(shopPostbackButton('找商品', 'shop_search').action, 'link'),
          ),
          shopButtonRow(
            shopHomeButton(websiteButton('進入官網').action, 'link'),
            shopHomeButton(shopPostbackButton('聯繫客服', 'shop_support').action, 'link'),
          ),
        ],
      },
    },
    quickReply: { items: [cartQuickReply(), ...shopCategoryQuickReplies()] },
  }];
}

function formatPrice(price: number) {
  return `NT$${Math.round(price).toLocaleString('zh-TW')}`;
}

type ShopDetailNavigation = { page?: number; unknownCategory?: boolean };

// Navigation only. Keep the existing ordinary-listing eligibility gate separate.
function isShopCategoryReturnListing(category: LineShopListing): boolean {
  return ['all', 'toys', 'lifestyle', 'treats', 'gifts', 'snacks', 'care', 'budget'].includes(category);
}

function detailReturnPage(page?: number): number | undefined {
  return page !== undefined && Number.isInteger(page) && page >= 2 && page <= 9999 ? page : undefined;
}

export function parseShopDetailReturnPage(params: URLSearchParams): number | undefined {
  const values = params.getAll('page');
  if (values.length !== 1) return undefined;
  const value = values[0]!;
  // Match the entire value; JavaScript's $ can also match before a final newline.
  if (/^[1-9][0-9]{0,3}$/u.exec(value)?.[0] !== value) return undefined;
  return detailReturnPage(Number(value));
}

function shopDetailPostbackData(encodedVariantId: string, category: LineShopListing, navigation?: ShopDetailNavigation): string {
  const base = `jd=shop_product&variant=${encodedVariantId}`;
  if (!isShopCategoryReturnListing(category)) return `${base}&category=${category}`;
  // The existing handler falls back to all. Omit the unvalidated original
  // category so retries and variant switches keep the shopping-home return.
  if (navigation?.unknownCategory) return base;
  const page = detailReturnPage(navigation?.page);
  return `${base}&category=${category}${page === undefined ? '' : `&page=${page}`}`;
}

function shopDetailReturnAction(category: LineShopListing, navigation?: ShopDetailNavigation) {
  if (!isShopCategoryReturnListing(category)) return categoryPostback(category, '回商品分類').action;
  if (navigation?.unknownCategory) return homeAction('購物首頁');
  const label = category === 'all' ? '回全部商品' : '回分類列表';
  return {
    type: 'postback' as const,
    label,
    data: `jd=shop_more&category=${category}&page=${detailReturnPage(navigation?.page) ?? 1}`,
    displayText: label,
  };
}

function productPostback(product: LineShopProduct, category: LineShopListing, action: 'shop_product' | 'shop_add', navigation?: ShopDetailNavigation) {
  const label = action === 'shop_add' ? '加入 LINE 購物車' : '看商品介紹';
  return {
    type: 'postback',
    label,
    data: action === 'shop_product'
      ? shopDetailPostbackData(encodeURIComponent(product.variantId), category, navigation)
      : `jd=${action}&variant=${encodeURIComponent(product.variantId)}&category=${category}`,
    displayText: `${label}：${product.title}${category === 'chicken' ? `｜${product.variantTitle}` : ''}`.slice(0, 120),
  };
}

function productBubble(product: LineShopProduct, category: LineShopListing, search?: LineShopSearchLocation, navigation?: ShopDetailNavigation) {
  const directPath = vendorDirectWebsitePath(product.variantId);
  const websitePath = directPath ?? (category === 'weekly'
    ? '/pages/weekly-deals#deal-' + product.id
    : '/products/' + encodeURIComponent(product.handle) + '?variant=' + encodeURIComponent(product.variantId));
  const websiteLabel = directPath ? '到官網結帳' : product.inquiryOnly ? '看訂製說明' : product.available ? '到官網購買' : '查看到貨狀態';
  const showSpecs = !directPath && !search && isOrdinaryLineShopListing(category) &&
    (product.variants?.length ?? 0) > 1;
  const productAction = directPath || product.websiteOnly
    ? websiteButton(!directPath && category === 'weekly' && product.available ? '到官網享優惠' : websiteLabel, websitePath).action
    : search ? {
      type: 'postback', label: '看商品介紹', displayText: '看商品介紹',
      data: buildLineShopSearchData(search, product.variantId),
    } : showSpecs
      ? { ...productPostback(product, category, 'shop_product', navigation), label: '看規格', displayText: '看規格' }
      : productPostback(product, category, 'shop_product', navigation);
  const contents: Record<string, unknown> = {
    type: 'bubble',
    size: 'kilo',
    styles: {
      body: { backgroundColor: PAPER },
      footer: { backgroundColor: PAPER },
    },
    body: {
      type: 'box', layout: 'vertical', spacing: 'sm',
      contents: [
        {
          type: 'text', text: product.title, size: 'md', color: BLUE,
          weight: 'bold', wrap: true, maxLines: 2,
        },
        ...(directPath || search || showSpecs || ['chicken', 'group_buy', 'gifts_custom'].includes(category) ? [{
          type: 'text', text: showSpecs ? '目前規格：' + product.variantTitle : product.variantTitle, size: 'md', color: SITE_BLUE,
          weight: 'bold', wrap: true,
        }] : []),
        ...(product.pimSummary ? [{
          type: 'text', text: product.pimSummary, size: 'xs', color: SITE_MUTED, wrap: true, maxLines: 2,
        }] : []),
        ...(product.description ? [{
          type: 'text', text: product.description, size: 'sm', color: SITE_MUTED, wrap: true, maxLines: 3,
        }] : []),
        {
          type: 'text', text: (product.inquiryOnly ? '參考費用 ' : category === 'weekly' ? '單包 ' : '') + formatPrice(product.price), size: 'lg',
          color: BLUE, weight: 'bold',
        },
        ...(product.websiteOnly && category !== 'weekly' && category !== 'budget' ? [{ type: 'text', text: product.inquiryOnly ? '需先確認委託，不直接結帳。' : '此規格請至官網選購。', size: 'xs', color: SITE_MUTED, wrap: true }] : []),
      ],
    },
    footer: {
      type: 'box', layout: 'vertical',
      contents: directPath || product.websiteOnly ? [
        websiteButton(websiteLabel, websitePath, 'primary'),
        ...(product.inquiryOnly ? [shopPostbackButton('聯繫客服', 'shop_support', 'secondary')] : []),
      ] : search ? [
        { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm', action: productAction },
      ] : category === 'weekly' ? [
        { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm',
          action: productPostback(product, category, 'shop_add') },
        websiteButton('查看優惠說明', '/pages/weekly-deals#deal-' + product.id, 'link'),
      ] : [
        { type: 'button', style: 'link', height: 'sm', action: productAction },
        { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm',
          action: productPostback(product, category, 'shop_add') },
      ],
    },
  };
  if (product.imageUrl) {
    contents.hero = {
      type: 'image',
      url: product.imageUrl,
      size: 'full',
      aspectRatio: '1:1',
      aspectMode: 'cover',
      action: productAction,
    };
  }
  return contents;
}

function giftWebsiteButtons(category: LineShopListing) {
  if (category === 'group_buy' || category === 'gifts_custom') {
    const handle = category === 'group_buy' ? '團購優惠' : '特殊與客製商品';
    return [websiteButton('到官網查看', `/collections/${encodeURIComponent(handle)}`, 'link'),
      shopPostbackButton('聯繫客服', 'shop_support', 'link')];
  }
  if (category === 'weekly') return [websiteButton('官網本週優惠', '/pages/weekly-deals', 'link')];
  return category === 'christmas'
    ? [websiteButton('到官網看聖誕禮盒', `/products/${CHRISTMAS_HANDLE}`, 'link')]
    : [];
}

export function buildShopProductMessages(
  category: LineShopListing,
  products: LineShopProduct[],
  options: { page?: number; publicProductsAvailable?: boolean; search?: string } = {},
): LineReplyMessage[] {
  const label = options.search ? '搜尋「' + options.search + '」' : CATEGORY_LABELS[category];
  const special = category === 'group_buy' || category === 'gifts_custom';
  const emptyTitle = options.search ? 'LINE 可購商品中找不到符合的商品' : special && options.publicProductsAvailable === false ? `${label}目前沒有公開可售商品` : `${label}目前沒有可在 LINE 購買的商品`;
  if (products.length === 0) {
    return [{
      type: 'flex',
      altText: emptyTitle,
      contents: {
        type: 'bubble', size: 'kilo',
        styles: { body: { backgroundColor: PAPER }, footer: { backgroundColor: PAPER } },
        body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', contents: [
          { type: 'text', text: emptyTitle, size: 'lg', color: BLUE, weight: 'bold', wrap: true },
          { type: 'text', text: options.search ? '「' + options.search + '」沒有符合的商品，請換個關鍵字。' : special ? '可到官網查看或聯繫客服。' : '可以先看看其他分類。', size: 'sm', color: SITE_MUTED, wrap: true },
        ] },
        footer: { type: 'box', layout: 'vertical', paddingAll: '18px', paddingTop: '0px', contents: [
          ...(options.search ? [
            shopPostbackButton('瀏覽全部商品', 'shop_category&category=all'),
            shopPostbackButton('團購專區', 'shop_category&category=group_buy'),
            shopPostbackButton('聯繫客服', 'shop_support', 'link'),
          ] : giftWebsiteButtons(category)),
          { type: 'button', style: 'secondary', height: 'sm', action: homeAction() },
        ] },
      },
      quickReply: { items: [cartQuickReply(), ...shopCategoryQuickReplies()] },
    }];
  }
  const pageSize = LINE_SHOP_SEARCH_PAGE_SIZE;
  const maxPage = Math.max(1, Math.ceil(products.length / pageSize));
  const page = Math.min(maxPage, Math.max(1, options.search ? lineShopSearchPage(options.page) : Math.floor(options.page ?? 1)));
  const start = (page - 1) * pageSize;
  const visible = products.slice(start, start + pageSize);
  const hasMore = products.length > start + pageSize;
  const cards = visible.map(product => productBubble(product, category, options.search ? { query: options.search, page } : undefined,
    !options.search && isShopCategoryReturnListing(category) ? { page } : undefined));
  const pageAction = (target: number) => options.search
    ? buildLineShopSearchData({ query: options.search, page: target })
    : `jd=shop_more&category=${category}&page=${target}`;
  cards.push({
    type: 'bubble', size: 'kilo',
    styles: { body: { backgroundColor: PAPER }, footer: { backgroundColor: PAPER } },
    body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', contents: [
      { type: 'text', text: options.search ? `${label}｜${page}/${maxPage}` : hasMore ? `還有更多${label}` : '接下來要去哪裡？', size: 'lg', color: BLUE, weight: 'bold', wrap: true },
      { type: 'text', text: hasMore ? '繼續看，或先確認購物車。' : '購物車和其他分類都在這裡。', size: 'sm', color: '#5B6F86', wrap: true },
    ] },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', paddingTop: '0px', contents: [
      { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm', action: hasMore ? {
        type: 'postback', label: '看更多', data: pageAction(page + 1), displayText: `看更多${label}`,
      } : cartAction() },
      ...(page > 1 ? [shopPostbackButton('上一頁', pageAction(page - 1).slice(3), 'link')] : []),
      ...giftWebsiteButtons(category),
      { type: 'button', style: 'secondary', height: 'sm', action: hasMore ? cartAction() : homeAction() },
    ] },
  });
  return [
    ...(category === 'five_pack' ? [{ type: 'text' as const, text: '任選滿 5 包會在 LINE 購物車自動套用 9 折。' }] : []),
    { type: 'flex',
    altText: `匠寵線上購物｜${label}`,
    contents: { type: 'carousel', contents: cards },
    quickReply: {
      items: [
        cartQuickReply(),
        ...shopCategoryQuickReplies(),
        {
          type: 'action',
          action: { type: 'postback', label: '回購物首頁', data: 'jd=shop_home', displayText: '回購物首頁' },
        },
      ],
    },
  }];
}

export function buildShopProductDetailMessages(
  product: LineShopProduct,
  category: LineShopListing = 'all',
  search?: LineShopSearchLocation,
  options?: LineShopDetailOptions,
  navigation?: ShopDetailNavigation,
): LineReplyMessage[] {
  const categoryReturn = !search && isShopCategoryReturnListing(category);
  const description = product.description || '這項商品的完整介紹正在整理中；價格與規格以目前卡片顯示為準。';
  const summaryContents: Record<string, unknown>[] = [];
  if (product.imageUrl) {
    summaryContents.push({
      type: 'image',
      url: product.imageUrl,
      size: 'full',
      aspectRatio: '1:1',
      aspectMode: 'cover',
      backgroundColor: SITE_PAPER,
      flex: 2,
    });
  }
  summaryContents.push({
    type: 'box',
    layout: 'vertical',
    spacing: 'sm',
    paddingAll: '16px',
    flex: 3,
    contents: [
      { type: 'text', text: product.pimSummary || product.productType || '匠寵選物', size: 'xs', color: SITE_MUTED, wrap: true },
      { type: 'text', text: product.title, size: 'lg', color: SITE_BLUE, weight: 'bold', wrap: true, maxLines: 2 },
      { type: 'text', text: formatPrice(product.price), size: 'xl', color: SITE_BLUE, weight: 'bold' },
    ],
  });
  const bubble: Record<string, unknown> = {
    type: 'bubble',
    size: 'mega',
    styles: {
      body: { backgroundColor: SITE_PAPER },
      footer: { backgroundColor: SITE_PAPER },
    },
    body: {
      type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '14px',
      contents: [
        {
          type: 'box',
          layout: 'horizontal',
          backgroundColor: SITE_SURFACE,
          cornerRadius: '18px',
          contents: summaryContents,
        },
        {
          type: 'box',
          layout: 'vertical',
          spacing: 'sm',
          paddingAll: '16px',
          backgroundColor: SITE_SURFACE,
          cornerRadius: '18px',
          contents: [
            { type: 'text', text: '商品介紹', size: 'xs', color: SITE_MUTED },
            { type: 'text', text: description, size: 'sm', color: SITE_BLUE, wrap: true, maxLines: 5 },
            { type: 'separator', color: SITE_LINE, margin: 'md' },
            {
              type: 'box', layout: 'horizontal', alignItems: 'center',
              contents: [
                { type: 'text', text: '規格', size: 'xs', color: SITE_MUTED, flex: 0 },
                { type: 'text', text: product.variantTitle, size: 'sm', color: SITE_BLUE, weight: 'bold', align: 'end', wrap: true },
              ],
            },
          ],
        },
      ],
    },
    footer: {
      type: 'box', layout: search || category === 'weekly' || categoryReturn ? 'vertical' : 'horizontal', spacing: 'sm', paddingAll: '14px', paddingTop: '0px',
      contents: search ? [
        { type: 'text', text: '加入購物車請到下一頁', color: SITE_MUTED, size: 'sm', wrap: true },
        { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm', action: {
          ...productPostback(product, 'all', 'shop_product'), label: '前往一般商品頁', displayText: '前往一般商品頁',
        } },
        shopPostbackButton('回搜尋結果', buildLineShopSearchData(search).slice(3), 'secondary'),
      ] : [
        {
          type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm',
          action: productPostback(product, category, 'shop_add'),
        },
        {
          type: 'button', style: 'secondary', height: 'sm',
          action: cartAction(),
        },
        ...(categoryReturn ? [{ type: 'button', style: 'secondary', height: 'sm', action: shopDetailReturnAction(category, navigation) }] : []),
        ...(category === 'weekly' ? [websiteButton('查看優惠說明', '/pages/weekly-deals#deal-' + product.id)] : []),
      ],
    },
  };
  const primary = {
    type: 'flex' as const, altText: `${product.title}｜商品介紹`, contents: bubble,
    quickReply: { items: [cartQuickReply(), ...shopCategoryQuickReplies()] },
  };
  if (search || !options || !isOrdinaryLineShopListing(category) ||
      (product.variants?.length ?? 0) <= 1) return [primary];
  const cards = [bubble];
  if (options.kind === 'ready') {
    for (const choice of options.choices) {
      cards.push({
        type: 'bubble', size: 'mega',
        styles: { body: { backgroundColor: SITE_PAPER }, footer: { backgroundColor: SITE_PAPER } },
        body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '16px', contents: [
          { type: 'text', text: '其他 LINE 可選規格', size: 'xs', color: SITE_MUTED },
          { type: 'text', text: choice.variantTitle, size: 'lg', weight: 'bold', color: SITE_BLUE, wrap: true },
          { type: 'text', text: formatPrice(choice.price), size: 'xl', weight: 'bold', color: SITE_BLUE },
        ] },
        footer: { type: 'box', layout: 'vertical', contents: [
          { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm', action: {
            ...productPostback(choice, category, 'shop_product', navigation), label: '看此規格', displayText: '看此規格',
          } },
        ] },
      });
    }
    if (options.hasOtherSpecs) cards.push(detailNoticeBubble(product, category, '其他規格目前無法在 LINE 購買', false, navigation));
  } else {
    cards.push(detailNoticeBubble(product, category, options.reason === 'changed'
      ? '規格狀態可能剛有變動，加入時會再次確認。' : '其他規格暫時無法載入，請稍後重試。', true, navigation));
  }
  if (cards.length === 1) return [primary];
  const carousel = { type: 'carousel', contents: cards };
  if (safeDetailCarousel(carousel)) return [{ ...primary, contents: carousel }];
  // Do not silently truncate the selection list.
  console.warn('[line/shop] detail_options_payload_limit');
  const fallback = { type: 'carousel', contents: [bubble, detailNoticeBubble(product, category, '規格較多，請至官網查看', false, navigation)] };
  if (safeDetailCarousel(fallback)) return [{ ...primary, contents: fallback }];
  return [{
    type: 'text', text: '商品規格較多，請至官網查看或聯繫客服。',
    quickReply: { items: [
      { type: 'action', action: { type: 'uri', label: '到官網查看', uri: SHOP_WEBSITE + '/products/' + encodeURIComponent(product.handle) } },
      { type: 'action' as const, action: shopDetailReturnAction(category, navigation) },
      { type: 'action', action: { type: 'postback', label: '聯繫客服', data: 'jd=shop_support', displayText: '聯繫客服' } },
    ] },
  }];
}

function detailNoticeBubble(product: LineShopProduct, category: LineShopListing, text: string, retry: boolean, navigation?: ShopDetailNavigation) {
  return {
    type: 'bubble', size: 'mega',
    body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '16px', contents: [
      { type: 'text', text, size: 'md', weight: 'bold', color: SITE_BLUE, wrap: true },
    ] },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [
      ...(retry ? [{ type: 'button', style: 'secondary', height: 'sm', action: {
        ...productPostback(product, category, 'shop_product', navigation), label: '重試規格', displayText: '重試規格',
      } }] : [websiteButton('到官網查看', '/products/' + encodeURIComponent(product.handle))]),
      shopPostbackButton('聯繫客服', 'shop_support', 'link'),
    ] },
  };
}

function safeDetailCarousel(carousel: { contents: Record<string, unknown>[] }) {
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
  function safeActions(value: unknown): boolean {
    if (Array.isArray(value)) return value.every(safeActions);
    if (!value || typeof value !== 'object') return true;
    const record = value as Record<string, unknown>;
    if (record.type === 'postback' && (
      typeof record.data !== 'string' || Buffer.byteLength(record.data, 'utf8') > 300 ||
      typeof record.label !== 'string' || [...record.label].length > 20
    )) return false;
    return Object.values(record).every(safeActions);
  }
  return carousel.contents.length <= 12 && bytes(carousel) <= 50_000 &&
    carousel.contents.every(card => bytes(card) <= 30_000 && safeActions(card));
}

export function buildShopDetailFailureMessages(category: LineShopListing, variantId: string, retry: boolean, navigation?: ShopDetailNavigation): LineReplyMessage[] {
  return [{
    type: 'text', text: retry ? '商品規格暫時無法確認，請稍後重試。' : '此規格已不在目前可選購的商品清單中。',
    quickReply: { items: [
      ...(retry && /^\d{1,20}$/u.test(variantId) ? [{
        type: 'action' as const, action: { type: 'postback' as const, label: '重試商品', data: shopDetailPostbackData(variantId, category, navigation), displayText: '重試商品' },
      }] : []),
      { type: 'action' as const, action: shopDetailReturnAction(category, navigation) },
      { type: 'action', action: { type: 'postback', label: '聯繫客服', data: 'jd=shop_support', displayText: '聯繫客服' } },
    ] },
  }];
}

export function buildShopSearchFailureMessages(location: LineShopSearchLocation): LineReplyMessage[] {
  return [{
    type: 'text', text: '搜尋暫時無法讀取，請稍後重試原關鍵字。',
    quickReply: { items: [
      { type: 'action', action: { type: 'postback', label: '重試搜尋', data: buildLineShopSearchData(location), displayText: '重試搜尋' } },
    ] },
  }];
}

export function buildShopFallbackMessages(category: LineShopListing): LineReplyMessage[] {
  return [{
    type: 'flex',
    altText: `${CATEGORY_LABELS[category]}讀取失敗｜可以再試一次`,
    contents: {
      type: 'bubble', size: 'kilo',
      styles: { body: { backgroundColor: PAPER }, footer: { backgroundColor: PAPER } },
      body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', contents: [
        { type: 'text', text: `${CATEGORY_LABELS[category]}剛剛讀取比較慢`, size: 'lg', color: BLUE, weight: 'bold', wrap: true },
        { type: 'text', text: category === 'christmas' ? '可直接到官網選購紅盒或綠盒。' : '可以再試一次，或先看看其他分類。', size: 'sm', color: SITE_MUTED, wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', paddingTop: '0px', contents: [
        { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm', action: {
          type: 'postback', label: '再試一次', data: `jd=shop_category&category=${category}`, displayText: `再看一次${CATEGORY_LABELS[category]}`,
        } },
        ...giftWebsiteButtons(category),
        { type: 'button', style: 'secondary', height: 'sm', action: homeAction() },
      ] },
    },
    quickReply: { items: [
      {
        type: 'action',
        action: {
          type: 'postback', label: '再試一次',
          data: `jd=shop_category&category=${category}`,
          displayText: `再看一次${CATEGORY_LABELS[category]}`,
        },
      },
      ...shopCategoryQuickReplies(),
    ] },
  }];
}

export { CATEGORY_LABELS };
