import { notFound, redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/page-header';
import { SectionCard } from '@/components/shared/section-card';
import { Button } from '@/components/ui/button';
import { ArrowLeft } from 'lucide-react';
import { MerchantAdjustWorkspace } from '@/components/merchants/merchant-adjust-workspace';
import {
  loadActiveMerchantProductCatalog,
  merchantSuggestedUnitPrice,
} from '@/lib/merchant-product-catalog';
import { resolveProductWeightLabel } from '@/lib/product-label';
import { loadMerchantStockSnapshot, loadUnpostedMerchantRestocks } from '@/lib/merchant-operation-options';
import { confirmHaohaoCount, countNames, haohaoCountStatus } from '@/lib/merchants/haohao-preview-count';

export const dynamic = 'force-dynamic';

export default async function MerchantAdjustPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams?: Promise<{ countFailed?: string }>;
  }
) {
  const params = await props.params;
  const [catalog, stockSnapshot, unpostedRestocks, countStatus] = await Promise.all([
    loadActiveMerchantProductCatalog(params.id),
    loadMerchantStockSnapshot(params.id),
    loadUnpostedMerchantRestocks(params.id),
    haohaoCountStatus(params.id),
  ]);
  if (!catalog) notFound();

  const { merchant, products, ruleByProduct, stockByProduct, consignedProductIds } = catalog;
  const merchantId = merchant.id;
  const countFailed = (await props.searchParams)?.countFailed === '1';

  async function submitCount(form: FormData) {
    'use server';
    const path = `/merchants/${merchantId}`;
    try {
      await confirmHaohaoCount(merchantId, form);
    } catch {
      redirect(`${path}/adjust?countFailed=1`);
    }
    for (const route of [path, `${path}/adjust`, `${path}/ledger`, '/merchants/adjust', '/merchants/stock']) {
      revalidatePath(route);
    }
    redirect(`${path}/adjust`);
  }

  const productOptions = products.map((product) => {
    const rule = ruleByProduct.get(product.id);
    return {
      id: product.id,
      name: product.name,
      sku: product.sku,
      isConsigned: consignedProductIds.has(product.id),
      currentStock: stockByProduct.get(product.id) ?? 0,
      suggestedPrice: merchantSuggestedUnitPrice(product, rule),
      commissionMode: rule?.commissionMode ?? null,
      commissionValue: rule?.commissionValue ?? null,
      weightLabel: resolveProductWeightLabel(product.name, product.priceTiers),
      priceTiers: product.priceTiers.map((tier) => ({
        id: tier.id,
        weightGrams: tier.weightGrams,
        unit: tier.unit,
        unitQty: tier.unitQty,
        price: tier.price,
        notes: tier.notes,
      })),
    };
  });

  return (
    <>
      <PageHeader
        title={`清點：${merchant.name}`}
        description="點庫存數字輸入現場剩餘數量；變少預設記售出，變多預設記補登進貨"
        actions={
          <Button variant="outline" size="sm" asChild>
            <Link href={`/merchants/${merchant.id}`}>
              <ArrowLeft className="mr-1 h-4 w-4" />
              返回
            </Link>
          </Button>
        }
      />
      <div className="space-y-4 p-6">
        {countStatus !== 'hidden' && (
          <SectionCard title="好好寵物美容 · 已送達寄賣盤點" description={`${countNames}，各 1 件，共 6 件。`}>
            {countStatus === 'ready' && (
              <form action={submitCount} className="space-y-3 pt-3">
                <p className="text-sm">只登記現有數量。商品尚未定價，維持下架，不產生出貨、銷售或分潤。</p>
                {countFailed && <p role="alert">未能確認盤點結果，請先核對動作流水。</p>}
                <Button type="submit" name="confirm" value="count-six">確認盤點 6 項各 1 件</Button>
              </form>
            )}
            {countStatus === 'modules' && <p>請先確認寄賣與換罐兩項合作模組均已生效。</p>}
            {countStatus === 'conflict' && <p>已有相近商品或部分紀錄，已停止整批盤點，請先核對品項。</p>}
            {countStatus === 'done' && <p role="status">本批已盤點。<Link className="underline" href={`/merchants/${merchantId}/ledger`}>查看動作流水</Link></p>}
          </SectionCard>
        )}
        <SectionCard title="清點庫存" description="就地展開輸入現場數量，完成後 5 秒內可撤銷">
          <MerchantAdjustWorkspace
            merchants={[
              {
                id: merchant.id,
                name: merchant.name,
                merchantId: merchant.merchantId,
              },
            ]}
            selectedMerchantId={merchant.id}
            selectedMerchantLabel={`${merchant.name}（${merchant.merchantId}）`}
            stockRows={stockSnapshot ?? []}
            unpostedRestocks={unpostedRestocks}
            products={productOptions}
          />
        </SectionCard>
      </div>
    </>
  );
}
