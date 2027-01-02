import { packagedOrderUnit } from '@/lib/product-units';
import { prisma } from '@/lib/prisma';
import {
  resolveGiftWeightCost,
  resolveOrderItemUnitCost,
  resolveOrderItemUnitPrice,
} from '@/lib/order-item-cost';
import {
  assertHomeOrDeliveryRecipient,
  orderTotalFromAmounts,
  parseHqShippingMethod,
  resolveOrderShipping,
  shipmentCarrierFromOrder,
  shippingMethodRequiresHomeOrDeliveryRecipient,
  SHIPPING_FEE_TYPES,
} from '@/lib/shipping-policy';
import { getMerchantTypes } from '@/lib/merchant-types-persist';
import {
  isMerchantOrderMode,
  merchantOrderProductCategory,
  merchantOrderSource,
  orderMerchandiseIsBillable,
  type MerchantOrderMode,
} from '@/lib/orders/merchant-order-mode';
import { loadMerchantWholesalePrices } from '@/lib/merchant-wholesale-prices';
import { findMerchantWholesalePrice } from '@/lib/orders/merchant-wholesale-price';
import { quoteDefaultBuyoutTier } from '@/lib/orders/buyout-pricing';
import {
  hqMerchantOrderModesAt,
  merchantProductAllowsMode,
} from '@/lib/orders/merchant-commercial-access';
import {
  resolveMerchantCommercialTerm,
  type CommercialRuleSource,
  type CommercialValueMode,
} from '@/lib/orders/merchant-commercial-term';
import { supplierConsignmentSnapshot } from '@/lib/vendor-consignment-snapshot';
import { assertCatshomeWebsiteCheckout } from '@/lib/orders/catshome-direct';

const VALID_SHIPPING_FEE_TYPES = SHIPPING_FEE_TYPES;
const VALID_PAYMENT_STATUSES_ON_CREATE = ['unpaid', 'paid', 'cod'] as const;
export const VALID_PAYMENT_STATUSES = ['unpaid', 'partial', 'paid', 'cod', 'refunded'] as const;

const CUSTOMER_SOURCE_MAP: Record<string, string> = {
  social: 'website',
  line: 'line',
  consignment: 'consignment',
};

function toNullableString(v: FormDataEntryValue | null): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s.length === 0 ? null : s;
}

function toNumber(v: FormDataEntryValue | string | null | undefined, fallback = 0): number {
  if (v == null) return fallback;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : fallback;
}

function toInt(v: FormDataEntryValue | string | null | undefined, fallback = 0): number {
  if (v == null) return fallback;
  const n = parseInt(String(v).trim(), 10);
  return Number.isFinite(n) ? n : fallback;
}

export type ParsedOrderLine = {
  productId: string;
  tierId: string;
  quantity: number;
  unitPrice: number;
  isGift: boolean;
  unitCost: number;
  weightGrams: number | null;
  unit: string | null;
  productName: string;
  productCategory: string;
  sku: string;
  lineSubtotal: number;
  businessTierSnapshot: string | null;
  commercialTermsVersionSnapshot: number | null;
  commercialRuleSource: CommercialRuleSource | null;
  defaultCommercialMode: CommercialValueMode | null;
  defaultCommercialValue: number | null;
  appliedCommercialMode: CommercialValueMode | null;
  appliedCommercialValue: number | null;
  commercialOverrideReason: string | null;
  commercialOverrideAt: Date | null;
  supplierVendorIdSnapshot: string | null;
  supplierFurmosaShareBpsSnapshot: number | null;
};

export type ParsedOrderPayload = {
  orderType: string;
  source: string;
  customerId: string | null;
  merchantId: string | null;
  merchantOrderMode: MerchantOrderMode | null;
  discount: number;
  note: string | null;
  shippingFeeType: string;
  paymentStatus: string;
  shippingMethod: string;
  shippingAddress: string | null;
  cvsBrand: string | null;
  cvsStoreName: string | null;
  cvsStoreId: string | null;
  recipientName: string;
  recipientPhone: string | null;
  shippingFee: number;
  companyShippingCost: number;
  shipmentCarrier: string | null;
  subtotal: number;
  giftCost: number;
  total: number;
  items: ParsedOrderLine[];
  customer: { name: string; phone: string | null; address: string | null } | null;
  shipmentRecipientAddress: string | null;
  shipmentNotes: string | null;
};

export async function parseOrderFormData(
  formData: FormData,
  opts?: {
    extendedPayment?: boolean;
    catalogPricing?: boolean;
    enforceMerchantCommercialAccess?: boolean;
    enforceMerchantCommercialTerms?: boolean;
  },
): Promise<ParsedOrderPayload> {
  const orderType = String(formData.get('orderType') ?? '');
  if (!['merchant', 'customer'].includes(orderType)) {
    throw new Error('請選擇訂單類型');
  }

  const discount = toNumber(formData.get('discount'));
  const note = toNullableString(formData.get('note'));
  if (discount < 0) throw new Error('折扣不可為負數');

  const shippingFeeTypeRaw = String(formData.get('shippingFeeType') ?? 'unpaid');
  const shippingFeeType = (VALID_SHIPPING_FEE_TYPES as readonly string[]).includes(
    shippingFeeTypeRaw,
  )
    ? shippingFeeTypeRaw
    : 'unpaid';

  const paymentStatusRaw = String(formData.get('paymentStatus') ?? 'unpaid');
  const paymentAllowed = opts?.extendedPayment
    ? VALID_PAYMENT_STATUSES
    : VALID_PAYMENT_STATUSES_ON_CREATE;
  const paymentStatus = (paymentAllowed as readonly string[]).includes(paymentStatusRaw)
    ? paymentStatusRaw
    : 'unpaid';

  const shippingMethod = parseHqShippingMethod(formData.get('shippingMethod'));
  let shippingAddress = toNullableString(formData.get('shippingAddress'));
  let cvsBrand = toNullableString(formData.get('cvsBrand'));
  let cvsStoreName = toNullableString(formData.get('cvsStoreName'));
  const recipientName = String(formData.get('recipientName') ?? '').trim();
  const recipientPhone = toNullableString(formData.get('recipientPhone'));

  if (!recipientName) throw new Error('請填寫收件人姓名');

  if (shippingMethod === 'convenience') {
    const validBrands = ['711', 'familymart', 'hilife'];
    if (!cvsBrand || !validBrands.includes(cvsBrand)) {
      throw new Error('超商取貨請選擇品牌（7-ELEVEN / 全家 / 萊爾富）');
    }
    if (!cvsStoreName) throw new Error('請填寫門市名稱');
  } else {
    cvsBrand = null;
    cvsStoreName = null;
  }
  if (shippingMethodRequiresHomeOrDeliveryRecipient(shippingMethod)) {
    assertHomeOrDeliveryRecipient({
      recipientName,
      recipientPhone,
      recipientAddress: shippingAddress,
    });
  }
  const cvsStoreId = null;

  const { shippingFee, companyShippingCost } = resolveOrderShipping({
    shippingFeeType,
    shippingMethod,
    cvsBrand,
  });
  const shipmentCarrier = shipmentCarrierFromOrder({ shippingMethod, cvsBrand });

  let source: string;
  let customerId: string | null = null;
  let merchantId: string | null = null;
  let merchantOrderMode: MerchantOrderMode | null = null;

  if (orderType === 'merchant') {
    merchantId = String(formData.get('merchantId') ?? '').trim();
    if (!merchantId) throw new Error('請選擇合作店家');

    const modeRaw = String(formData.get('merchantOrderMode') ?? '').trim();
    if (!isMerchantOrderMode(modeRaw)) throw new Error('請選擇店家合作方式');
    merchantOrderMode = modeRaw;

    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId },
      select: {
        id: true,
        type: true,
        status: true,
        commercialModules: {
          select: { mode: true, effectiveFrom: true, effectiveUntil: true },
        },
      },
    });
    if (!merchant || merchant.status !== 'active') throw new Error('店家不存在或已停用');
    const merchantTypes = await getMerchantTypes(prisma, merchant.id, merchant.type);
    const commercialModes = hqMerchantOrderModesAt(
      merchant.commercialModules,
      merchantTypes,
    );
    if (
      opts?.enforceMerchantCommercialAccess !== false &&
      !commercialModes.includes(merchantOrderMode)
    ) {
      throw new Error('此店家尚未登記這項合作方式');
    }

    source = merchantOrderSource(merchantOrderMode);
    customerId = merchantOrderMode === 'consignment'
      ? toNullableString(formData.get('customerId'))
      : null;
  } else {
    const cs = String(formData.get('customerSource') ?? '');
    if (!CUSTOMER_SOURCE_MAP[cs]) throw new Error('請選擇客戶來源（社群／LINE／寄賣）');
    source = CUSTOMER_SOURCE_MAP[cs];
    customerId = String(formData.get('customerId') ?? '').trim();
    if (!customerId) throw new Error('請選擇客戶');
    if (cs === 'consignment') {
      merchantId = toNullableString(formData.get('merchantId'));
    }
  }

  const productIds = formData.getAll('productId').map(String);
  const tierIds = formData.getAll('tierId').map(String);
  const quantities = formData.getAll('quantity').map(String);
  const unitPrices = formData.getAll('unitPrice').map(String);
  const weightGrams = formData.getAll('weightGrams').map(String);
  const giftWeightGrams = formData.getAll('giftWeightGrams').map(String);
  const units = formData.getAll('unit').map(String);
  const lineIsGifts = formData.getAll('lineIsGift').map(String);
  const commercialOverrideModes = formData.getAll('commercialOverrideMode').map(String);
  const commercialOverrideValues = formData.getAll('commercialOverrideValue').map(String);
  const commercialOverrideReasons = formData.getAll('commercialOverrideReason').map(String);

  const rawLines = productIds
    .map((pid, idx) => {
      const wRaw = (weightGrams[idx] ?? '').trim();
      const w = wRaw === '' ? null : Number(wRaw);
      const u = (units[idx] ?? '').trim();
      const tierId = (tierIds[idx] ?? '').trim();
      const isGift = (lineIsGifts[idx] ?? '0') === '1';
      const giftWeight = toInt(giftWeightGrams[idx]);
      const overrideMode = (commercialOverrideModes[idx] ?? '').trim();
      const overrideValueRaw = (commercialOverrideValues[idx] ?? '').trim();
      const overrideReason = (commercialOverrideReasons[idx] ?? '').trim();
      if (!overrideMode && (overrideValueRaw || overrideReason)) {
        throw new Error('本單調整資料不完整，請重新選擇調整條件');
      }
      return {
        productId: pid,
        tierId,
        quantity: toInt(quantities[idx]),
        unitPrice: isGift ? 0 : toNumber(unitPrices[idx]),
        isGift,
        giftWeightGrams: isGift ? giftWeight : null,
        unitCost: 0,
        weightGrams: w != null && Number.isFinite(w) && w > 0 ? Math.round(w) : null,
        unit: u.length > 0 ? u : null,
        commercialOverride: overrideMode
          ? {
              mode: overrideMode,
              value: overrideValueRaw ? Number(overrideValueRaw) : null,
              reason: overrideReason,
            }
          : null,
      };
    })
    .filter((it) => it.productId && it.quantity > 0);

  if (rawLines.length === 0) {
    throw new Error('至少要有一筆商品，且數量大於 0');
  }
  assertCatshomeWebsiteCheckout(rawLines);

  const products = await prisma.product.findMany({
    where: { id: { in: rawLines.map((i) => i.productId) } },
    select: {
      id: true,
      name: true,
      sku: true,
      unit: true,
      price: true,
      cost: true,
      productCategory: true,
      category: true,
      consignmentEnabled: true,
      wholesaleEnabled: true,
      jarExchangeEnabled: true,
      businessTier: true,
      defaultConsignmentCommissionMode: true,
      defaultConsignmentCommissionValue: true,
      defaultWholesaleUnitPrice: true,
      commercialTermsVersion: true,
      vendor: {
        select: { id: true, supplierConsignmentEnabled: true, furmosaShareBps: true },
      },
      priceTiers: {
        select: {
          id: true,
          price: true,
          cost: true,
          weightGrams: true,
          unit: true,
          defaultWholesaleUnitPrice: true,
          sku: true,
        },
      },
    },
  });
  const productMap = new Map(products.map((p) => [p.id, p]));
  const quantityByProductId = new Map<string, number>();
  for (const line of rawLines) {
    quantityByProductId.set(
      line.productId,
      (quantityByProductId.get(line.productId) ?? 0) + line.quantity,
    );
  }
  const wholesalePrices =
    merchantOrderMode === 'wholesale' && merchantId
      ? await loadMerchantWholesalePrices(merchantId)
      : [];
  const merchantRules =
    merchantOrderMode === 'consignment' && merchantId
      ? new Map(
          (
            await prisma.merchantProductRule.findMany({
              where: { merchantId, productId: { in: rawLines.map((line) => line.productId) } },
              select: {
                productId: true,
                suggestedPrice: true,
                commissionMode: true,
                commissionValue: true,
              },
            })
          ).map((rule) => [rule.productId, rule]),
        )
      : new Map<string, {
          productId: string;
          suggestedPrice: number;
          commissionMode: string;
          commissionValue: number;
        }>();

  let giftCost = 0;
  const items: ParsedOrderLine[] = [];

  for (const it of rawLines) {
    const prod = productMap.get(it.productId);
    if (!prod) throw new Error('包含不存在的商品');
    if (!it.isGift) it.unit = packagedOrderUnit(it.unit, it.weightGrams);
    if (it.unitPrice < 0) throw new Error('單價不可為負數');
    const isJarExchangeGift = merchantOrderMode === 'jar_exchange' && it.isGift;
    if (
      merchantOrderMode &&
      opts?.enforceMerchantCommercialAccess !== false &&
      !isJarExchangeGift &&
      !merchantProductAllowsMode(prod, merchantOrderMode)
    ) {
      throw new Error('此商品未開放使用目前的店家合作方式');
    }
    if (
      merchantOrderMode &&
      !isJarExchangeGift &&
      prod.productCategory !== merchantOrderProductCategory(merchantOrderMode)
    ) {
      throw new Error(
        merchantOrderMode === 'jar_exchange'
          ? '換罐補貨只能選擇換罐計畫商品'
          : '寄賣或買斷只能選擇一般商品',
      );
    }
    if (merchantOrderMode === 'wholesale' && merchantId) {
      const hasTiers = prod.priceTiers.length > 0;
      if (hasTiers && !prod.priceTiers.some((tier) => tier.id === it.tierId)) {
        throw new Error('請選擇有效的商品規格');
      }
      const configuredPrice = findMerchantWholesalePrice(
        wholesalePrices,
        merchantId,
        prod.id,
        hasTiers ? it.tierId : null,
      );
      const selectedTier = prod.priceTiers.find((tier) => tier.id === it.tierId) ?? null;
      const automaticQuote = configuredPrice == null
        ? quoteDefaultBuyoutTier({
            name: prod.name,
            category: prod.category,
            retailUnitPrice: selectedTier?.price ?? prod.price,
            quantity: quantityByProductId.get(prod.id) ?? it.quantity,
          })
        : null;
      const commercial = it.isGift || opts?.enforceMerchantCommercialTerms === false
        ? null
        : resolveMerchantCommercialTerm({
            orderMode: merchantOrderMode,
            product: prod,
            tier: selectedTier,
            merchantException: configuredPrice == null
              ? null
              : { mode: 'fixed_price', value: configuredPrice },
            override: it.commercialOverride,
            automaticWholesaleUnitPrice: automaticQuote?.wholesaleUnitPrice ?? null,
          });
      it.unitPrice = it.isGift
        ? 0
        : commercial?.appliedCommercialValue ??
          configuredPrice ??
          resolveOrderItemUnitPrice(prod, it.tierId || null);
    } else if (
      opts?.catalogPricing &&
      !it.isGift &&
      (orderType === 'customer' || merchantOrderMode === 'consignment')
    ) {
      if (
        prod.priceTiers.length > 0 &&
        !prod.priceTiers.some((tier) => tier.id === it.tierId)
      ) {
        throw new Error(`請選擇「${prod.name}」的有效規格`);
      }
      it.unitPrice =
        merchantOrderMode === 'consignment'
          ? merchantRules.get(prod.id)?.suggestedPrice ?? resolveOrderItemUnitPrice(prod, it.tierId || null)
          : resolveOrderItemUnitPrice(prod, it.tierId || null);
      if (it.unitPrice <= 0) {
        throw new Error(`「${prod.name}」尚未設定售價，請先更新商品主檔`);
      }
    }
    let unitCost = 0;
    if (it.isGift) {
      const selectedGiftTier = prod.priceTiers.find((tier) => tier.id === it.tierId) ?? null;
      if (!selectedGiftTier) {
        throw new Error(`「${prod.name}」贈品必須選擇 Shopify 商品規格`);
      }
      if (!it.giftWeightGrams || it.giftWeightGrams <= 0 || it.giftWeightGrams > 100_000) {
        throw new Error(`請填寫「${prod.name}」實際贈送克數`);
      }
      if (it.quantity !== 1) {
        throw new Error('自訂克數贈品每列數量固定為 1，請以實際總克數填寫');
      }
      unitCost = resolveGiftWeightCost({
        tierCost: selectedGiftTier.cost,
        tierWeightGrams: selectedGiftTier.weightGrams,
        giftWeightGrams: it.giftWeightGrams,
      });
      it.weightGrams = it.giftWeightGrams;
      it.unit = 'g';
      giftCost += unitCost;
    }
    const selectedTier = prod.priceTiers.find((tier) => tier.id === it.tierId) ?? null;
    const configuredWholesalePrice = merchantOrderMode === 'wholesale' && merchantId
      ? findMerchantWholesalePrice(wholesalePrices, merchantId, prod.id, it.tierId || null)
      : null;
    const merchantRule = merchantRules.get(prod.id);
    const commercial =
      merchantOrderMode && !it.isGift && opts?.enforceMerchantCommercialTerms !== false
      ? resolveMerchantCommercialTerm({
          orderMode: merchantOrderMode,
          product: prod,
          tier: selectedTier,
          merchantException: merchantOrderMode === 'consignment' && merchantRule
            ? { mode: merchantRule.commissionMode, value: merchantRule.commissionValue }
            : configuredWholesalePrice == null
              ? null
              : { mode: 'fixed_price', value: configuredWholesalePrice },
          override: it.commercialOverride,
          automaticWholesaleUnitPrice:
            merchantOrderMode === 'wholesale' && configuredWholesalePrice == null
              ? quoteDefaultBuyoutTier({
                  name: prod.name,
            category: prod.category,
                  retailUnitPrice: selectedTier?.price ?? prod.price,
                  quantity: quantityByProductId.get(prod.id) ?? it.quantity,
                })?.wholesaleUnitPrice ?? null
              : null,
        })
      : null;
    items.push({
      ...it,
      unitCost,
      productName: prod.name,
      productCategory: prod.productCategory,
      // A chosen, product-owned sales tier supplies the picking SKU. Preserve the legacy master SKU only when no tier SKU is configured.
      sku: selectedTier?.sku?.trim() || prod.sku,
      lineSubtotal: it.unitPrice * it.quantity,
      businessTierSnapshot: commercial?.businessTierSnapshot ?? prod.businessTier,
      ...supplierConsignmentSnapshot(prod.vendor),
      commercialTermsVersionSnapshot:
        commercial?.commercialTermsVersionSnapshot ?? prod.commercialTermsVersion,
      commercialRuleSource: commercial?.commercialRuleSource ?? null,
      defaultCommercialMode: commercial?.defaultCommercialMode ?? null,
      defaultCommercialValue: commercial?.defaultCommercialValue ?? null,
      appliedCommercialMode: commercial?.appliedCommercialMode ?? null,
      appliedCommercialValue: commercial?.appliedCommercialValue ?? null,
      commercialOverrideReason: commercial?.commercialOverrideReason ?? null,
      commercialOverrideAt: commercial?.isOverride ? new Date() : null,
    });
  }

  const merchandiseIsBillable = orderMerchandiseIsBillable(
    orderType as 'customer' | 'merchant',
    merchantOrderMode,
  );
  const subtotal = merchandiseIsBillable
    ? items.filter((it) => !it.isGift).reduce((sum, it) => sum + it.lineSubtotal, 0)
    : 0;
  const total = orderTotalFromAmounts(subtotal, discount, shippingFee);

  const customer = customerId
    ? await prisma.customer.findUnique({
        where: { id: customerId },
        select: { name: true, phone: true, address: true },
      })
    : null;

  const cvsAddress =
    shippingMethod === 'convenience' && cvsStoreName
      ? `${cvsBrand?.toUpperCase() ?? ''} ${cvsStoreName}`.trim()
      : null;

  const shipmentRecipientAddress =
    shippingMethod === 'convenience'
      ? (shippingAddress ?? cvsAddress)
      : (shippingAddress ?? customer?.address ?? null);

  const shipmentNotes =
    shippingMethod === 'convenience' && cvsStoreName
      ? `超商取貨：${cvsBrand?.toUpperCase() ?? ''} ${cvsStoreName}`
      : null;

  return {
    orderType,
    source,
    customerId,
    merchantId,
    merchantOrderMode,
    discount,
    note,
    shippingFeeType,
    paymentStatus,
    shippingMethod,
    shippingAddress,
    cvsBrand,
    cvsStoreName,
    cvsStoreId,
    recipientName,
    recipientPhone,
    shippingFee,
    companyShippingCost,
    shipmentCarrier,
    subtotal,
    giftCost,
    total,
    items,
    customer,
    shipmentRecipientAddress,
    shipmentNotes,
  };
}
