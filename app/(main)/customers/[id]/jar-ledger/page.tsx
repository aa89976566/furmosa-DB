import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { issueCard, readTrace, windowConfig } from '@/lib/line/preview-point-window';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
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
import { formatDateTime } from '@/lib/format';
import { ledgerSourceLabel } from '@/lib/jar-exchange/labels';
import { readPreviewLedger } from '@/lib/jar-exchange/preview-ledger';
import { previewChatOrders } from '@/lib/line/refill-chat-orders';

export const dynamic = 'force-dynamic';

export default async function CustomerJarLedgerPage(
  props: {
    params: Promise<{ id: string }>;
  }
) {
  const params = await props.params;
  const customer = await prisma.customer.findUnique({
    where: { id: params.id },
    select: { id: true, name: true, customerId: true },
  });
  if (!customer) notFound();

  const [ledger, check] = await Promise.all([
    prisma.memberPointsLedger.findMany({
      where: { customerId: customer.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
    }),
    readPreviewLedger(prisma, customer).catch(() => null),
  ]);
  const canTest = customer.customerId === 'furmosa-9903' && !!check && !!windowConfig();
  const trace = canTest ? await readTrace() : null;
  async function sendTestCard() {
    'use server';
    await issueCard();
    revalidatePath('/customers/[id]/jar-ledger','page');
  }
  const preview = check ? await measureReceipt(customer.id).catch(() => null) : null;

  return (
    <>
      <PageHeader
        title="點數帳本"
        description={
          <span>
            {customer.name}
            <span className="ml-2 font-mono text-xs text-muted-foreground">
              {customer.customerId}
            </span>
          </span>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" asChild>
              <Link href={`/customers/${customer.id}/points/adjust`}>調整點數</Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/customers/${customer.id}`}>
                <ArrowLeft className="mr-1 h-4 w-4" />
                返回客戶
              </Link>
            </Button>
          </div>
        }
      />
      <div className="mx-auto max-w-3xl space-y-6 p-6">
        {canTest && <SectionCard title="手機點數計時 · 僅供獨立測試" tone="supply">
          <p>匠寵｜付款測試 @333huqke · furmosa-9903 · 好好寵物美容</p>
          {trace ? trace.map(t => <p key={t.source}>點數查詢 · {t.source === 'earned' ? '集點成功' : '已集過'} · {t.state} {t.timing}</p>) :
            <form action={sendTestCard}><Button type="submit">傳送兩張點數示範卡</Button></form>}
        </SectionCard>}
        {check && (
          <SectionCard title="測試訂單末碼 4so6 · 點數核對" tone="supply">
            {preview && <p className="mb-3 text-sm text-muted-foreground">
              LINE 摘要測試 · {preview.summary} · 產生卡片 {preview.ms} 毫秒（未發送）
            </p>}
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              {Object.entries({
                本單入本店點數: check.credited,
                本店兌券扣點: check.coupon,
                其他未歸店加點: check.unassigned,
                其中人工加點: check.manual,
                本店確認淨額: check.net,
                未確認扣點保留: check.held,
                本店目前可用: check.available,
                會員總帳餘額: check.total,
              }).map(([label, amount]) => (
                <div key={label} className="flex items-center justify-between gap-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-medium tabular-nums">{amount} 點</dd>
                </div>
              ))}
            </dl>
          </SectionCard>
        )}
        <SectionCard title={`流水明細（${ledger.length} 筆）`} tone="supply">
          {ledger.length === 0 ? (
            <p className="text-sm text-muted-foreground">尚無點數流水</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>來源</TableHead>
                  <TableHead>備註</TableHead>
                  <TableHead className="text-right">變動</TableHead>
                  <TableHead className="text-right">餘額</TableHead>
                  <TableHead>時間</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ledger.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>{ledgerSourceLabel[e.sourceType] ?? e.sourceType}</TableCell>
                    <TableCell className="max-w-[200px] truncate text-muted-foreground">
                      {e.note ?? '—'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {e.pointsChange > 0 ? '+' : ''}
                      {e.pointsChange}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{e.balanceAfter}</TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDateTime(e.createdAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </SectionCard>
      </div>
    </>
  );
}

// Server-only HQ check. Verify the same full receipt and linked member before
// timing the real chat lookup. No webhook event, token, message send or writes.
async function measureReceipt(customerId: string) {
  const ref = await prisma.refillOrder.findUnique({
    where: { id: 'cmxqsytas0002yzwn1p5i4so6', customerId, status: 'completed' },
    select: { id: true, customer: { select: { lineUserId: true } } },
  });
  if (!ref?.customer.lineUserId) return null;
  const started = performance.now();
  const messages = await previewChatOrders(ref.customer.lineUserId, new URLSearchParams({
    jd: 'fm_refill_orders', tail: ref.id.slice(-4),
  }));
  const ms = Math.round(performance.now() - started);
  const card = messages?.[0];
  if (card?.type !== 'flex' || card.contents.type !== 'bubble' ||
      !JSON.stringify(card.contents).includes('?orderId=' + ref.id + '"')) return null;
  return { summary: card.altText, ms };
}
