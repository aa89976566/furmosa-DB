import { isRefillPaymentAvailable } from '@/lib/refill/payment';
import { getLiffIdIfConfigured } from '@/lib/line/liff-config';
import { LiffProfileClient } from '../profile/profile-client';
import { LiffRefillClient } from './refill-client';

export const dynamic = 'force-dynamic';

export default async function LiffRefillPage(
  props: {
    searchParams?: Promise<{
      storeId?: string;
      orderId?: string;
      paid?: string;
      view?: string;
      mode?: string;
      bindToken?: string;
    }>;
  }
) {
  const searchParams = await props.searchParams;
  const liffId = getLiffIdIfConfigured('refill') ?? getLiffIdIfConfigured('register');
  if (!liffId) {
    return (
      <div className="mx-auto max-w-md p-6 text-sm text-muted-foreground">
        換罐付款頁尚未設定。請在環境變數設定 LINE_LIFF_ID_REFILL 後重新部署。
      </div>
    );
  }

  if (searchParams?.view === 'profile' || searchParams?.mode === 'merchant-bind') {
    return (
      <LiffProfileClient
        liffId={liffId}
        mode={searchParams?.mode === 'merchant-bind' ? 'merchant-bind' : 'profile'}
        bindToken={searchParams?.bindToken}
      />
    );
  }

  return (
    <LiffRefillClient
      liffId={liffId}
      storeId={searchParams?.storeId ?? null}
      orderId={searchParams?.orderId ?? null}
      paidHint={searchParams?.paid === '1'}
      paymentAvailable={isRefillPaymentAvailable()}
    />
  );
}
