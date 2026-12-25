import { getCurrentUser } from '@/lib/auth';
import { COUNT_ROLES } from '@/lib/inventory/workbench';
import Link from 'next/link';
import { prisma } from '@/lib/prisma';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { redirect } from 'next/navigation';
import { loadVendorBatchOrder } from '@/lib/inventory/vendor-batch-order';
import { createPendingPurchaseOrder } from '../actions';
import { BatchPurchaseOrderForm } from './batch-purchase-order-form';
import { formatTaipeiCalendarDate, isPurchaseOrderUnit } from '@/lib/inventory/purchase-orders';

export const dynamic = 'force-dynamic';

export default async function NewPurchaseOrderPage(props: { searchParams: Promise<{ error?: string; productId?: string; quantityGrams?: string; pieces?: string; vendor?: string; batch?: string }> }) {
  const user = await getCurrentUser();
  if (!user || !COUNT_ROLES.includes(user.role)) return <>
    <PageHeader title="新增進貨" description="此操作需要進貨入庫權限。" />
    <div className="space-y-4 p-4 md:p-6"><p role="alert" className="rounded-xl border p-4 text-sm">目前帳號沒有新增進貨權限。若剛調整權限，請先登出再登入。仍無法操作時，請聯絡管理員。</p><Button asChild variant="outline"><Link href="/inventory">返回庫存</Link></Button></div>
  </>;
  const query = await props.searchParams;
  const batch = query.batch !== undefined || query.vendor !== undefined
    ? await loadVendorBatchOrder(prisma, user, query.vendor ?? '', query.batch ?? '') : null;
  if (batch && 'existing' in batch) redirect(batch.existing);
  if (batch && 'error' in batch) return <>
    <PageHeader title="無法帶入採購單" description="這一批未帶入任何品項，請先核對原叫貨紀錄。" />
    <div className="space-y-4 p-4 md:p-6">
      <p role="alert" className="rounded-xl border p-4 text-sm">{batch.error}</p>
      <Button asChild variant="outline"><Link href="/inventory/supply?tab=vendors">返回合併叫貨</Link></Button>
    </div>
  </>;
  const [vendors, warehouses, products] = await Promise.all([
    batch ? [] : prisma.vendor.findMany({ where: { status: 'active' }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.warehouse.findMany({ orderBy: [{ isDefault: 'desc' }, { name: 'asc' }], select: { id: true, name: true, code: true } }),
    batch ? [] : prisma.product.findMany({ where: { status: { not: 'inactive' }, productCategory: 'STANDARD' }, orderBy: { name: 'asc' }, select: { id: true, name: true, sku: true, unit: true, vendorId: true } }),
  ]);
  const { error } = query;
  const suggestedProduct = products.find(product => product.id === query.productId && isPurchaseOrderUnit(product.unit));
  const amount = Number(suggestedProduct?.unit === '隻' ? query.pieces : query.quantityGrams);
  const suggestedQuantity = suggestedProduct && Number.isSafeInteger(amount) && amount > 0 && amount <= 2147483647 ? amount : undefined;
  const fields = <>
      {error ? <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p> : null}
      {batch && <p className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm">
        已帶入批次 {batch.number} 的全部 {batch.items.length} 項原訂購量。請核對換算數量，填寫各品項總金額後再建立。建立後再核對已點收的數量，確認入庫才會增加庫存。
      </p>}
      {suggestedProduct ? <p className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm">已帶入 {suggestedProduct.name} 的採購建議，請確認數量、供應商與金額後再建立。</p> : null}
      <Card className="grid gap-4 p-5 md:grid-cols-2">
        {batch ? <div className="text-sm font-medium">供應商
          <p className="mt-2 py-2 text-base">{batch.vendorName}</p>
          <input type="hidden" name="vendorId" value={batch.vendorId} />
        </div> : <label className="text-sm font-medium">供應商<select defaultValue={suggestedProduct?.vendorId ?? ''} name="vendorId" className="mt-2 min-h-11 min-w-0 w-full rounded-md border bg-background px-3"><option value="">未指定</option>{vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>}
        <label className="text-sm font-medium">預計入庫倉庫<select defaultValue={batch || suggestedProduct ? warehouses.find(warehouse => warehouse.code === 'WH-MAIN')?.id : undefined} name="warehouseId" required className="mt-2 min-h-11 min-w-0 w-full rounded-md border bg-background px-3">{warehouses.map(w => <option key={w.id} value={w.id}>{w.name} · {w.code}</option>)}</select></label>
        <label className="text-sm font-medium">供應商單號<Input className="mt-2 min-h-11 min-w-0 text-base" name="supplierDocumentNumber" readOnly={!!batch} defaultValue={batch?.number} placeholder="報價單／Invoice 編號" /></label>
        <label className="text-sm font-medium">開始提醒日<Input className="mt-2 min-h-11 min-w-0 text-base" type="date" name="remindFromDate" required defaultValue={formatTaipeiCalendarDate(new Date())} /></label>
      </Card>
      <Card className="overflow-hidden">
        <div className="border-b p-5"><h2 className="text-lg font-semibold">預計到貨商品</h2><p className="mt-1 text-sm text-muted-foreground">確認實收前不會更新庫存。</p></div>
        <div className="divide-y">{Array.from({ length: batch?.items.length ?? 8 }, (_, index) => {
          const line = batch?.items[index];
          return <div key={line?.productId ?? index} className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-[minmax(240px,1fr)_180px_180px]">
            {line ? <div className="min-w-0 text-sm">
              <p className="font-medium">{line.name} · {line.sku}</p>
              <p className="mt-1 text-muted-foreground">原叫貨量 {line.ordered}</p>
              <input type="hidden" name="productId" value={line.productId} />
            </div> : <label className="min-w-0 text-sm">商品<select defaultValue={index === 0 ? suggestedProduct?.id ?? '' : ''} name="productId" className="mt-1 min-h-11 min-w-0 w-full rounded-md border bg-background px-3"><option value="">選擇商品</option>{products.filter(p => isPurchaseOrderUnit(p.unit)).map(p => <option key={p.id} value={p.id}>{p.name} · {p.sku}（{p.unit}）</option>)}</select></label>}
            <label className="text-sm">訂購數量（{line?.unit ?? '依商品單位'}）<Input className="mt-1 min-h-11 min-w-0 text-base" name="quantityGrams" readOnly={!!line} defaultValue={line?.quantity ?? (index === 0 ? suggestedQuantity : undefined)} type="number" min="1" step="1" /></label>
            <label className="text-sm">品項總金額（NT$）<Input className="mt-1 min-h-11 min-w-0 text-base" name="rawAmount" required={!!line} type="number" min="0.01" step="0.01" /></label>
          </div>;
        })}</div>
      </Card>
      <Card className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-5">
        {([['shippingCost','運費'],['packagingCost','包材費'],['processingCost','加工費'],['taxAmount','稅額'],['discountAmount','折扣']] as const).map(([name,label]) => <label key={name} className="text-sm font-medium">{label}（NT$）<Input className="mt-2 min-h-11 min-w-0 text-base" name={name} type="number" min="0" step="0.01" defaultValue="0" required /></label>)}
      </Card>
      <Card className="space-y-4 p-5"><label className="block text-sm font-medium">單據照片／PDF（最多 3 個，每個 5MB）<Input className="mt-2 min-h-11 min-w-0 text-base" name="attachments" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple /></label><label className="block text-sm font-medium">備註<textarea name="note" rows={3} className="mt-2 w-full rounded-md border bg-background px-3 py-2" /></label></Card>
  </>;
  return <>
    <PageHeader title="新增採購單" description="建立後不會增加庫存，到貨後需另行確認實收。" actions={<Button variant="outline" asChild>{batch
      ? <Link href={'/inventory/supply?tab=vendors&vendor=' + encodeURIComponent(batch.vendorId)}>返回合併叫貨</Link>
      : <Link href="/inventory/purchases?view=pending">返回待收貨</Link>}</Button>} />
    {batch ? <BatchPurchaseOrderForm vendorId={batch.vendorId} batchId={batch.id}>{fields}</BatchPurchaseOrderForm>
      : <form action={createPendingPurchaseOrder} className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
        {fields}
        <div className="sticky bottom-4 rounded-2xl border bg-card/95 p-4 shadow-lg backdrop-blur sm:flex sm:items-center sm:justify-between"><p className="mb-3 text-sm font-medium text-warning sm:mb-0">建立採購單不會更新庫存。</p><Button size="lg" type="submit">建立採購單</Button></div>
      </form>}
  </>;
}
