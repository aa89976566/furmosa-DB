import type { Prisma } from '@prisma/client';
import { isMooncakeSearchTerm } from '@/lib/products/mooncake-catalog';
import { expandProductFlavorSearchAliases } from '@/lib/products/flavor-search-aliases';

/** 去除電話常見格式字元，方便比對 0983… / 983… */
export function normalizePhoneDigits(raw: string): string {
  return raw.replace(/[\s\-().+]/g, '');
}

export function normalizeSearchInput(raw: string): string {
  return raw.trim();
}

/** 電話搜尋變體：支援有無開頭 0 */
export function phoneSearchVariants(term: string): string[] {
  const digits = normalizePhoneDigits(term);
  if (!digits || !/^\d{4,}$/.test(digits)) return [];
  const out = new Set<string>([digits]);
  if (digits.startsWith('0') && digits.length > 1) out.add(digits.slice(1));
  else if (digits.length >= 9 && digits.length <= 10) out.add(`0${digits}`);
  return [...out];
}

export function textContains(term: string): Prisma.StringFilter {
  return { contains: term.trim(), mode: 'insensitive' };
}

function appendPhoneContains(
  target: Prisma.OrderWhereInput[],
  variants: string[],
  build: (filter: Prisma.StringFilter) => Prisma.OrderWhereInput,
) {
  for (const v of variants) {
    if (!v) continue;
    target.push(build(textContains(v)));
  }
}

/** 訂單：編號、客戶、店家、收件人、電話、門市、品項、備註… */
export function orderSearchWhere(term: string): Prisma.OrderWhereInput | undefined {
  const q = normalizeSearchInput(term);
  if (!q) return undefined;

  const contains = textContains(q);
  const phoneVars = phoneSearchVariants(q);

  const or: Prisma.OrderWhereInput[] = [
    { orderNumber: contains },
    { note: contains },
    { shippingAddress: contains },
    { cvsStoreName: contains },
    { cvsStoreId: contains },
    { customer: { name: contains } },
    { customer: { customerId: contains } },
    { customer: { phone: contains } },
    { customer: { email: contains } },
    { customer: { lineDisplay: contains } },
    { customer: { address: contains } },
    { merchant: { name: contains } },
    { merchant: { merchantId: contains } },
    { merchant: { contactName: contains } },
    { merchant: { phone: contains } },
    { merchant: { email: contains } },
    { merchant: { pickupStoreName: contains } },
    { merchant: { address: contains } },
    { merchant: { city: contains } },
    {
      shipments: {
        some: {
          OR: [
            { shipmentNumber: contains },
            { trackingNumber: contains },
            { recipientName: contains },
            { recipientPhone: contains },
            { recipientAddress: contains },
            { notes: contains },
            { carrier: contains },
          ],
        },
      },
    },
    {
      items: {
        some: {
          OR: [{ productName: contains }, { sku: contains }],
        },
      },
    },
  ];

  appendPhoneContains(or, phoneVars, (filter) => ({ customer: { phone: filter } }));
  appendPhoneContains(or, phoneVars, (filter) => ({ merchant: { phone: filter } }));
  appendPhoneContains(or, phoneVars, (filter) => ({
    shipments: { some: { recipientPhone: filter } },
  }));

  return { OR: or };
}

export function customerSearchWhere(term: string): Prisma.CustomerWhereInput | undefined {
  const q = normalizeSearchInput(term);
  if (!q) return undefined;

  const contains = textContains(q);
  const phoneVars = phoneSearchVariants(q);

  const or: Prisma.CustomerWhereInput[] = [
    { name: contains },
    { customerId: contains },
    { phone: contains },
    { email: contains },
    { lineDisplay: contains },
    { address: contains },
    { preferredCvsStoreName: contains },
    { petName: contains },
  ];

  for (const v of phoneVars) {
    or.push({ phone: textContains(v) });
  }

  return { OR: or };
}

export function merchantSearchWhere(term: string): Prisma.MerchantWhereInput | undefined {
  const q = normalizeSearchInput(term);
  if (!q) return undefined;

  const contains = textContains(q);
  const phoneVars = phoneSearchVariants(q);

  const or: Prisma.MerchantWhereInput[] = [
    { name: contains },
    { merchantId: contains },
    { contactName: contains },
    { phone: contains },
    { email: contains },
    { pickupStoreName: contains },
    { address: contains },
    { city: contains },
    { notes: contains },
  ];

  for (const v of phoneVars) {
    or.push({ phone: textContains(v) });
  }

  return { OR: or };
}

export function shipmentSearchWhere(term: string): Prisma.ShipmentWhereInput | undefined {
  const q = normalizeSearchInput(term);
  if (!q) return undefined;

  const contains = textContains(q);
  const phoneVars = phoneSearchVariants(q);

  const or: Prisma.ShipmentWhereInput[] = [
    { shipmentNumber: contains },
    { trackingNumber: contains },
    { recipientName: contains },
    { recipientPhone: contains },
    { recipientAddress: contains },
    { notes: contains },
    { carrier: contains },
    { merchant: { name: contains } },
    { merchant: { contactName: contains } },
    { merchant: { phone: contains } },
    { merchant: { pickupStoreName: contains } },
    { customer: { name: contains } },
    { customer: { phone: contains } },
    { order: { orderNumber: contains } },
  ];

  for (const v of phoneVars) {
    or.push({ recipientPhone: textContains(v) });
    or.push({ merchant: { phone: textContains(v) } });
    or.push({ customer: { phone: textContains(v) } });
  }

  return { OR: or };
}

/** 開箱舊稱 → 目錄現名；不改其他貓草商品 */
export function expandProductSearchTerms(term: string): string[] {
  const q = normalizeSearchInput(term);
  if (!q) return [];
  const compact = q.replace(/\s+/g, '');
  const extras: string[] = [];
  if (compact.includes('貓草雞肉乾')) extras.push('貓草雞肉薄片');
  if (isMooncakeSearchTerm(compact) && !compact.includes('地瓜山藥雞肉月餅')) {
    extras.push('地瓜山藥雞肉月餅');
  }
  return extras.length ? [q, ...extras] : [q];
}

// HQ catalog search: query the full authorized catalog, including present-day
// tier names/SKUs and weight. Keep the existing order form/global-search scope
// unchanged unless the management page explicitly supplies category labels.
function managementProductSearchWhere(term: string, categoryLabels: Record<string, string>): Prisma.ProductWhereInput | undefined {
  const normalized = term.normalize('NFKC').trim().replace(/(\d+)\s+(g|公克|克)(?=\s|$)/gi, '$1$2');
  const terms = [...new Set(expandProductSearchTerms(normalized).flatMap(expandProductFlavorSearchAliases))];
  if (!terms.length) return undefined;
  const tokenWhere = (token: string): Prisma.ProductWhereInput => {
    const contains = textContains(token);
    const tierMatches: Prisma.ProductPriceTierWhereInput[] = [
      { sku: contains }, { shopifySku: contains }, { variantName: contains },
    ];
    const weight = token.match(/^(\d+)(?:g|公克|克)$/i);
    if (weight && Number(weight[1]) > 0 && Number(weight[1]) <= 2147483647) {
      tierMatches.push({ weightGrams: Number(weight[1]) });
    }
    const categoryMatches = Object.entries(categoryLabels)
      .filter(([, label]) => label.includes(token)).map(([category]) => ({ category }));
    return { OR: [
      { name: contains }, { sku: contains }, { productId: contains }, { sourceSku: contains },
      { style: contains }, { vendor: { name: contains } }, { category: contains },
      ...categoryMatches,
      { priceTiers: { some: { status: { not: 'archived' }, OR: tierMatches } } },
    ] };
  };
  return { OR: terms.map(value => ({
    AND: value.split(/\s+/).filter(Boolean).map(tokenWhere),
  })) };
}

export function productSearchWhere(
  term: string,
  options?: { managementCategoryLabels: Record<string, string> },
): Prisma.ProductWhereInput | undefined {
  if (options) return managementProductSearchWhere(term, options.managementCategoryLabels);
  const terms = expandProductSearchTerms(term);
  if (terms.length === 0) return undefined;

  return {
    OR: terms.flatMap((q) => {
      const contains = textContains(q);
      return [
        { name: contains },
        { sku: contains },
        { productId: contains },
        { sourceSku: contains },
        { style: contains },
        { vendor: { name: contains } },
      ];
    }),
  };
}

export function subscriptionSearchWhere(term: string): Prisma.SubscriptionWhereInput | undefined {
  const q = normalizeSearchInput(term);
  if (!q) return undefined;

  const contains = textContains(q);
  const phoneVars = phoneSearchVariants(q);

  const or: Prisma.SubscriptionWhereInput[] = [
    { subscriptionNo: contains },
    { recipientName: contains },
    { recipientPhone: contains },
    { shippingAddress: contains },
    { customer: { name: contains } },
    { customer: { customerId: contains } },
    { customer: { phone: contains } },
    { plan: { name: contains } },
  ];

  for (const v of phoneVars) {
    or.push({ recipientPhone: textContains(v) });
    or.push({ customer: { phone: textContains(v) } });
  }

  return { OR: or };
}

/** 合併既有 where 與全文搜尋條件 */
export function mergeSearchWhere<T extends Record<string, unknown>>(
  base: T,
  searchClause: Record<string, unknown> | undefined,
): T {
  if (!searchClause) return base;
  const and = Array.isArray(base.AND) ? [...base.AND] : base.AND ? [base.AND] : [];
  return { ...base, AND: [...and, searchClause] };
}
