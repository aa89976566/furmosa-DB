import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  findLineShopProduct,
  getCartUrl,
  getProductUrl,
  normalizeShopifyProducts,
  productMatchesCategory,
} from '../shop-catalog';

const products = normalizeShopifyProducts({
  products: [
    {
      id: 1,
      title: '牛肉凍乾',
      handle: 'beef-freeze-dried',
      product_type: '寵物零食',
      tags: ['凍乾'],
      images: [{ src: 'https://cdn.example.com/beef.jpg' }],
      variants: [
        { id: 10, title: '50g', price: '199.00', available: false },
        { id: 11, title: '100g', price: '359.00', available: true },
      ],
    },
    {
      id: 2,
      title: '拉扯繩',
      handle: 'rope-toy',
      product_type: '寵物玩具',
      tags: ['互動玩具'],
      variants: [{ id: 20, title: 'Default Title', price: '299', available: true }],
    },
  ],
});

describe('LINE shop catalog', () => {
  it('normalizes products and chooses the first available variant', () => {
    assert.equal(products.length, 2);
    assert.equal(products[0]?.variantId, '11');
    assert.equal(products[0]?.price, 359);
    assert.equal(products[0]?.imageUrl, 'https://cdn.example.com/beef.jpg');
    assert.deepEqual(products[0]?.variants, [
      { id: '10', title: '50g', price: 199, available: false },
      { id: '11', title: '100g', price: 359, available: true },
    ]);
  });

  it('can select every Shopify variant without duplicating product cards', async () => {
    const { selectLineShopVariant } = await import('../shop-catalog');
    const selected = selectLineShopVariant(products[0]!, '10');
    assert.equal(selected?.variantId, '10');
    assert.equal(selected?.variantTitle, '50g');
    assert.equal(selected?.price, 199);
    assert.equal(selected?.available, false);
  });

  it('resolves a featured product at its storefront price and rejects sold-out variants', async (t) => {
    const fetchListing = t.mock.method(globalThis, 'fetch', async (_url: string) => Response.json({
      id: 1, title: '雞霸', handle: 'chicken-fillet', type: '寵物零食',
      description: '<p>雞胸肉製成</p>', tags: [],
      featured_image: '//cdn.example.com/chicken.jpg',
      variants: [
        { id: 11, title: '50g', price: 16500, available: false },
        { id: 12, title: '100g', price: 30000, available: true },
      ],
    }));

    assert.equal(await findLineShopProduct('11', 'chicken'), undefined);
    const item = await findLineShopProduct('12', 'chicken', true);
    assert.equal(item?.price, 300);
    assert.equal(item?.imageUrl, 'https://cdn.example.com/chicken.jpg');
    assert.equal(item?.description, '雞胸肉製成');
    assert.equal(fetchListing.mock.calls.length, 2);
    assert.equal(fetchListing.mock.calls[0]?.arguments[0], 'https://furmosa.com/products/chicken-fillet.js');
  });

  it('classifies products without changing Shopify data', () => {
    assert.equal(productMatchesCategory(products[0]!, 'treats'), true);
    assert.equal(productMatchesCategory(products[0]!, 'toys'), false);
    assert.equal(productMatchesCategory(products[1]!, 'toys'), true);
  });

  it('does not misclassify a food-hiding toy as food', () => {
    const toy = { ...products[1]!, title: '藏食益智玩具', tags: ['藏食'] };
    assert.equal(productMatchesCategory(toy, 'treats'), false);
    assert.equal(productMatchesCategory(toy, 'toys'), true);
  });

  it('shows gifts but excludes booking services from shopping', () => {
    const gift = {
      ...products[1]!,
      title: '雞霸吊飾',
      productType: '手作黏土吊飾',
      tags: ['禮品', '鑰匙圈'],
    };
    const booking = {
      ...products[1]!,
      title: '動物溝通預約',
      productType: '預約服務',
      tags: ['動物溝通'],
    };
    assert.equal(productMatchesCategory(gift, 'gifts'), true);
    assert.equal(productMatchesCategory(gift, 'all'), true);
    assert.equal(productMatchesCategory(booking, 'gifts'), false);
    assert.equal(productMatchesCategory(booking, 'all'), false);
  });

  it('keeps生活用品 separate from toys and treats', () => {
    const brush = {
      ...products[1]!,
      title: 'KONG ZOOM GROOM 除毛按摩刷',
      productType: 'Pet Grooming Tools',
      tags: ['洗澡用品', '美容清潔'],
    };
    assert.equal(productMatchesCategory(brush, 'lifestyle'), true);
    assert.equal(productMatchesCategory(brush, 'toys'), false);
    assert.equal(productMatchesCategory(brush, 'treats'), false);
  });

  it('builds Shopify product and cart URLs', () => {
    assert.equal(getProductUrl(products[0]!), 'https://furmosa.com/products/beef-freeze-dried');
    assert.equal(getCartUrl(products[0]!), 'https://furmosa.com/cart/11:1');
  });
});
