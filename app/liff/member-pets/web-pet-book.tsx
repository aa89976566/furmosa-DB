'use client';

import { useEffect, useState } from 'react';
import { ACCOUNT_PETS, PET_LINK, PET_LOGIN } from '@/lib/customers/member-pets';
import { AccountPetBook, type AccountPetGateway } from '../profile/account-pet-book';
import { ReloadNeeded, RetrySave } from '../profile/member-pets';

export async function accountAction<T>(input: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(ACCOUNT_PETS + '/action', { method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, cache: 'no-store', signal, body: JSON.stringify(input) });
  if (response.status === 401) throw new ReloadNeeded('請重新登入官網會員。');
  if (response.status === 403) throw new ReloadNeeded('帳號綁定需要確認，請聯絡匠寵客服。');
  if (response.status === 409) throw new ReloadNeeded('資料有更新，請重新載入。');
  if (response.status === 422) throw new RetrySave('請更換照片或先移除照片。');
  if (response.status === 429) throw new RetrySave('操作有點快，請稍後再試。');
  if (!response.ok) throw new Error('暫時無法處理，請稍後再試。');
  return response.json();
}

const gateway: AccountPetGateway = {
  request: (command, signal) => accountAction({ command }, signal),
  openLink: () => window.location.assign(PET_LINK),
};

export function WebPetBook({ canLink }: { canLink: boolean }) {
  const [logoutFailed, setLogoutFailed] = useState(false);
  useEffect(() => {
    const reload = (e: PageTransitionEvent) => { if (e.persisted) window.location.reload(); };
    window.addEventListener('pageshow', reload);
    return () => window.removeEventListener('pageshow', reload);
  }, []);
  return <>
    <AccountPetBook gateway={gateway} canLink={canLink} linked={false} reloadHref={PET_LOGIN} />
    <div className="flex flex-wrap justify-between gap-3 text-sm font-bold text-[#2368b5]">
      <a className="py-3" href="mailto:support@furmosa.com?subject=毛孩資料管理">申請解除綁定或刪除資料</a>
      <button type="button" className="min-h-11 underline" onClick={async () => {
        try {
          await accountAction({ action: 'logout' });
          window.location.replace(ACCOUNT_PETS);
        } catch { setLogoutFailed(true); }
      }}>登出毛孩頁</button>
    </div>
    {logoutFailed && <p role="alert">登出未完成，請再試一次。</p>}
  </>;
}
