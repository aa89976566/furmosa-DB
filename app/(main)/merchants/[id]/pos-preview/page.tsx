import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { readHqPosPreview } from '@/lib/pos/hq-preview-access';
import { loadMerchantInventory } from '@/lib/pos/load-inventory';
import { loadMerchantRestockProgress } from '@/lib/pos/load-restock-progress';
import { posRestockProgressStatusLabel } from '@/lib/pos/restock-progress-status';
import { restockRequestTypeLabel, restockStatusLabelForHq } from '@/lib/restock-request/constants';
import { MerchantSection, MerchantWorkspace } from '@/components/merchants/merchant-ui';
import { HqPosPreviewInventory } from '@/components/merchants/hq-pos-preview-inventory';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'POS 唯讀預覽 · Furmosa HQ' };

export default async function HqMerchantPosPreviewPage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const result = await readHqPosPreview(
    await getCurrentUser(),
    async (userId) => (await prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    }))?.role,
    async () => {
      const merchant = await prisma.merchant.findUnique({
        where: { id },
        select: { id: true, name: true, merchantId: true },
      });
      if (!merchant) return null;
      const [items, rows] = await Promise.all([
        loadMerchantInventory(merchant.id),
        loadMerchantRestockProgress(merchant.id),
      ]);
      return { merchant, items, rows };
    },
  );
  if (!result.allowed || !result.data) notFound();
  const { merchant, items, rows } = result.data;

  return (
    <MerchantWorkspace>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-semibold">POS 唯讀預覽</h2>
            <Badge variant="outline">僅 HQ 管理員</Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {merchant.name} · {merchant.merchantId} · 同一 POS 資料來源，不會登入店家或變更資料。
          </p>
        </div>
        <Button variant="outline" size="sm" asChild>
          <Link href={`/merchants/${merchant.id}`}>返回店家總覽</Link>
        </Button>
      </div>
      <HqPosPreviewInventory items={items} />
      <MerchantSection title="補貨單" description="最新 50 筆，與 POS 顯示的補貨進度一致。">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">還沒有補貨申請。</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-medium">{restockRequestTypeLabel(row.requestType)}</p>
                  <p className="text-xs text-muted-foreground">
                    {row.id.slice(0, 8).toUpperCase()} · {row.createdAt.toLocaleString('zh-TW')}
                    {row.expectedArrivalDate ? ` · 預計到貨 ${row.expectedArrivalDate.toLocaleDateString('zh-TW')}` : ''}
                  </p>
                </div>
                <div className="text-right">
                  <Badge variant="secondary">{posRestockProgressStatusLabel(row.status, row.shipment?.status)}</Badge>
                  <p className="mt-1 text-xs text-muted-foreground">HQ：{restockStatusLabelForHq(row.status)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </MerchantSection>
    </MerchantWorkspace>
  );
}
