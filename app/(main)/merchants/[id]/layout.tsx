import { prisma } from '@/lib/prisma';
import { StorePicker } from './store-picker';
import { MerchantTypeBadges } from '@/components/merchants/merchant-type-badges';
import { getMerchantShell } from '@/lib/merchants/load-merchant-shell';
import { Badge } from '@/components/ui/badge';
import { merchantIndustryDisplay } from '@/lib/labels';
import { MerchantBackButton } from './merchant-back-button';
import { MerchantTabs } from './merchant-tabs';

export const dynamic = 'force-dynamic';

export default async function MerchantLayout(
  props: {
    children: React.ReactNode;
    params: Promise<{ id: string }>;
  }
) {
  const params = await props.params;

  const {
    children
  } = props;

  const [shell, stores] = await Promise.all([
    getMerchantShell(params.id),
    prisma.merchant.findMany({select:{id:true,name:true},orderBy:{name:'asc'}}),
  ]);

  return (
    <div className="grid min-w-0 xl:grid-cols-[200px_minmax(0,1fr)]">
      <StorePicker stores={stores} id={shell.id}/>
      <div className="min-w-0 overflow-x-auto">
      <div className="flex flex-col gap-2 border-b border-border/60 bg-surface-raised px-6 py-5 md:flex-row md:items-center md:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">{shell.name}</h1>
            <MerchantTypeBadges types={shell.types} />
            {shell.industry ? (
              <Badge variant="outline">{merchantIndustryDisplay(shell.industry)}</Badge>
            ) : null}
          </div>
          <p className="font-mono text-xs text-muted-foreground">{shell.merchantId}</p>
        </div>
        <div className="flex gap-2">
          <MerchantBackButton merchantId={shell.id} />
        </div>
      </div>

      <MerchantTabs
        merchantId={shell.id}
        tabs={[
          { href: '', label: '總覽' },
          { href: 'products', label: '商品與庫存' },
          ...(shell.types.includes('wholesale')
            ? [{ href: 'wholesale-prices', label: '進貨價' }]
            : []),
          { href: 'shipments', label: '寄送紀錄', badge: shell.shipmentsInTransit },
          { href: 'sales', label: '銷售紀錄' },
          { href: 'settlement', label: '結算對帳', badge: shell.draftSettlements },
          { href: 'ledger', label: '動作流水' },
        ]}
      />

      <div className="bg-canvas">{children}</div>
      </div>
    </div>
  );
}
