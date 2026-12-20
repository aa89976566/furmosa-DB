import { Suspense } from 'react';
import { getLiffId, isLiffConfigured } from '@/lib/line/liff-config';
import { MEMBER_LINK_PHRASES } from '@/lib/line/member-link';
import { listSignupStores } from '@/lib/stores/signup-stores';
import { LiffRegisterClient } from './register-client';
import { memberEntries, memberEntry } from './member-return';

export const dynamic = 'force-dynamic';

export default async function LiffRegisterPage(props: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isLiffConfigured()) {
    const params = await props.searchParams;
    const intent = memberEntry({ get: key => {
      const value = params?.[key];
      return typeof value === 'string' ? value : null;
    } });
    const purpose = intent ?? 'profile';
    return <div className="mx-auto max-w-md space-y-3 p-6 text-sm text-[#17345f]">
      <p>目前無法開啟會員頁，請回到匠寵 LINE 一對一聊天室。</p>
      <p>辦理新註冊或補上取貨店家，請輸入「{memberEntries[purpose].fallback}」。</p>
      <p>已有會員想連結 LINE，請輸入「{MEMBER_LINK_PHRASES[purpose]}」，等客服核對後繼續。</p>
    </div>;
  }

  const liffId = getLiffId('register');
  const stores = await listSignupStores();
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">載入中…</p>}>
      <LiffRegisterClient
        liffId={liffId}
        stores={stores.map(({ slug, name }) => ({ slug, name }))}
      />
    </Suspense>
  );
}
