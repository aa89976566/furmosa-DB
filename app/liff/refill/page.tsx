import { preloadModule } from 'react-dom';
import { isRefillPaymentAvailable } from '@/lib/refill/payment-availability';
import { getLiffIdIfConfigured } from '@/lib/line/liff-config';
import { refillReturn } from '@/lib/line/refill-return';
import { receiptAsset, receiptEntryEnabled } from '@/lib/line/receipt-launch';
import { LiffProfileClient } from '../profile/profile-client';
import { LiffRefillClient } from './refill-client';

export const dynamic = 'force-dynamic';

export default async function LiffRefillPage(
  props: {
    searchParams?: Promise<{
      storeId?: string;
      orderId?: string | string[];
      returnType?: string;
      'liff.state'?: string | string[];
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
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    if (typeof value === 'string') query.append(key, value);
    else if (Array.isArray(value)) for (const item of value) query.append(key, item);
  }
  const { orderId, path, view } = refillReturn(query);
  if (!path && (view === 'profile' || searchParams?.mode === 'merchant-bind')) {
    return (
      <LiffProfileClient
        liffId={liffId}
        mode={searchParams?.mode === 'merchant-bind' ? 'merchant-bind' : 'profile'}
        bindToken={searchParams?.bindToken}
      />
    );
  }

  const store = searchParams?.storeId;
  const reconnectPath = path ?? (store ? '/liff/refill?' + new URLSearchParams({ storeId: store }) : '/liff/refill');

  const inlineReceipt = receiptEntryEnabled(process.env, liffId);
  const build = inlineReceipt ? process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) : undefined;
  if (inlineReceipt && orderId) console.info('rf1216-entry document');
  const receipt = (
    <LiffRefillClient
      liffId={liffId}
      orderId={orderId}
      inlineReceipt={inlineReceipt}
      previewBuild={build && /^[0-9a-f]{7}$/.test(build) ? build : undefined}
      missingOrder={!orderId && !!path}
      reconnectPath={reconnectPath}
      paymentAvailable={isRefillPaymentAvailable()}
    />
  );
  if (!orderId || !inlineReceipt) return receipt;
  preloadModule(receiptAsset, { as: 'script' });
  return <>
    <link rel="preconnect" href="https://api.line.me" crossOrigin="anonymous" />
    <script type="module" async fetchPriority="high" src={receiptAsset} data-refill-launch="1" />
    {receipt}
  </>;
}
