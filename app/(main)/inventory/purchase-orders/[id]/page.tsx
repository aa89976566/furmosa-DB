import { getCurrentUser } from '@/lib/auth';
import { CancelPurchaseOrderForm } from '../cancel-form';
import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { ReceiptQuantity } from '../receipt-quantity';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatNumber } from '@/lib/format';
import { formatPurchaseMoney, purchaseLineReceived } from '@/lib/inventory/purchase-presentation';
import { confirmPurchaseOrderReceipt, uploadPurchaseOrderAttachment } from '../actions';
import { formatTaipeiCalendarDate } from '@/lib/inventory/purchase-orders';

export const dynamic = 'force-dynamic';

export default async function PurchaseOrderDetailPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string; error?: string; uploaded?: string; submissionKey?: string }> }) {
  const [{ id }, query] = await Promise.all([props.params, props.searchParams]);
  const order = await prisma.purchaseOrder.findUnique({ where: { id }, include: {
    vendor: { select: { name: true } }, warehouse: { select: { name: true } }, receipt: { include: { items: true } }, receipts: { include: { items: true } },
    items: { orderBy: { lineNumber: 'asc' } }, attachments: { select: { id: true, fileName: true, sizeBytes: true } },
  } });
  if (!order) notFound();
  const user = await getCurrentUser();
  const canCancel = Boolean(user && ['admin','warehouse','finance'].includes(user.role));
  const pending = order.status === 'pending_receipt';
  const receipts = [...new Map([...(order.receipt ? [order.receipt] : []), ...order.receipts].map(r => [r.id,r])).values()];
  const received = (item: typeof order.items[number]) => purchaseLineReceived(order.id, item, receipts);

  return <div className="mx-auto max-w-6xl space-y-3 p-3 pb-32 md:p-6">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <Link href="/inventory/purchases?view=pending" className="py-2 text-sm text-primary hover:underline">‹ 返回待收貨</Link>
      <span className="text-xs text-muted-foreground">採購單 {order.orderNumber}</span>
    </header>
    <div className="flex flex-wrap items-center gap-2">
      <h1 className="text-xl font-semibold">{order.vendor?.name ?? '未指定供應商'}</h1>
      <Badge variant={pending ? 'warning' : 'success'}>{pending ? receipts.length ? '部分到貨' : '尚未入庫' : order.status === 'received' ? '已入庫' : '已作廢'}</Badge>
      <span className="text-sm text-muted-foreground">{order.warehouse.name}</span>
      <strong className="ml-auto">{formatPurchaseMoney(Number(order.totalAmount))}</strong>
    </div>
      {query.created && receipts.length === 0 && pending ? <p role="status" className="rounded-xl border border-primary/20 bg-primary/10 px-4 py-3 text-sm font-medium text-primary">採購單已建立；庫存與平均成本尚未變更。</p> : null}
      {query.uploaded ? <p role="status" className="rounded-xl border border-primary/20 bg-primary/10 px-4 py-3 text-sm font-medium">單據照片已儲存。</p> : null}
      {query.error ? <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{query.error}</p> : null}
    {order.note && <p className="whitespace-pre-wrap break-words border-l-2 border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-950">備註 · {order.note}</p>}
        <form action={confirmPurchaseOrderReceipt}>
          <input type="hidden" name="purchaseOrderId" value={order.id} /><input type="hidden" name="submissionKey" value={query.submissionKey && /^[0-9a-f-]{36}$/i.test(query.submissionKey) ? query.submissionKey : randomUUID()} />
      <table className="w-full table-fixed border-collapse text-right text-xs tabular-nums sm:text-sm">
        <caption className="pb-2 text-left text-sm text-muted-foreground">{pending ? '只填本次實收，未到貨留空。按 Enter 換到下一項。' : '收貨明細'}</caption>
        <thead className="bg-muted text-xs text-muted-foreground sm:text-sm">
          <tr>{['商品', '訂購', '已收', '待收', pending ? '本次實收' : '狀態'].map((title,i) =>
            <th key={title} scope="col" className={i === 0 ? 'w-[30%] p-1 text-left sm:w-[44%]' : i === 4 ? 'w-[28%] pr-1 sm:w-[18%]' : 'pr-1'}>{title}</th>)}</tr>
        </thead>
        <tbody>{order.items.map(item => {
          const done = received(item);
          const remaining = item.quantityGrams - done;
          return <tr key={item.id} className="border-b [overflow-wrap:anywhere] hover:bg-muted/30 focus-within:bg-emerald-50/50">
            <th scope="row" className="p-1 text-left text-xs font-medium sm:p-2 sm:text-sm">{item.productName}<span className="block text-xs font-normal text-muted-foreground">{item.sku}</span></th>
            {[item.quantityGrams, done, remaining].map((n,i) => <td key={i} className="pr-1">{formatNumber(n)}<small className="block text-muted-foreground sm:ml-1 sm:inline">{item.unit}</small></td>)}
            <td className="scroll-mb-28 py-1 pr-1">{pending && remaining > 0 ? <div className="flex items-center justify-end gap-1">
              <input type="hidden" name="lineId" value={item.id} />
              <ReceiptQuantity product={item.productName} unit={item.unit} remaining={remaining} />
              <small>{item.unit}</small>
            </div> : remaining === 0 ? '已收齊' : '不可收貨'}</td>
          </tr>;
        })}</tbody>
      </table>
      {pending && <div className="fixed inset-x-0 bottom-0 z-10 px-3 md:px-0 flex flex-wrap items-center justify-end gap-1 border-t bg-background py-2 pb-[max(8px,env(safe-area-inset-bottom))] md:static md:gap-3">
        <p className="text-xs text-muted-foreground">確認後才會更新庫存與平均成本。</p>
        <Button type="submit" className="min-h-11 w-full md:w-auto">確認本次實收並入庫</Button>
      </div>}
    </form>
      {order.status === 'cancelled' ? <Card className="p-5"><h2 className="font-semibold">作廢原因</h2><p className="mt-2 whitespace-pre-wrap">{order.cancelReason}</p></Card> : null}
    <details className="border-t text-sm">
      <summary className="cursor-pointer py-3">採購資料與附件（{order.attachments.length}）</summary>
      <p className="mb-2">提醒日 {formatTaipeiCalendarDate(order.remindFromDate)} {order.supplierDocumentNumber && ' · 供應商單號 ' + order.supplierDocumentNumber}</p>
      <Card className="space-y-3 p-5"><h2 className="font-semibold">單據附件</h2>{order.attachments.length ? order.attachments.map(file => <Button key={file.id} variant="outline" className="w-full justify-between" asChild><a href={`/inventory/purchase-orders/${order.id}/attachments/${file.id}`} target="_blank" rel="noreferrer"><span className="truncate">{file.fileName}</span><span>{Math.ceil(file.sizeBytes/1024)} KB</span></a></Button>) : <p className="text-sm text-muted-foreground">未上傳單據。</p>}
        {pending ? <form action={uploadPurchaseOrderAttachment} encType="multipart/form-data" className="space-y-2 border-t pt-3">
          <input type="hidden" name="purchaseOrderId" value={order.id} />
          <label className="block text-sm font-medium" htmlFor="purchase-order-attachments">補上訂單照片／單據</label>
          <input id="purchase-order-attachments" name="attachments" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple required className="block w-full text-sm" />
          <p className="text-xs text-muted-foreground">最多 3 份，每份不超過 5MB；上傳不會影響庫存。</p>
          <Button type="submit" variant="outline">上傳照片</Button>
        </form> : null}</Card>
    </details>
      {receipts.length ? <details className="border-t text-sm"><summary className="cursor-pointer py-3">收貨紀錄（{receipts.length}）</summary>{receipts.map(receipt => <Link key={receipt.id} className="block text-primary underline" href={`/inventory/purchases/${receipt.id}`}>{receipt.receiptNumber}</Link>)}</details> : null}
    {pending && receipts.length === 0 && canCancel && <details className="border-t text-sm"><summary className="cursor-pointer py-3">作廢採購單</summary><CancelPurchaseOrderForm id={order.id} /></details>}
  </div>;
}
