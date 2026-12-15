'use server';

import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import {
  costPerUnitFromTierTotal,
  isGramUnit,
  isWeightTier,
  resolveTierCost,
} from '@/lib/product-price-tier';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { parseTierFields } from '@/lib/products/price-tier-input';
import {
  parseProductCommercialTerms,
  productCommercialTermsChanged,
} from '@/lib/products/commercial-terms-input';
import { allocateNextProductIdentity } from '@/lib/products/product-id';
import { applySupplySettings, preserveSupplySettings } from '@/lib/inventory/supply-settings';

const VALID_CATEGORIES = [
  'staple_food',
  'treats',
  'health',
  'freeze_dried',
  'toys',
  'accessories',
  'other',
] as const;

const VALID_STATUSES = ['active', 'draft', 'inactive'] as const;
const VALID_TEMPERATURES = ['ambient', 'chilled', 'frozen'] as const;

function isProductIdUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code: unknown }).code === 'P2002'
  );
}

function toNullableString(v: FormDataEntryValue | null): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s.length === 0 ? null : s;
}

function toNumber(v: FormDataEntryValue | null, fallback = 0): number {
  if (v == null) return fallback;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : fallback;
}

function toInt(v: FormDataEntryValue | null, fallback = 0): number {
  if (v == null) return fallback;
  const n = parseInt(String(v).trim(), 10);
  return Number.isFinite(n) ? n : fallback;
}

function parseCategory(v: FormDataEntryValue | null): string {
  const s = String(v ?? 'other');
  return (VALID_CATEGORIES as readonly string[]).includes(s) ? s : 'other';
}

function parseStatus(v: FormDataEntryValue | null): string {
  const s = String(v ?? 'active');
  return (VALID_STATUSES as readonly string[]).includes(s) ? s : 'active';
}

function parseTemperature(v: FormDataEntryValue | null): 'ambient' | 'chilled' | 'frozen' | null {
  const value = String(v ?? '');
  return (VALID_TEMPERATURES as readonly string[]).includes(value)
    ? value as 'ambient' | 'chilled' | 'frozen' : null;
}

export async function createProduct(formData: FormData) {
  const name = String(formData.get('name') ?? '').trim();
  if (!name) {
    throw new Error('商品名稱為必填');
  }

  const price = toNumber(formData.get('price'));
  if (price < 0) throw new Error('售價不可為負數');
  const cost = toNumber(formData.get('cost'));
  if (cost < 0) throw new Error('成本不可為負數');

  const vendorId = toNullableString(formData.get('vendorId'));
  const commercialTerms = parseProductCommercialTerms(formData, 'STANDARD');

  const notes = preserveSupplySettings(null, toNullableString(formData.get('notes')));
  const setSupply = formData.has('purchaseFields');
  if (setSupply) {
    const actor = await getCurrentUser();
    if (!actor || !['admin', 'warehouse'].includes(actor.role)) throw new Error('需要管理員或倉管權限');
  }
  let created: { id: string } | null = null;
  for (let attempt = 0; attempt < 3 && created == null; attempt += 1) {
    const { productId, sku } = await allocateNextProductIdentity(prisma);

    try {
      created = await prisma.product.create({
        data: {
          productId,
          sku,
          name,
          category: parseCategory(formData.get('category')),
          style: toNullableString(formData.get('style')),
          unit: String(formData.get('unit') ?? '件').trim() || '件',
          price,
          cost,
          reorderPoint: Math.max(0, toInt(formData.get('reorderPoint'), 10)),
          status: parseStatus(formData.get('status')),
          vendorId,
          notes: setSupply ? applySupplySettings(sku, notes, formData) || null : notes,
          defaultTemperature: parseTemperature(formData.get('defaultTemperature')),
          ...commercialTerms,
          commercialTermsVersion: 1,
        },
      });
    } catch (error) {
      if (!isProductIdUniqueConflict(error) || attempt === 2) throw error;
    }
  }
  if (created == null) throw new Error('無法產生可用的商品編號');

  revalidatePath('/products');
  revalidatePath('/inventory/supply');
  revalidatePath('/vendors');
  if (vendorId) revalidatePath(`/vendors/${vendorId}`);
  redirect(`/products/${created.id}`);
}

export async function updateProduct(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  if (!id) throw new Error('缺少商品 id');

  const name = String(formData.get('name') ?? '').trim();
  if (!name) throw new Error('商品名稱為必填');

  const productType = String(formData.get('productType') ?? 'simple');
  const existing = await prisma.product.findUnique({
    where: { id },
    select: {
      price: true,
      cost: true,
      unit: true,
      vendorId: true,
      updatedAt: true,
      notes: true,
      productCategory: true,
      inventorySourceProductId: true,
      priceTiers: { where: { bundleComponents: { some: {} } }, select: { id: true }, take: 1 },
      businessTier: true,
      defaultConsignmentCommissionMode: true,
      defaultConsignmentCommissionValue: true,
      defaultWholesaleUnitPrice: true,
      consignmentEnabled: true,
      wholesaleEnabled: true,
      jarExchangeEnabled: true,
      commercialTermsVersion: true,
      _count: {
        select: {
          priceTiers: true,
          inventoryBalances: true,
          inventoryTransactions: true,
        },
      },
    },
  });
  if (!existing) throw new Error('找不到商品');
  if (formData.get('productVersion') !== existing.updatedAt.toISOString()) {
    throw new Error('商品已變更，請重新整理核對後再儲存');
  }
  const inventorySourceProductId = toNullableString(formData.get('inventorySourceProductId'));
  if (existing.productCategory === 'JAR_EXCHANGE' && inventorySourceProductId !== existing.inventorySourceProductId) {
    const user = await getCurrentUser();
    if (!user || !['admin', 'warehouse'].includes(user.role)) throw new Error('你沒有設定庫存來源的權限');
  }
  if (existing.productCategory === 'JAR_EXCHANGE' && inventorySourceProductId) {
    if (existing.priceTiers.length > 0) throw new Error('已使用配方扣庫存，不能再設定單一庫存來源');
    const source = await prisma.product.findFirst({ where: { id: inventorySourceProductId, productCategory: 'STANDARD', status: 'active', inventorySourceProductId: null, unit: { in: ['g', '克', '公克'] } } });
    if (!source || source.id === id) throw new Error('庫存來源必須是以克計量的一般單品');
  }
  const newVendorId = toNullableString(formData.get('vendorId'));
  const commercialTerms = parseProductCommercialTerms(formData, existing.productCategory);
  const commercialTermsVersion = productCommercialTermsChanged(existing, commercialTerms)
    ? (existing.commercialTermsVersion ?? 0) + 1
    : existing.commercialTermsVersion;

  const price =
    productType === 'variable'
      ? Number(existing.price)
      : toNumber(formData.get('price'));
  if (price < 0) throw new Error('售價不可為負數');
  const cost =
    productType === 'variable'
      ? Number(existing.cost)
      : toNumber(formData.get('cost'));
  if (cost < 0) throw new Error('成本不可為負數');
  // A unit is immutable after the first sales tier, inventory balance, or
  // ledger entry. The UI applies the same gate; this server-side check makes
  // a forged form submission equally harmless.
  const mayEditUnit = existing.productCategory === 'STANDARD'
    && existing._count.priceTiers === 0
    && existing._count.inventoryBalances === 0
    && existing._count.inventoryTransactions === 0;
  const unit = mayEditUnit
    ? String(formData.get('unit') ?? existing.unit).trim() || existing.unit
    : existing.unit;

  await prisma.product.update({
    where: { id, updatedAt: existing.updatedAt },
    data: {
      name,
      category: parseCategory(formData.get('category')),
      style: toNullableString(formData.get('style')),
      unit,
      price,
      cost,
      reorderPoint: Math.max(0, toInt(formData.get('reorderPoint'), 10)),
      status: parseStatus(formData.get('status')),
      vendorId: newVendorId,
      notes: preserveSupplySettings(existing.notes, toNullableString(formData.get('notes')), formData.get('purchaseUrl')),
      defaultTemperature: parseTemperature(formData.get('defaultTemperature')),
      ...commercialTerms,
      commercialTermsVersion,
      ...(existing.productCategory === 'JAR_EXCHANGE' ? { inventorySourceProductId } : {}),
    },
  });

  revalidatePath('/products');
  revalidatePath(`/products/${id}`);
  revalidatePath('/inventory/supply');
  revalidatePath('/vendors');
  if (existing.vendorId) revalidatePath(`/vendors/${existing.vendorId}`);
  if (newVendorId) revalidatePath(`/vendors/${newVendorId}`);
}

export async function setProductStatus(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const status = parseStatus(formData.get('status'));
  if (!id) throw new Error('缺少商品 id');
  await prisma.product.update({ where: { id }, data: { status } });
  revalidatePath('/products');
  revalidatePath(`/products/${id}`);
}

export async function deleteProduct(formData: FormData): Promise<
  { ok: true } | { ok: false; error: string }
> {
  const id = String(formData.get('id') ?? '');
  if (!id) return { ok: false, error: '缺少商品 id' };

  const [orderItemCount, shipmentItemCount] = await Promise.all([
    prisma.orderItem.count({ where: { productId: id } }),
    prisma.shipmentItem.count({ where: { productId: id } }),
  ]);

  const blockers: string[] = [];
  if (orderItemCount > 0) blockers.push(`訂單明細 ${orderItemCount} 筆`);
  if (shipmentItemCount > 0) blockers.push(`出貨明細 ${shipmentItemCount} 筆`);

  if (blockers.length > 0) {
    return {
      ok: false,
      error: `此商品已用於正式交易（${blockers.join('、')}），為保留紀錄無法刪除。建議改將狀態切換為「下架」。`,
    };
  }

  try {
    await prisma.$transaction([
      prisma.merchantStockTxn.deleteMany({ where: { productId: id } }),
      prisma.merchantStock.deleteMany({ where: { productId: id } }),
      prisma.merchantProductRule.deleteMany({ where: { productId: id } }),
      prisma.inventoryTransaction.deleteMany({ where: { productId: id } }),
      prisma.inventoryBalance.deleteMany({ where: { productId: id } }),
      prisma.productPriceTier.deleteMany({ where: { productId: id } }),
      prisma.product.delete({ where: { id } }),
    ]);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '刪除失敗' };
  }

  revalidatePath('/products');
  revalidatePath('/merchants');
  redirect('/products');
}

// =====================================================
// 規格 / 售價（ProductPriceTier）CRUD
// 同一商品下可有多筆規格：依「重量」（30g/50g/100g）或「單位」（5 隻/10 片）。
// schema 設計：weightGrams + unit + unitQty 的組合在同商品內唯一。
// =====================================================

function isPriceTierUniqueConflict(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    'code' in e &&
    (e as { code: unknown }).code === 'P2002'
  );
}

type TierBindingInput = {
  sku: string | null;
  shopifySku: string | null;
  shopifyVariantId: string | null;
};

function foldBinding(value: string | null): string | null {
  const normalized = value?.trim().toLocaleLowerCase('en-US') ?? '';
  return normalized || null;
}

async function assertTierBindingsAvailable(data: TierBindingInput, excludeId?: string) {
  const skuCandidates = [foldBinding(data.sku), foldBinding(data.shopifySku)].filter(
    (value): value is string => value != null,
  );
  const variantId = data.shopifyVariantId;
  if (skuCandidates.length === 0 && variantId == null) return;

  const candidates = await prisma.productPriceTier.findMany({
    where: {
      status: 'active',
      ...(excludeId ? { id: { not: excludeId } } : {}),
      OR: [
        ...skuCandidates.flatMap((value) => [
          { sku: { equals: value, mode: 'insensitive' as const } },
          { shopifySku: { equals: value, mode: 'insensitive' as const } },
        ]),
        ...(variantId ? [{ shopifyVariantId: variantId }] : []),
      ],
    },
    select: {
      id: true,
      sku: true,
      shopifySku: true,
      shopifyVariantId: true,
      product: { select: { name: true, productId: true } },
    },
  });

  const skuConflict = candidates.find((candidate) => {
    const existing = [foldBinding(candidate.sku), foldBinding(candidate.shopifySku)];
    return skuCandidates.some((value) => existing.includes(value));
  });
  if (skuConflict) {
    throw new Error(
      `SKU 已被「${skuConflict.product.name}」（${skuConflict.product.productId}）的其他規格使用。`,
    );
  }

  const variantConflict = candidates.find(
    (candidate) => variantId != null && candidate.shopifyVariantId === variantId,
  );
  if (variantConflict) {
    throw new Error(
      `Shopify Variant ID 已綁定「${variantConflict.product.name}」（${variantConflict.product.productId}）。`,
    );
  }
}

async function syncProductBaseFromVariations(productId: string) {
  const [product, tiers] = await Promise.all([
    prisma.product.findUnique({
      where: { id: productId },
      select: { cost: true },
    }),
    prisma.productPriceTier.findMany({
      where: { productId },
      orderBy: [{ weightGrams: 'asc' }, { unitQty: 'asc' }],
    }),
  ]);
  if (!product || tiers.length === 0) return;

  const anchor = tiers.reduce((current, tier) =>
    tier.price < current.price ? tier : current,
  );

  const anchorTotalCost = resolveTierCost(anchor.cost, anchor.weightGrams);
  let costPerUnit = product.cost;
  let unit = anchor.unit;

  if (isWeightTier(anchor)) {
    unit = 'g';
    if (anchorTotalCost != null && anchor.weightGrams! > 0) {
      costPerUnit = costPerUnitFromTierTotal(anchorTotalCost, anchor.weightGrams!);
    }
  } else if (isGramUnit(anchor.unit)) {
    unit = 'g';
  }

  await prisma.product.update({
    where: { id: productId },
    data: {
      price: anchor.price,
      cost: costPerUnit,
      unit,
    },
  });
}

export async function createPriceTier(formData: FormData) {
  const productId = String(formData.get('productId') ?? '');
  if (!productId) throw new Error('缺少商品 id');

  const data = parseTierFields(formData);
  const tierData = { ...data, variantKey: data.sku ?? data.shopifySku ?? data.shopifyVariantId ?? '' };
  await assertTierBindingsAvailable(tierData);

  try {
    await prisma.productPriceTier.create({
      data: { productId, ...tierData },
    });
  } catch (e) {
    if (isPriceTierUniqueConflict(e)) {
      throw new Error('相同規格、SKU 或 Shopify 綁定已被使用，請檢查後再儲存。');
    }
    throw e;
  }

  await syncProductBaseFromVariations(productId);

  revalidatePath('/products');
  revalidatePath(`/products/${productId}`);
}

export async function updatePriceTier(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const productId = String(formData.get('productId') ?? '');
  if (!id || !productId) throw new Error('缺少 tier id 或 productId');

  const data = parseTierFields(formData);
  const tierData = { ...data, variantKey: data.sku ?? data.shopifySku ?? data.shopifyVariantId ?? '' };

  const existing = await prisma.productPriceTier.findFirst({
    where: { id, productId },
    select: { id: true },
  });
  if (!existing) throw new Error('找不到這個商品的規格');
  await assertTierBindingsAvailable(tierData, id);

  try {
    await prisma.productPriceTier.update({
      where: { id },
      data: tierData,
    });
  } catch (e) {
    if (isPriceTierUniqueConflict(e)) {
      throw new Error('相同規格、SKU 或 Shopify 綁定已被使用，請檢查後再儲存。');
    }
    throw e;
  }

  await syncProductBaseFromVariations(productId);

  revalidatePath('/products');
  revalidatePath(`/products/${productId}`);
}

export async function deletePriceTier(formData: FormData) {
  const id = String(formData.get('id') ?? '');
  const productId = String(formData.get('productId') ?? '');
  if (!id) throw new Error('缺少 tier id');

  await prisma.productPriceTier.delete({ where: { id } });

  if (productId) {
    await syncProductBaseFromVariations(productId);
  }

  revalidatePath('/products');
  if (productId) revalidatePath(`/products/${productId}`);
}
