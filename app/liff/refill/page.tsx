import { preloadModule } from 'react-dom';
import { isRefillPaymentAvailable } from '@/lib/refill/payment-availability';
import { getLiffIdIfConfigured } from '@/lib/line/liff-config';
import { refillReturn } from '@/lib/line/refill-return';
import { profileEntry } from '@/lib/line/profile-launch';
import { directReceipt, receiptAsset, receiptEntryEnabled } from '@/lib/line/receipt-launch';
import { LiffProfileClient } from '../profile/profile-client';
import { LiffRefillClient } from './refill-client';

export const dynamic = 'force-dynamic';
declare const __RF_DIRECT_STARTER__: string | undefined;
declare const __RF_PROFILE_STARTER__: string | undefined;

export default async function LiffRefillPage(
  props: {
    searchParams?: Promise<{
      storeId?: string;
      orderId?: string | string[];
      previewRun?: string;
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
    const profile = (
      <LiffProfileClient
        liffId={liffId}
        mode={searchParams?.mode === 'merchant-bind' ? 'merchant-bind' : 'profile'}
        bindToken={searchParams?.bindToken}
      />
    );
    if (profileEntry(query) !== 'profile' || !receiptEntryEnabled(process.env, liffId) ||
        typeof __RF_PROFILE_STARTER__ !== 'string') return profile;
    console.info('rf1216-document profile');
    return <>
      <link rel="preconnect" href="https://api.line.me" crossOrigin="anonymous" />
      <script data-profile-launch="1" dangerouslySetInnerHTML={{ __html: __RF_PROFILE_STARTER__ }} />
      {profile}
    </>;
  }

  const store = searchParams?.storeId;
  const reconnectPath = path ?? (store ? '/liff/refill?' + new URLSearchParams({ storeId: store }) : '/liff/refill');

  const inlineReceipt = receiptEntryEnabled(process.env, liffId);
  const build = inlineReceipt ? process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) : undefined;
  const direct = inlineReceipt && orderId && directReceipt(query) && typeof __RF_DIRECT_STARTER__ === 'string';
  if (inlineReceipt && orderId) {
    // A navigation hint only. The authenticated order read determines payment.
    // Do not log the order, user, LIFF state or raw URL.
    const result = path?.endsWith('&returnType=result');
    console.info(result ? 'rf1216-entry result' : direct ? 'rf1216-entry direct' : 'rf1216-entry document');
  }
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
  if (direct) return <>
    <link rel="preconnect" href="https://api.line.me" crossOrigin="anonymous" />
    {/* Only the build-time bundle, never request parameters or customer data. */}
    <script data-receipt-direct="1" dangerouslySetInnerHTML={{ __html: __RF_DIRECT_STARTER__! }} />
    {receipt}
  </>;
  preloadModule(receiptAsset, { as: 'script' });
  return <>
    <link rel="preconnect" href="https://api.line.me" crossOrigin="anonymous" />
    <script type="module" async fetchPriority="high" src={receiptAsset} data-refill-launch="1" />
    {receipt}
  </>;
}
