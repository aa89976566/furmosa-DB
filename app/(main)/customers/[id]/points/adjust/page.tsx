import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, BookOpen } from 'lucide-react';
import { prisma } from '@/lib/prisma';
import { getCurrentUser } from '@/lib/auth';
import { canAdjustMemberPoints } from '@/lib/jar-exchange/manual-points';
import { getStorePointsBalance, resolveMemberPointsStore } from '@/lib/jar-exchange/store-points';
import { ledgerSourceLabel } from '@/lib/jar-exchange/labels';
import { formatDateTime, formatNumber } from '@/lib/format';
import { PageHeader } from '@/components/shared/page-header';
import { SectionCard } from '@/components/shared/section-card';
import { MemberPointsAdjustmentForm } from '@/components/jar-exchange/member-points-adjustment-form';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export const dynamic = 'force-dynamic';

export default async function AdjustCustomerPointsPage(
  props: {
    params: Promise<{ id: string }>;
  }
) {
  const params = await props.params;
  const [actor, customer, ledger] = await Promise.all([
    getCurrentUser(),
    prisma.customer.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        name: true,
        customerId: true,
        lineDisplay: true,
        lineUserId: true,
      },
    }),
    prisma.memberPointsLedger.findMany({
      where: { customerId: params.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
      include: { createdBy: { select: { name: true } } },
    }),
  ]);

  if (!customer) notFound();
  const authorized = Boolean(actor && canAdjustMemberPoints(actor.role));
  const binding = authorized ? await resolveMemberPointsStore(prisma, customer.id) : null;
  const [currentBalance, store, merchant] = binding ? await Promise.all([
    getStorePointsBalance(prisma, customer.id, binding.storeKey),
    prisma.store.findUnique({ where: { id: binding.storeKey }, select: { name: true, slug: true } }),
    prisma.merchant.findUnique({ where: { id: binding.storeKey }, select: { name: true, merchantId: true } }),
  ]) : [0, null, null] as const;
  const storeLabel = store ? `${store.name}（${store.slug}）`
    : merchant ? `${merchant.name}（${merchant.merchantId}）` : null;

  return (
    <>
      <PageHeader
        tone="supply"
        title="調整會員點數"
        description="先確認會員與綁定店家。調整只適用於這間店，其他店的點數會保留。"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild>
              <Link href={`/customers/${customer.id}/jar-ledger`}>
                <BookOpen className="mr-1 h-4 w-4" />
                完整帳本
              </Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/customers/${customer.id}`}>
                <ArrowLeft className="mr-1 h-4 w-4" />
                返回會員
              </Link>
            </Button>
          </div>
        }
      />

      <main className="mx-auto max-w-3xl space-y-6 p-4 pb-10 sm:p-6">
        {authorized && binding && storeLabel ? (
          <MemberPointsAdjustmentForm
            key={binding.storeKey}
            storeLabel={storeLabel}
            expectedStoreKey={binding.storeKey}
            customerId={customer.id}
            customerName={customer.name}
            memberNumber={customer.customerId}
            lineDisplay={customer.lineDisplay}
            lineUserId={customer.lineUserId}
            currentBalance={currentBalance}
            initialRequestId={randomUUID()}
          />
        ) : (
          <SectionCard title="無法調整點數" tone="supply">
            <p className="text-sm text-muted-foreground">
              {authorized ? '請先確認會員綁定的合作店家，再調整該店點數。' : '此功能僅開放 HQ 管理員與客服人員。你仍可查看下方帳本紀錄。'}
            </p>
          </SectionCard>
        )}

        <SectionCard
          title="各店點數紀錄"
          description={`${customer.name} 的最近 ${ledger.length} 筆紀錄`}
          tone="supply"
        >
          {ledger.length === 0 ? (
            <div className="py-8 text-center">
              <p className="font-medium text-navy">尚無點數紀錄</p>
              <p className="mt-1 text-sm text-muted-foreground">
                第一次調整完成後，紀錄會顯示在這裡。
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>時間／原因</TableHead>
                    <TableHead>操作者</TableHead>
                    <TableHead className="text-right">變動</TableHead>
                    <TableHead className="text-right">總帳餘額</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ledger.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>
                        <p className="font-medium">
                          {entry.note ?? ledgerSourceLabel[entry.sourceType] ?? entry.sourceType}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {formatDateTime(entry.createdAt)} ·{' '}
                          {ledgerSourceLabel[entry.sourceType] ?? entry.sourceType}
                        </p>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {entry.createdBy?.name ?? '系統'}
                      </TableCell>
                      <TableCell
                        className={`text-right font-semibold tabular-nums ${
                          entry.pointsChange >= 0 ? 'text-success' : 'text-info'
                        }`}
                      >
                        {entry.pointsChange > 0 ? '+' : ''}
                        {formatNumber(entry.pointsChange)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatNumber(entry.balanceAfter)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </SectionCard>
      </main>
    </>
  );
}
