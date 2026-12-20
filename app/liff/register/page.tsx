import { Suspense } from 'react';
import { getLiffId, isLiffConfigured } from '@/lib/line/liff-config';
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
    return <div className="mx-auto max-w-md p-6 text-sm text-[#17345f]">
      目前無法開啟會員頁，請回到匠寵 LINE 一對一聊天室，輸入「{memberEntries[intent ?? 'profile'].fallback}」繼續。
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
