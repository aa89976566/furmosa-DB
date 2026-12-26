import type { LineReplyMessage } from '@/lib/line/reply';
import { buildLineShopSearchData, CHRISTMAS_HANDLE, LINE_SHOP_SEARCH_PAGE_SIZE, lineShopSearchPage } from './shop-catalog';
import type { LineShopListing, LineShopProduct, LineShopSearchLocation } from './shop-catalog';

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

function productPostback(product: LineShopProduct, category: LineShopListing, action: 'shop_product' | 'shop_add') {
  const label = action === 'shop_add' ? '加入 LINE 購物車' : '看商品介紹';
  return {
    type: 'postback',
    label,
    data: `jd=${action}&variant=${encodeURIComponent(product.variantId)}&category=${category}`,
    displayText: `${label}：${product.title}${category === 'chicken' ? `｜${product.variantTitle}` : ''}`.slice(0, 120),
  };
}

function productBubble(product: LineShopProduct, category: LineShopListing, search?: LineShopSearchLocation) {
  const websitePath = category === 'weekly'
    ? '/pages/weekly-deals#deal-' + product.id
    : '/products/' + encodeURIComponent(product.handle) + '?variant=' + encodeURIComponent(product.variantId);
  const websiteLabel = product.inquiryOnly ? '看訂製說明' : product.available ? '到官網購買' : '查看到貨狀態';
  const productAction = product.websiteOnly
    ? websiteButton(category === 'weekly' && product.available ? '到官網享優惠' : websiteLabel, websitePath).action
    : search ? {
      type: 'postback', label: '看商品介紹', displayText: '看商品介紹',
      data: buildLineShopSearchData(search, product.variantId),
    } : productPostback(product, category, 'shop_product');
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
        ...(search || ['chicken', 'group_buy', 'gifts_custom'].includes(category) ? [{
          type: 'text', text: product.variantTitle, size: 'md', color: SITE_BLUE,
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
      contents: product.websiteOnly ? [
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
  const cards = visible.map(product => productBubble(product, category, options.search ? { query: options.search, page } : undefined));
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
): LineReplyMessage[] {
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
      type: 'box', layout: search || category === 'weekly' ? 'vertical' : 'horizontal', spacing: 'sm', paddingAll: '14px', paddingTop: '0px',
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
        ...(category === 'weekly' ? [websiteButton('查看優惠說明', '/pages/weekly-deals#deal-' + product.id)] : []),
      ],
    },
  };
  return [{
    type: 'flex', altText: `${product.title}｜商品介紹`, contents: bubble,
    quickReply: { items: [cartQuickReply(), ...shopCategoryQuickReplies()] },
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
