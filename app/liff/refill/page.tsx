import { isRefillPaymentAvailable } from '@/lib/refill/payment';
import { getLiffIdIfConfigured, memberPetsPreviewLiffId } from '@/lib/line/liff-config';
import { LiffPetClient, LiffProfileClient } from '../profile/profile-client';
import { LiffPetBinding } from '../profile/pet-binding';
import { petConfig } from '@/lib/shopify/member-pets-auth';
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
  const testApp = memberPetsPreviewLiffId();
  if (testApp === null && searchParams?.mode !== 'merchant-bind' &&
      ['pet-link', 'pets', 'profile'].includes(searchParams?.view ?? '')) {
    return <main className="mx-auto max-w-md space-y-4 p-6">
      <p role="status">測試站尚未設定 LINE 綁定。你仍可在官網編輯毛孩資料。</p>
      <a className="block py-3 underline" href="/liff/member-pets">回到我的毛孩</a>
    </main>;
  }
  // LINE's first redirect can arrive without a view. Initialize the same test app on both hops.
  const liffId = testApp ?? getLiffIdIfConfigured('refill') ?? getLiffIdIfConfigured('register');
  if (!liffId) {
    return (
      <div className="mx-auto max-w-md p-6 text-sm text-muted-foreground">
        換罐付款頁尚未設定。請在環境變數設定 LINE_LIFF_ID_REFILL 後重新部署。
      </div>
    );
  }

  const petsEnabled = process.env.MEMBER_PETS_ENABLED === 'true';
  if (searchParams?.view === 'pet-link' && searchParams.mode !== 'merchant-bind') {
    return petConfig() ? <LiffPetBinding liffId={liffId} /> :
      <main className="mx-auto max-w-md p-6">毛孩資料綁定尚未開放。</main>;
  }
  if (searchParams?.view === 'pets' && searchParams?.mode !== 'merchant-bind') {
    return petsEnabled ? <LiffPetClient liffId={liffId} /> : (
      <main className="mx-auto max-w-md space-y-4 p-6">
        <h1 className="text-xl font-bold">我的毛孩尚未開放</h1>
        <a className="block py-3 underline" href="/liff/refill?view=profile">回會員中心</a>
      </main>
    );
  }

  if (searchParams?.view === 'profile' || searchParams?.mode === 'merchant-bind') {
    return (
      <LiffProfileClient
        liffId={liffId}
        petsEnabled={petsEnabled}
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
