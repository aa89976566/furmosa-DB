import { PosPasswordView } from '@/components/merchants/pos-password-view';
import { getCurrentUser } from '@/lib/auth';
import { PosPasswordForm } from '@/components/merchants/pos-password-form';
import { canResetMerchantPosPassword } from '@/lib/pos/password-reset-permission';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { getMerchantShell } from '@/lib/merchants/load-merchant-shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';
import { MerchantTypeBadges } from '@/components/merchants/merchant-type-badges';
import { merchantIndustryDisplay } from '@/lib/labels';
import { MerchantOperationsHub } from './merchant-operations-hub';
import { MerchantShippingPanel } from '@/components/merchants/merchant-shipping-panel';
import {
  MerchantDlRow,
  MerchantSection,
  MerchantStat,
  MerchantStatGrid,
  MerchantWorkspace,
} from '@/components/merchants/merchant-ui';
import { merchantCarrierLabel } from '@/lib/merchant-shipping-defaults';
import { CARRIER_711 } from '@/lib/carrier-cvs';
import { ChevronRight, MapPin } from 'lucide-react';
import {
  createMerchantPosUser,
  repairMerchantBusinessId,
} from './actions';
import { merchantBusinessIdKind } from '@/lib/merchant-business-id';
import { Input } from '@/components/ui/input';
import { MerchantCommercialModules } from './merchant-commercial-modules';
import { loadMerchantCommercialModulesSafe } from '@/lib/merchants/load-commercial-modules-safe';

export const dynamic = 'force-dynamic';

type BadgeVariant = 'success' | 'info' | 'warning' | 'secondary' | 'destructive';
const stockTxnTypeLabel: Record<string, string> = {
  restock: '進貨',
  sale: '銷售',
  adjust: '盤點',
  return: '退回',
};
const stockTxnTypeStyle: Record<string, BadgeVariant> = {
  restock: 'success',
  sale: 'info',
  adjust: 'warning',
  return: 'secondary',
};

export default async function MerchantOverviewPage(
  props: {
    params: Promise<{ id: string }>;
  }
) {
  const params = await props.params;
  const [merchant, shell] = await Promise.all([
    prisma.merchant.findUnique({
      where: { id: params.id },
      include: {
        productRules: { select: { id: true } },
        stocks: { select: { quantity: true, productId: true } },
        users: { select: { id: true, username: true, displayName: true, isActive: true, updatedAt: true } },
        stockTxns: {
          include: { product: true },
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
      },
    }),
    getMerchantShell(params.id),
  ]);
  if (!merchant) notFound();

  const session = await getCurrentUser();
  const currentUser = session && await prisma.user.findUnique({ where: { id: session.userId }, select: { role: true } });
  const canManagePasswords = currentUser?.role === 'admin';
  const canResetPasswords = canResetMerchantPosPassword(currentUser?.role);
  const commercialModules = await loadMerchantCommercialModulesSafe(merchant.id);

  const industry = shell.industry;
  const types = shell.types;

  const productCount = new Set([
    ...merchant.stocks.map((s) => s.productId),
    ...merchant.productRules.map((r) => r.id),
  ]).size;
  const totalStockUnits = merchant.stocks.reduce((s, r) => s + r.quantity, 0);
  const lowStock = merchant.stocks.filter((r) => r.quantity > 0 && r.quantity <= 3).length;
  const outOfStock = merchant.stocks.filter((r) => r.quantity === 0).length;
  const businessIdKind = merchantBusinessIdKind(merchant.merchantId);

  return (
    <MerchantWorkspace>
      <MerchantStatGrid>
        <MerchantStat label="商品總數" value={productCount} suffix="項" />
        <MerchantStat label="目前在店庫存" value={totalStockUnits} suffix="件" />
        <MerchantStat
          label="缺貨 / 庫存緊張"
          value={`${outOfStock} / ${lowStock}`}
          tone={outOfStock > 0 ? 'danger' : lowStock > 0 ? 'warning' : 'default'}
        />
      </MerchantStatGrid>

      <MerchantSection
        title="合作模組"
        description="只管理店家可使用的合作方式與有效期間；商品條件在產品管理，運費在建立訂單時決定。"
      >
        {commercialModules.status === 'ok' ? (
          <MerchantCommercialModules
            merchantId={merchant.id}
            modules={commercialModules.modules}
            legacyModes={types}
            canEdit={canManagePasswords}
          />
        ) : (
          <p className="rounded-xl border border-border/70 bg-muted/20 p-4 text-sm text-muted-foreground">
            合作模組資料暫時無法載入，相關操作已停用。
          </p>
        )}
      </MerchantSection>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <MerchantSection
            title="常用操作"
            description="進貨、清點、銷售與結算入口"
            action={canManagePasswords ? (
              <Button variant="outline" size="sm" asChild>
                <Link href={`/merchants/${merchant.id}/pos-preview`} prefetch={false}>POS 唯讀預覽</Link>
              </Button>
            ) : null}
          >
            <MerchantOperationsHub merchantId={merchant.id} />
          </MerchantSection>

          <MerchantSection
            title="最近動作"
            description="最新五筆庫存異動"
            action={
              <Button variant="ghost" size="sm" asChild>
                <Link href={`/merchants/${merchant.id}/ledger`}>
                  查看全部
                  <ChevronRight className="ml-1 h-3 w-3" />
                </Link>
              </Button>
            }
            contentClassName="px-0 py-0"
          >
            {merchant.stockTxns.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-muted-foreground">尚無紀錄</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {merchant.stockTxns.map((t) => (
                  <li
                    key={t.id}
                    className="flex items-center justify-between gap-3 px-5 py-3 text-sm"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <Badge variant={stockTxnTypeStyle[t.type] ?? 'secondary'}>
                        {stockTxnTypeLabel[t.type] ?? t.type}
                      </Badge>
                      <Link
                        href={`/products/${t.productId}`}
                        className="truncate font-medium hover:underline"
                      >
                        {t.product.name}
                      </Link>
                    </div>
                    <div className="flex items-center gap-4 whitespace-nowrap">
                      <span
                        className={
                          t.quantity > 0
                            ? 'font-mono font-semibold text-success'
                            : t.quantity < 0
                              ? 'font-mono font-semibold text-destructive'
                              : 'font-mono'
                        }
                      >
                        {t.quantity > 0 ? '+' : ''}
                        {t.quantity}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {formatDateTime(t.createdAt)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </MerchantSection>
        </div>

        <MerchantSection title="店家資料" description="基本檔案與聯絡方式">
          {businessIdKind === 'invalid' ? (
            <form action={repairMerchantBusinessId} className="mb-4 rounded-xl border border-warning/40 bg-warning/10 p-3">
              <input type="hidden" name="merchantId" value={merchant.id} />
              <p className="text-sm font-medium">店家編號不符合正式規則</p>
              <p className="mt-1 text-xs text-muted-foreground">
                正式編號為 MER- 加至少四位數字。按下修復才會改成下一個可用的正式編號，系統不會自動改資料。
              </p>
              <Button type="submit" size="sm" className="mt-3">修復店家編號</Button>
            </form>
          ) : null}
          {businessIdKind === 'reserved' ? (
            <div className="mb-4 rounded-xl border border-border/60 bg-muted/30 p-3">
              <p className="text-sm font-medium">這是測試／示範編號</p>
              <p className="mt-1 text-xs text-muted-foreground">
                例如 MER-DEMO 不會當成正式店家，也不提供改成正式編號。
              </p>
            </div>
          ) : null}
          <dl>
            <MerchantDlRow
              label="編號"
              value={<span className="font-mono text-xs">{merchant.merchantId}</span>}
            />
            <MerchantDlRow label="類型" value={<MerchantTypeBadges types={types} />} />
            <MerchantDlRow label="產業" value={merchantIndustryDisplay(industry)} />
            <MerchantDlRow
              label="預設物流"
              value={merchantCarrierLabel(merchant.preferredCarrier)}
            />
            {merchant.preferredCarrier === CARRIER_711 ? (
              <MerchantDlRow label="7-11 門市" value={merchant.pickupStoreName ?? '—'} />
            ) : merchant.preferredCarrier === '黑貓' ||
              merchant.preferredCarrier === '送貨' ? (
              <MerchantDlRow
                label={merchant.preferredCarrier === '送貨' ? '送貨地址' : '收件地址'}
                value={
                  merchant.address ? (
                    <span className="inline-flex max-w-[12rem] items-start justify-end gap-1 text-right">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <span className="break-words">{merchant.address}</span>
                    </span>
                  ) : (
                    '—'
                  )
                }
              />
            ) : null}
            <MerchantDlRow label="聯絡人" value={merchant.contactName ?? '—'} />
            <MerchantDlRow label="電話" value={merchant.phone ?? '—'} />
            <MerchantDlRow label="城市" value={merchant.city ?? '—'} />
          </dl>

          <MerchantShippingPanel
            merchant={{
              id: merchant.id,
              types,
              industry,
              contactName: merchant.contactName,
              phone: merchant.phone,
              email: merchant.email,
              city: merchant.city,
              address: merchant.address,
              preferredCarrier: merchant.preferredCarrier,
              pickupStoreName: merchant.pickupStoreName,
            }}
          />

          <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
            寄賣分潤（20%／30%）請至
            <Link
              href={`/merchants/${merchant.id}/products`}
              className="font-medium text-primary hover:underline"
            >
              商品與庫存
            </Link>
            依商品設定。
          </p>

          <div className="mt-5 border-t pt-4">
            <p className="text-sm font-semibold">POS 登入帳號</p>
            {merchant.users.length > 0 ? (
              <>
                <ul className="mt-2 space-y-2 text-sm">
                  {merchant.users.map((user) => (
                    <li key={user.id} className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-2">
                      <span className="font-mono">{user.username}</span>
                      <Badge variant={user.isActive ? 'success' : 'secondary'}>
                        {user.isActive ? '已啟用' : '已停用'}
                      </Badge>
                    </li>
                  ))}
                </ul>
                {canManagePasswords && <>
                  {merchant.users.map((user) => <PosPasswordView key={`${user.id}:${user.updatedAt.getTime()}`} merchantId={merchant.id} userId={user.id} username={user.username} />)}
                </>}
                {canResetPasswords && <PosPasswordForm merchantId={merchant.id} users={merchant.users} />}
              </>
            ) : canManagePasswords ? (
              <form action={createMerchantPosUser} className="mt-3 space-y-3">
                <input type="hidden" name="merchantId" value={merchant.id} />
                <Input name="username" placeholder="POS 帳號" required minLength={4} maxLength={32} />
                <Input name="password" type="password" placeholder="密碼（至少 8 位）" required minLength={8} maxLength={64} />
                <Button type="submit" size="sm">建立 POS 帳號</Button>
              </form>
            ) : null}
            <Link href="/pos/login" className="mt-3 inline-block text-xs font-medium text-primary hover:underline">
              POS 登入頁面
            </Link>
          </div>
        </MerchantSection>
      </div>
    </MerchantWorkspace>
  );
}
