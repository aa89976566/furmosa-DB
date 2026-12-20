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

  // The primary LIFF redirect may still have the original query in liff.state.
  // Only a fixed view can be restored. A payment return keeps its order context.
  const state = searchParams?.['liff.state'];
  const nested = new URLSearchParams(typeof state === 'string' ? state.slice(state.indexOf('?') + 1) : '');
  const returning = searchParams?.orderId !== undefined || searchParams?.paid !== undefined ||
    searchParams?.returnType !== undefined || ['orderId', 'returnType', 'paid'].some(key => nested.has(key));
  const view = searchParams?.view ?? nested.get('view');
  if (!returning && (view === 'profile' || searchParams?.mode === 'merchant-bind')) {
    return (
      <LiffProfileClient
        liffId={liffId}
        mode={searchParams?.mode === 'merchant-bind' ? 'merchant-bind' : 'profile'}
        bindToken={searchParams?.bindToken}
      />
    );
  }

  const nestedIds = nested.getAll('orderId');
  const directId = searchParams?.orderId;
  const conflict = nestedIds.length > 1 || (directId !== undefined && nestedIds.length === 1 && directId !== nestedIds[0]);
  const rawId = conflict ? null : directId ?? nestedIds[0];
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
