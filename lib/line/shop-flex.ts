import type { LineReplyMessage } from '@/lib/line/reply';
import type { LineShopCategory, LineShopProduct } from '@/lib/line/shop-catalog';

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

const CATEGORY_LABELS: Record<LineShopCategory, string> = {
  treats: '零食點心',
  toys: '玩具用品',
  gifts: '禮品選物',
  lifestyle: '生活用品',
  budget: 'NT$100 以下',
  all: '全部商品',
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

function categoryPostback(category: LineShopCategory, label: string) {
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

function categoryQuickReplies() {
  return [
    categoryPostback('treats', '零食'),
    categoryPostback('toys', '玩具'),
    categoryPostback('gifts', '禮品'),
    categoryPostback('lifestyle', '生活用品'),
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

function categoryButton(category: LineShopCategory, label: string) {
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

function collectionButton(label: string, handle: string) {
  return websiteButton(label, `/collections/${encodeURIComponent(handle)}`);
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
const SHOP_HOME_XMAS_IMAGE =
  'https://cdn.shopify.com/s/files/1/0989/6316/1465/files/E8_81_96_E8_AA_95_E5_93_80_E5_B1_85_E5_B7_A5_E4_BD_9C_E5_8D_80_E5_9F_9F-1-_E6_8B_B7_E8_B2_9D-10-600x600.jpg?v=1796224031';

function shopHomeLink(action: Record<string, unknown> & { label: string }, surface: string, chevron = false) {
  return {
    type: 'box', layout: 'horizontal', alignItems: 'center', spacing: 'sm',
    backgroundColor: surface, cornerRadius: '8px', paddingAll: '8px',
    minHeight: '36px', action,
    contents: [
      { type: 'text', text: action.label, size: 'sm', weight: 'bold', color: SHOP_HOME_INK, wrap: true },
      ...(chevron ? [{ type: 'text', text: '›', size: 'md', flex: 0, color: SHOP_HOME_INK }] : []),
    ],
  };
}

export function buildShopHomeMessages(): LineReplyMessage[] {
  const christmas = websiteButton('看禮盒', `/products/${encodeURIComponent('汪喵大盜-大盜聖誕派對禮')}`).action;
  const paper = '#FFFFFF';
  return [{
    type: 'flex',
    altText: '匠寵線上購物｜聖誕禮盒、優惠、日常選物',
    contents: {
      type: 'bubble', size: 'mega',
      styles: { body: { backgroundColor: paper }, footer: { backgroundColor: paper, separator: true, separatorColor: SITE_LINE } },
      body: {
        type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '14px',
        contents: [
          { type: 'text', text: '匠寵線上購物', size: 'lg', weight: 'bold', color: SHOP_HOME_INK },
          {
            type: 'box', layout: 'horizontal', backgroundColor: paper,
            cornerRadius: '10px', borderWidth: '1px', borderColor: SITE_LINE, action: christmas,
            contents: [
              {
                type: 'box', layout: 'vertical', justifyContent: 'center',
                paddingAll: '10px', spacing: 'xs', flex: 1,
                contents: [
                  { type: 'text', text: '聖誕禮盒', size: 'lg', weight: 'bold', color: SHOP_HOME_INK, wrap: true },
                  { type: 'text', text: '狗狗款・貓咪款', size: 'sm', color: SHOP_HOME_INK, wrap: true },
                  {
                    type: 'box', layout: 'vertical', backgroundColor: SHOP_HOME_YELLOW,
                    cornerRadius: '6px', paddingAll: '6px', margin: 'sm',
                    contents: [{ type: 'text', align: 'center', text: '看禮盒', size: 'sm', weight: 'bold', color: SHOP_HOME_INK, wrap: true }],
                  },
                ],
              },
              { type: 'image', url: SHOP_HOME_XMAS_IMAGE, size: 'full', aspectRatio: '1:1', aspectMode: 'fit', flex: 1 },
            ],
          },
          {
            type: 'box', layout: 'vertical', spacing: 'xs',
            contents: [
              { type: 'text', text: '優惠選購', size: 'md', weight: 'bold', color: SHOP_HOME_INK },
              shopButtonRow(
                shopHomeLink(shopPostbackButton('本週優惠', 'shop_weekly').action, paper),
                shopHomeLink(websiteButton('雞霸專區', '/products/chicken-fillet').action, paper),
              ),
              { type: 'separator', color: SITE_LINE },
              shopButtonRow(
                shopHomeLink(collectionButton('5 包 9 折', '零食任選-5-包-9-折').action, paper),
                shopHomeLink(categoryButton('budget', '百元以下').action, paper),
              ),
              { type: 'separator', color: SITE_LINE },
              shopHomeLink(collectionButton('團購專區', '團購優惠').action, paper, true),
            ],
          },
          {
            type: 'box', layout: 'vertical', spacing: 'xs',
            contents: [
              { type: 'text', text: '日常與送禮', size: 'md', weight: 'bold', color: SHOP_HOME_INK },
              shopHomeLink(collectionButton('寵物零食', '寵物零食與凍乾').action, paper, true),
              { type: 'separator', color: SITE_LINE },
              shopHomeLink(collectionButton('清潔與照顧', '寵物清潔與洗護').action, paper, true),
              { type: 'separator', color: SITE_LINE },
              shopHomeLink(collectionButton('送禮與訂製', '特殊與客製商品').action, paper, true),
            ],
          },
        ],
      },
      footer: {
        type: 'box', layout: 'vertical', spacing: 'xs', paddingAll: '8px',
        contents: [
          shopButtonRow(
            shopHomeLink(shopPostbackButton('購物車', 'shop_cart').action, paper),
            shopHomeLink(shopPostbackButton('繼續逛街', 'shop_category&category=all').action, paper),
          ),
          shopButtonRow(
            shopHomeLink(websiteButton('進入官網').action, paper),
            shopHomeLink(shopPostbackButton('聯繫客服', 'shop_support').action, paper),
          ),
        ],
      },
    },
  }];
}

export function buildShopWeeklyMessages(): LineReplyMessage[] {
  return [{
    type: 'flex',
    altText: '匠寵｜本週優惠',
    contents: {
      type: 'bubble', size: 'mega',
      body: {
        type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', backgroundColor: SITE_PAPER,
        contents: [
          { type: 'text', text: '本週優惠', size: 'lg', weight: 'bold', color: SITE_BLUE },
          websiteButton('三寶同行組合', '/products/bundle-06-04-2026'),
          websiteButton('毛孩海陸三鮮凍乾組', `/products/${encodeURIComponent('毛孩海陸三鮮凍乾組-各30g')}`),
        ],
      },
      footer: { type: 'box', layout: 'vertical', contents: shoppingNavigationRows(true) },
    },
  }];
}

function formatPrice(price: number) {
  return `NT$${Math.round(price).toLocaleString('zh-TW')}`;
}

function productBubble(product: LineShopProduct) {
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
          type: 'button', style: 'link', height: 'sm',
          action: {
            type: 'postback',
            label: '看商品介紹',
            data: `jd=shop_product&variant=${encodeURIComponent(product.variantId)}`,
            displayText: `想了解：${product.title}`,
          },
        },
        {
          type: 'text', text: product.title, size: 'md', color: BLUE,
          weight: 'bold', wrap: true, maxLines: 2,
        },
        {
          type: 'text', text: formatPrice(product.price), size: 'lg',
          color: BLUE, weight: 'bold',
        },
      ],
    },
    footer: {
      type: 'box', layout: 'vertical',
      contents: [
        {
          type: 'button', style: 'link', height: 'sm',
          action: {
            type: 'postback',
            label: '加入購物車',
            data: `jd=shop_add&variant=${encodeURIComponent(product.variantId)}`,
            displayText: `加入購物車：${product.title}`,
          },
        },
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
      action: {
        type: 'postback',
        data: `jd=shop_product&variant=${encodeURIComponent(product.variantId)}`,
      },
    };
  }
  return contents;
}

export function buildShopProductMessages(
  category: LineShopCategory,
  products: LineShopProduct[],
  options: { page?: number } = {},
): LineReplyMessage[] {
  const label = CATEGORY_LABELS[category];
  if (products.length === 0) {
    return [{
      type: 'flex',
      altText: `${label}目前沒有可顯示的商品`,
      contents: {
        type: 'bubble', size: 'kilo',
        styles: { body: { backgroundColor: PAPER }, footer: { backgroundColor: PAPER } },
        body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', contents: [
          { type: 'text', text: `${label}目前沒有可顯示的商品`, size: 'lg', color: BLUE, weight: 'bold', wrap: true },
          { type: 'text', text: '可以先看看其他分類。', size: 'sm', color: SITE_MUTED, wrap: true },
        ] },
        footer: { type: 'box', layout: 'vertical', paddingAll: '18px', paddingTop: '0px', contents: [
          { type: 'button', style: 'secondary', height: 'sm', action: homeAction() },
        ] },
      },
      quickReply: { items: categoryQuickReplies() },
    }];
  }
  const pageSize = 5;
  const maxPage = Math.max(1, Math.ceil(products.length / pageSize));
  const page = Math.min(maxPage, Math.max(1, Math.floor(options.page ?? 1)));
  const start = (page - 1) * pageSize;
  const visible = products.slice(start, start + pageSize);
  const hasMore = products.length > start + pageSize;
  const cards = visible.map(productBubble);
  cards.push({
    type: 'bubble', size: 'kilo',
    styles: { body: { backgroundColor: PAPER }, footer: { backgroundColor: PAPER } },
    body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', contents: [
      { type: 'text', text: hasMore ? `還有更多${label}` : '接下來要去哪裡？', size: 'lg', color: BLUE, weight: 'bold', wrap: true },
      { type: 'text', text: hasMore ? '繼續看，或先確認購物車。' : '購物車和其他分類都在這裡。', size: 'sm', color: '#5B6F86', wrap: true },
    ] },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', paddingTop: '0px', contents: [
      { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm', action: hasMore ? {
        type: 'postback', label: '看更多', data: `jd=shop_more&category=${category}&page=${page + 1}`, displayText: `看更多${label}`,
      } : cartAction() },
      { type: 'button', style: 'secondary', height: 'sm', action: hasMore ? cartAction() : homeAction() },
    ] },
  });
  return [{
    type: 'flex',
    altText: `匠寵線上購物｜${label}`,
    contents: { type: 'carousel', contents: cards },
    quickReply: {
      items: [
        cartQuickReply(),
        ...categoryQuickReplies(),
        {
          type: 'action',
          action: { type: 'postback', label: '回購物首頁', data: 'jd=shop_home', displayText: '回購物首頁' },
        },
      ],
    },
  }];
}

export function buildShopProductDetailMessages(product: LineShopProduct): LineReplyMessage[] {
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
      { type: 'text', text: product.productType || '匠寵選物', size: 'xs', color: SITE_MUTED, wrap: true },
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
      type: 'box', layout: 'horizontal', spacing: 'sm', paddingAll: '14px', paddingTop: '0px',
      contents: [
        {
          type: 'button', style: 'secondary', height: 'sm',
          action: cartAction(),
        },
        {
          type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm',
          action: {
            type: 'postback', label: '加入購物車',
            data: `jd=shop_add&variant=${encodeURIComponent(product.variantId)}`,
            displayText: `加入購物車：${product.title}`,
          },
        },
      ],
    },
  };
  return [{
    type: 'flex', altText: `${product.title}｜商品介紹`, contents: bubble,
    quickReply: { items: [cartQuickReply(), ...categoryQuickReplies()] },
  }];
}

export function buildShopFallbackMessages(category: LineShopCategory): LineReplyMessage[] {
  return [{
    type: 'flex',
    altText: `${CATEGORY_LABELS[category]}讀取失敗｜可以再試一次`,
    contents: {
      type: 'bubble', size: 'kilo',
      styles: { body: { backgroundColor: PAPER }, footer: { backgroundColor: PAPER } },
      body: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', contents: [
        { type: 'text', text: `${CATEGORY_LABELS[category]}剛剛讀取比較慢`, size: 'lg', color: BLUE, weight: 'bold', wrap: true },
        { type: 'text', text: '可以再試一次，或先看看其他分類。', size: 'sm', color: SITE_MUTED, wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', spacing: 'sm', paddingAll: '18px', paddingTop: '0px', contents: [
        { type: 'button', style: 'primary', color: SITE_BLUE, height: 'sm', action: {
          type: 'postback', label: '再試一次', data: `jd=shop_category&category=${category}`, displayText: `再看一次${CATEGORY_LABELS[category]}`,
        } },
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
      ...categoryQuickReplies(),
    ] },
  }];
}

export { CATEGORY_LABELS };
