import { Suspense } from 'react';
import { ShopifyPimPanel } from './shopify-pim-panel';
import { refillPriceLabel } from '@/lib/refill/constants';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { PageHeader } from '@/components/shared/page-header';
import { SectionCard } from '@/components/shared/section-card';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatCurrency, formatDateTime, formatNumber } from '@/lib/format';
import { Layers } from 'lucide-react';
import { ProductForm } from './product-form';
import { updateProduct, deleteProduct } from '../actions';
import { PriceTierManager } from './price-tier-manager';
import { VendorInfoCard } from '@/components/vendors/vendor-info-card';
import { summarizeVariations } from '@/lib/product-variations';
import { getCurrentUser } from '@/lib/auth';
import { inventoryUnit } from '@/lib/inventory/workbench';
import { OperatorProductStock } from './operator-product-stock';
import { ProductDetailLayout, ProductDetailSave } from './product-detail-layout';
import { purchaseSource, resolvePurchaseSource } from '@/lib/products/purchase-source';
import { SupplyEditor } from '@/components/products/supply-editor';
import { visibleVendorNotes } from '@/lib/inventory/vendor-sheets';
import { supplySettings, visibleProductNotes } from '@/lib/inventory/supply-settings';
import { purchaseUnitReference } from '@/lib/inventory/purchase-unit-reference';
import { describePurchaseRule } from '@/lib/inventory/purchase-rule';

export const dynamic = 'force-dynamic';

export default async function ProductDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [product, vendors, user, inventorySources] = await Promise.all([
    prisma.product.findUnique({
      where: { id: params.id },
      include: {
        vendor: true,
        inventorySourceProduct: { include: { inventoryBalances: { include: { warehouse: true } } } },
        priceTiers: {
          orderBy: [{ weightGrams: 'asc' }, { unitQty: 'asc' }],
          include: {
            bundleComponents: { orderBy: { gramsPerPack: 'asc' }, include: { componentProduct: { select: { id: true, name: true } } } },
            inventorySourceTier: { include: { variantBalances: { include: { warehouse: true } }, variantTransactions: { orderBy: { createdAt: 'desc' }, take: 12 }, product: { select: { name: true } } } }, variantBalances: { include: { warehouse: true } }, variantTransactions: { orderBy: { createdAt: 'desc' }, take: 12 } },
        },
        inventoryBalances: { include: { warehouse: true } },
        inventoryTransactions: {
          include: { warehouse: true },
          orderBy: { createdAt: 'desc' },
          take: 12,
        },
      },
    }),
    prisma.vendor.findMany({
      where: { status: 'active' },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, vendorId: true },
    }),
    getCurrentUser(),
    prisma.product.findMany({ where: { productCategory: 'STANDARD', status: 'active', unit: { in: ['g', '克', '公克'] } }, select: { id: true, sku: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  if (!product) notFound();

  const variations = product.priceTiers.map((tier) => ({
    id: tier.id,
    weightGrams: tier.weightGrams,
    unit: tier.unit,
    unitQty: tier.unitQty,
    price: tier.price,
    cost: tier.cost,
    defaultWholesaleUnitPrice: tier.defaultWholesaleUnitPrice,
    status: tier.status,
    sku: tier.sku,
    shopifySku: tier.shopifySku,
    shopifyVariantId: tier.shopifyVariantId,
    notes: tier.notes,
    variantName: tier.variantName,
  }));


  const variantInventory = product.priceTiers.filter(t => t.inventoryPolicy === 'variant').map(t => ({
    id: t.id, name: t.variantName ?? t.sku ?? t.id, sourceName: t.inventorySourceTier?.product.name,
    balances: (t.inventorySourceTier?.variantBalances ?? t.variantBalances).map(b => ({ warehouse: b.warehouse.name, quantity: b.quantity, unit: b.unit })),
    transactions: (t.inventorySourceTier?.variantTransactions ?? t.variantTransactions).map(tx => ({
      id: tx.id, type: tx.type, quantity: tx.quantity, unit: tx.unit,
      reference: tx.reference, createdAt: formatDateTime(tx.createdAt),
    })),
  }));
  if (user?.role === 'inventory_reviewer' && variantInventory.length > 0) {
    return <><PageHeader title={product.name} description="分香氣獨立庫存" />
      <div className="mx-auto max-w-6xl p-4 sm:p-6"><VariantInventoryTable rows={variantInventory} /></div></>;
  }
  if (user?.role === 'inventory_reviewer') {
    const mainBalance = product.inventoryBalances.find((balance) => balance.warehouse.code === 'WH-MAIN');
    const unit = inventoryUnit(mainBalance?.unit);
    const productUnit = inventoryUnit(product.unit);
    const canCount = product.status === 'active'
      && product.productCategory === 'STANDARD'
      && !!mainBalance
      && !!unit
      && unit === productUnit;
    const blockedReason = product.status !== 'active'
      ? '商品目前未上架，請由管理員確認商品狀態。'
      : product.productCategory !== 'STANDARD'
        ? '此商品不是一般庫存商品，請盤點實際組成品項。'
        : !mainBalance
          ? '尚未建立主倉庫存，請由管理員完成首次設定。'
          : !unit || unit !== productUnit
            ? '庫存單位尚未確認，請由管理員完成設定。'
            : undefined;
    return <OperatorProductStock
      productId={product.id}
      productName={product.name}
      sku={product.sourceSku ?? product.sku}
      quantity={unit ? mainBalance!.quantity : null}
      unit={unit}
      expectedVersion={mainBalance?.updatedAt.toISOString() ?? null}
      canCount={canCount}
      blockedReason={blockedReason}
      lastCountedAt={mainBalance?.lastCountedAt?.toISOString() ?? null}
      tiers={variations.map((tier) => ({
        id: tier.id,
        label: tier.weightGrams ? `${tier.weightGrams}g` : `${tier.unitQty}${tier.unit}`,
        price: product.productCategory === 'JAR_EXCHANGE' ? refillPriceLabel() : formatCurrency(Number(tier.price)),
      }))}
    />;
  }

  const recipeTiers = product.productCategory === 'JAR_EXCHANGE'
    ? product.priceTiers.filter(tier => tier.bundleComponents.length > 0)
    : [];
  const variationSummary = summarizeVariations(variations);
  // A unit becomes part of the inventory ledger once the product has a tier,
  // balance, or transaction. Only a brand-new standard product may correct it.
  const canEditUnit = product.productCategory === 'STANDARD'
    && product.priceTiers.length === 0
    && product.inventoryBalances.length === 0
    && product.inventoryTransactions.length === 0;

  const eligible = product.productCategory === 'STANDARD' && ['active', 'draft'].includes(product.status);
  const settings = supplySettings(product);
  const editableSupply = eligible && (user?.role === 'admin' || user?.role === 'warehouse');
  const source = resolvePurchaseSource(product.notes, product.vendor?.status === 'active' ? product.vendor.notes : null);
  const activeTiers = variations.filter(tier => tier.status === 'active');
  const costs = [...new Set(activeTiers.map(tier => tier.cost))];
  const settlement = costs.length === 1 && costs[0] != null ? formatCurrency(costs[0]) : costs.length > 1 ? '依規格' : variations.length ? '—' : formatCurrency(product.cost);
  const wearable = variations.length > 0 && variations.every(tier => / \/ (?:XS|S|M|L|XL|XXL|2XL|3XL)$/.test(tier.variantName ?? ''));
  const wearSizes = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', '3XL'];
  const wearRows = wearable ? variations.map(tier => {
    const [style, size] = tier.variantName!.split(/ \/ (?=[^/]+$)/);
    return { tier, style, size };
  }).sort((a, b) => (a.tier.sku ?? '').replace(/-[^-]+$/, '').localeCompare((b.tier.sku ?? '').replace(/-[^-]+$/, ''))
    || a.style.localeCompare(b.style, 'zh-TW') || wearSizes.indexOf(a.size) - wearSizes.indexOf(b.size)) : [];

  return (
    <>
      <ProductDetailLayout count={variationSummary.count}
        header={<header className="mb-5 sm:mb-7">
          <nav aria-label="麵包屑" className="text-sm text-muted-foreground">
            <Link className="font-medium text-foreground hover:underline" href="/products">商品</Link>
            <span className="px-2">/</span>{product.productId}
          </nav>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <h1 className="min-w-0 break-words text-2xl font-bold tracking-tight sm:text-3xl xl:text-4xl">{product.name}</h1>
            <ProductDetailSave />
          </div>
        </header>}
        summary={<dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-4">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 bg-card p-3 sm:px-4 sm:py-5"><dt className="text-sm text-muted-foreground">供應商</dt><dd className="min-w-0 break-words font-medium">
            {product.vendor ? <Link className="hover:underline" href={`/vendors/${product.vendor.id}`}>{product.vendor.name}</Link> : '—'}
          </dd></div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 bg-card p-3 sm:px-4 sm:py-5"><dt className="text-sm text-muted-foreground">貨源</dt><dd className="flex min-w-0 flex-wrap items-center gap-2">
            {settings.links.byLine ? <>
              <span className="font-semibold">{settings.links.lineReady ? 'LINE 叫貨' : 'LINE 對象待補'}</span>
              {settings.links.contactIsLine && settings.links.contact && <a className="underline" href={settings.links.contact} target="_blank" rel="noopener noreferrer">開啟 LINE</a>}
              {settings.links.direct && <a className="underline" href={settings.links.direct} target="_blank" rel="noopener noreferrer">商品參考頁</a>}
            </> : source.url || settings.links.direct ? <Button asChild size="sm" variant="outline"><a href={settings.links.direct ?? source.url!} target="_blank" rel="noopener noreferrer">{!settings.links.direct && source.isLine ? '開啟 LINE' : '前往購買'}</a></Button>
              : <span className="text-sm text-muted-foreground">連結待填</span>}
          </dd></div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 bg-card p-3 sm:px-4 sm:py-5"><dt className="text-sm text-muted-foreground">售價</dt><dd className="min-w-0 break-words font-medium">{product.productCategory === 'JAR_EXCHANGE' ? refillPriceLabel() : variations.length ? variationSummary.priceRange : formatCurrency(product.price)}</dd></div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 bg-card p-3 sm:px-4 sm:py-5"><dt className="text-sm text-muted-foreground">{product.vendor?.supplierConsignmentEnabled ? '每件結算' : '成本'}</dt><dd className="min-w-0 break-words font-medium">{settlement}</dd></div>
        </dl>}
        purchasing={editableSupply && <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold">叫貨與進貨規格</h2>
            <Link href={'/inventory/supply?product=' + encodeURIComponent(product.id)} className="text-sm font-medium underline">查看備貨與貨源</Link>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <span>供應商　{product.vendor?.status === 'active' ? product.vendor.name : '請先於商品資訊選擇供應商'}</span>
            {product.vendor?.status === 'active' && <a className="font-semibold underline" href={'/inventory/supply?tab=vendors&vendor=' + encodeURIComponent(product.vendor.id)}>廠商表單與合併叫貨</a>}
            {settings.rule && <span>{describePurchaseRule(settings.rule)}</span>}
          </div>
          <SupplyEditor row={settings} reference={product.vendor?.status === 'active'
            ? purchaseUnitReference({ sku: product.sku, sourceSku: product.sourceSku, name: product.name, unit: product.unit, vendorName: product.vendor.name }) : null} />
        </>}
        variants={<div className="space-y-5">
        {variantInventory.length > 0 ? <VariantInventoryTable rows={variantInventory} /> : null}

        {wearable && <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader className="bg-muted"><TableRow className="border-border">
              <TableHead>款式</TableHead><TableHead>尺寸</TableHead><TableHead>售價</TableHead>
              <TableHead>{product.vendor?.supplierConsignmentEnabled ? '每件結算' : '成本'}</TableHead>
            </TableRow></TableHeader>
            <TableBody>{wearRows.map(({ tier, style, size }) => <TableRow key={tier.id}>
              <TableCell>{style}{tier.status !== 'active' && <span className="ml-2 text-xs text-muted-foreground">停用</span>}</TableCell>
              <TableCell>{size}</TableCell><TableCell>{formatCurrency(tier.price)}</TableCell>
              <TableCell>{tier.cost == null ? '—' : formatCurrency(tier.cost)}</TableCell>
            </TableRow>)}</TableBody>
          </Table>
        </div>}
        <details open={!wearable}>
          <summary className="cursor-pointer text-sm font-semibold">管理規格</summary>
        <div
          id="product-variants"
          className="scroll-mt-28 rounded-2xl target:ring-4 target:ring-foreground/10"
        >
          <SectionCard
            title="商品規格"
            description="重量、售價與成本"
            icon={Layers}
            contentClassName="pt-6"
          >
            <PriceTierManager
              productId={product.id}
              isRefill={product.productCategory === 'JAR_EXCHANGE'}
              productUnit={product.unit}
              productSourceSku={product.sourceSku}
              tiers={variations}
            />
          </SectionCard>
        </div>
        </details>
        </div>}
        information={<>
        <Suspense fallback={<p className="text-sm text-muted-foreground">讀取 Shopify 商品分類…</p>}>
          <ShopifyPimPanel productId={product.id} tiers={product.priceTiers.map(tier=>({status:tier.status,shopifyVariantId:tier.shopifyVariantId}))} />
        </Suspense>
        <section aria-label="基本資料" className="rounded-lg border border-border bg-card p-4 sm:p-5">
          <ProductForm
            key={`${product.id}:${product.updatedAt.toISOString()}:${product.commercialTermsVersion ?? 0}`}
            layout="studio"
            formId="hq-product-details"
            productType="variable"
            product={{
              id: product.id,
              productId: product.productId,
              sku: product.sku,
              name: product.name,
              category: product.category,
              style: product.style,
              unit: product.unit,
              price: Number(product.price),
              cost: Number(product.cost),
              reorderPoint: product.reorderPoint,
              status: product.status,
              vendorId: product.vendorId,
              notes: visibleProductNotes(product.notes),
              purchaseUrl: purchaseSource(product.notes).url,
              version: product.updatedAt.toISOString(),
              defaultTemperature: product.defaultTemperature,
              inventorySourceProductId: product.inventorySourceProductId,
              usesInventoryRecipe: recipeTiers.length > 0,
              productCategory: product.productCategory,
              businessTier: product.businessTier,
              defaultConsignmentCommissionMode: product.defaultConsignmentCommissionMode,
              defaultConsignmentCommissionValue: product.defaultConsignmentCommissionValue,
              defaultWholesaleUnitPrice: product.defaultWholesaleUnitPrice,
              consignmentEnabled: product.consignmentEnabled,
              wholesaleEnabled: product.wholesaleEnabled,
              jarExchangeEnabled: product.jarExchangeEnabled,
              commercialTermsVersion: product.commercialTermsVersion,
            }}
            vendors={vendors}
            inventorySources={inventorySources}
            variationCount={product.priceTiers.length}
            canEditUnit={canEditUnit}
            saveAction={updateProduct}
            deleteAction={deleteProduct}
          />
        </section>

        <details className="group rounded-2xl border bg-card">
          <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 font-semibold">
            供應與庫存
            <span className="text-sm font-normal text-muted-foreground group-open:hidden">展開</span>
            <span className="hidden text-sm font-normal text-muted-foreground group-open:inline">收合</span>
          </summary>
          <div className="space-y-6 border-t px-5 py-5">
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              廠商
            </p>
            {product.vendor ? (
              <VendorInfoCard
                productNotes={product.notes}
                vendor={{
                  id: product.vendor.id,
                  vendorId: product.vendor.vendorId,
                  name: product.vendor.name,
                  contactName: product.vendor.contactName,
                  phone: product.vendor.phone,
                  email: product.vendor.email,
                  address: product.vendor.address,
                  paymentTerms: product.vendor.paymentTerms,
                  notes: visibleVendorNotes(product.vendor.notes),
                  status: product.vendor.status,
                }}
              />
            ) : (
              <p className="rounded-xl border border-dashed bg-muted/20 px-4 py-6 text-sm text-muted-foreground">
                尚未指定廠商
              </p>
            )}
          </div>

          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              {recipeTiers.length ? '出貨扣庫存配方' : product.productCategory === 'JAR_EXCHANGE' ? '來源單品庫存' : '各倉庫庫存'}
            </p>
            {recipeTiers.length > 0 ? (
              <ul className="space-y-2 text-sm">
                {recipeTiers.map(tier => (
                  <li key={tier.id}>
                    每罐扣除 {tier.bundleComponents.map(({ componentProduct, gramsPerPack }) => (
                      <Link key={componentProduct.id} className="mr-2 underline" href={`/products/${componentProduct.id}`}>
                        {componentProduct.name} {gramsPerPack}g
                      </Link>
                    ))}
                  </li>
                ))}
              </ul>
            ) : product.productCategory === 'JAR_EXCHANGE' ? <p className="text-sm">{product.inventorySourceProduct ? <Link className="underline" href={`/products/${product.inventorySourceProduct.id}`}>{product.inventorySourceProduct.name} · {product.inventorySourceProduct.sku}</Link> : '尚未設定庫存來源，無法出貨'}；換罐本身不另計庫存。</p> : null}
            {recipeTiers.length === 0 ? <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>倉庫</TableHead>
                  <TableHead>代碼</TableHead>
                  <TableHead className="text-right">數量</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(product.productCategory === 'JAR_EXCHANGE' ? product.inventorySourceProduct?.inventoryBalances ?? [] : product.inventoryBalances).map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="font-medium">{b.warehouse.name}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {b.warehouse.code}
                    </TableCell>
                    <TableCell className="text-right">{formatNumber(b.quantity)} {b.unit ?? "（舊數字）"}<div className="text-xs text-muted-foreground">最近盤點：{b.lastCountedAt ? b.lastCountedAt.toISOString().slice(0, 10) : "尚未盤點"}</div></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table> : null}
          </div>
          </div>
        </details>

        <details className="group rounded-2xl border bg-card">
          <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 font-semibold">
            {product.productCategory === 'JAR_EXCHANGE' ? '歷史獨立換罐庫存紀錄（保留查核）' : '庫存紀錄'}
            <span className="text-sm font-normal text-muted-foreground">最新 12 筆</span>
          </summary>
          <div className="overflow-x-auto border-t px-5 py-5">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>異動單號</TableHead>
                <TableHead>類型</TableHead>
                <TableHead>倉庫</TableHead>
                <TableHead className="text-right">數量</TableHead>
                <TableHead>關聯</TableHead>
                <TableHead>時間</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {product.inventoryTransactions.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="font-mono text-xs">{t.txnNumber}</TableCell>
                  <TableCell>
                    <StatusBadge kind="inventory" value={t.type} />
                  </TableCell>
                  <TableCell className="text-sm">{t.warehouse.name}</TableCell>
                  <TableCell className="text-right">{formatNumber(t.quantity)} {t.unit ?? "（舊紀錄）"}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {t.reference ?? '-'}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDateTime(t.createdAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        </details>
        </>}
      />
    </>
  );
}

type VariantInventoryRow = {
  id: string; name: string; sourceName?: string;
  balances: { warehouse: string; quantity: number; unit: string }[];
  transactions: { id: string; type: string; quantity: number; unit: string; reference: string; createdAt: string }[];
};
function VariantInventoryTable({ rows }: { rows: VariantInventoryRow[] }) {
  const labels: Record<string,string> = { opening: '期初設定', sales_out: '出貨扣帳', return_in: '取消／退貨回補' };
  return <SectionCard title="香氣庫存" description="同香氣的單買與聯名組共用數量；每售出一份扣一顆，雞排沿用接單現做規則">
    <div className="overflow-x-auto">
      <Table><TableHeader><TableRow><TableHead>香氣</TableHead><TableHead>倉庫</TableHead><TableHead className="text-right">可用數量</TableHead></TableRow></TableHeader>
      <TableBody>{rows.flatMap(row => row.balances.length ? row.balances.map(b => <TableRow key={row.id+b.warehouse}><TableCell>{row.name}{row.sourceName ? <span className="block text-xs text-muted-foreground">共用 {row.sourceName}</span> : null}</TableCell><TableCell>{b.warehouse}</TableCell><TableCell className="text-right">{formatNumber(b.quantity)} {b.unit}{b.quantity < 0 ? '（待補庫）' : ''}</TableCell></TableRow>) : [<TableRow key={row.id}><TableCell>{row.name}</TableCell><TableCell colSpan={2}>尚未設定期初庫存</TableCell></TableRow>])}</TableBody></Table>
    </div>
    <details className="mt-4 rounded-xl border p-4"><summary className="cursor-pointer font-semibold">規格庫存異動紀錄</summary>
      <div className="mt-3 overflow-x-auto"><Table><TableHeader><TableRow><TableHead>香氣</TableHead><TableHead>類型</TableHead><TableHead>數量</TableHead><TableHead>來源</TableHead><TableHead>時間</TableHead></TableRow></TableHeader>
      <TableBody>{rows.flatMap(row => row.transactions.map(tx => <TableRow key={row.id+tx.id}><TableCell>{row.name}</TableCell><TableCell>{labels[tx.type] ?? tx.type}</TableCell><TableCell>{tx.quantity} {tx.unit}</TableCell><TableCell className="break-all">{tx.reference}</TableCell><TableCell>{tx.createdAt}</TableCell></TableRow>))}</TableBody></Table></div>
    </details>
  </SectionCard>;
}

