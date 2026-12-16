import { isRefillPaymentAvailable } from '@/lib/refill/payment';
import { getLiffIdIfConfigured } from '@/lib/line/liff-config';
import { LiffProfileClient } from '../profile/profile-client';
import { LiffRefillClient } from './refill-client';

export const dynamic = 'force-dynamic';

export default async function LiffRefillPage(
  props: {
    searchParams?: Promise<{
      storeId?: string;
      orderId?: string | string[];
      returnType?: string;
      'liff.state'?: string;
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

  // The primary LIFF redirect may still have the original query in liff.state.
  // Read only the order reference and entry type, never a destination URL.
  const state = searchParams?.['liff.state'];
  const nested = new URLSearchParams(typeof state === 'string' ? state.slice(state.indexOf('?') + 1) : '');
  const nestedIds = nested.getAll('orderId');
  const rawId = searchParams?.orderId ?? (nestedIds.length > 1 ? nestedIds : nestedIds[0]);
  const orderId = typeof rawId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(rawId) ? rawId : null;
  const returnType = searchParams?.returnType ?? nested.get('returnType');
  const legacyReturn = searchParams?.paid === '1' || nested.get('paid') === '1';
  const missingOrder = !orderId && (rawId !== undefined || !!returnType || legacyReturn);
  const reconnect = new URLSearchParams();
  if (orderId) reconnect.set('orderId', orderId);
  if (returnType === 'result') reconnect.set('returnType', 'result');
  else if (missingOrder) reconnect.set('returnType', 'back');
  else if (legacyReturn) reconnect.set('paid', '1');
  if (!orderId && !missingOrder && searchParams?.storeId) reconnect.set('storeId', searchParams.storeId);

  return (
    <LiffRefillClient
      liffId={liffId}
      orderId={orderId}
      missingOrder={missingOrder}
      reconnectPath={reconnect.size ? `/liff/refill?${reconnect}` : '/liff/refill'}
      paymentAvailable={isRefillPaymentAvailable()}
    />
  );
}
