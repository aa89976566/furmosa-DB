'use client';

import { useEffect, useState } from 'react';
import { LiffStatus } from '@/components/liff/liff-status';
import { requestDashboard } from '@/lib/line/profile-launch';
import { stopEntryClock } from '@/lib/line/preview-entry-clock';
import type { getLineMemberDashboard } from '@/lib/line/liff-customer';

export type MemberDashboard = Awaited<ReturnType<typeof getLineMemberDashboard>>;

export function isExpiredLogin(status: number, error?: string) {
  return status === 401 || /Id\s*Token (?:has )?expired/i.test(error ?? '');
}

export function MemberRetry({ reconnectPath, expired, retry, readOnly }: {
  reconnectPath: string; expired: boolean; retry?: () => void; readOnly?: boolean;
}) {
  async function reconnectLine() {
    try {
      const { sdkForReconnect } = await import('@/components/liff/use-liff');
      const liff = await sdkForReconnect();
      if (liff.isLoggedIn()) liff.logout();
    } catch {
      // The SDK can also be unavailable. Reopen only the known entry.
    }
    window.location.replace(reconnectPath);
  }
  return <div className="space-y-4">
    <LiffStatus variant="error" message={expired
      ? readOnly ? 'LINE 登入已過期，請重新連線後繼續查看。' : 'LINE 登入已過期，請重新連線後再儲存。'
      : '目前無法確認會員資料，請再試一次。'} />
    <button type="button" className="min-h-12 w-full rounded-full bg-[#2368b5] font-bold text-white"
      onClick={expired ? reconnectLine : retry}>{expired ? '重新連線 LINE' : '重新讀取會員資料'}</button>
  </div>;
}

export function useMemberDashboard(idToken: string, profileEntry = false) {
  const [revision, setRevision] = useState(0);
  const [dashboard, setDashboard] = useState<MemberDashboard | null>(null);
  const [error, setError] = useState<'expired' | 'retry' | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let active = true;
    const request = new AbortController();
    const hint = setTimeout(() => { if (active) setSlow(true); }, 4000);
    // This is a read. Let one slow request finish instead of inviting a second one.
    const deadline = setTimeout(() => request.abort(), 30_000);
    const clearTimers = () => { clearTimeout(hint); clearTimeout(deadline); };
    setDashboard(null);
    setError(null);
    setSlow(false);
    void (async () => {
      try {
        const boot = profileEntry && window.__rf1216ProfileBoot;
        const firstRead = boot && !boot.primary && revision === 0 ? boot.take(idToken, request.signal) : null;
        if (boot) delete window.__rf1216ProfileBoot;
        const res = await (firstRead ?? requestDashboard(idToken, request.signal));
        const data = await res.json().catch(() => null) as { dashboard?: MemberDashboard; error?: string } | null;
        if (!active) return;
        if (isExpiredLogin(res.status, data?.error)) return setError('expired');
        const member = data?.dashboard;
        if (!res.ok || data?.error || !member || typeof member.registered !== 'boolean') return setError('retry');
        if (member.registered && (!member.rewardProgress || !Array.isArray(member.recentPreorders) ||
            !Array.isArray(member.availableCoupons) || !Array.isArray(member.recentCodes) ||
            (!member.storeName && typeof member.hasStoreBinding !== 'boolean'))) return setError('retry');
        setDashboard(member);
      } catch {
        if (active) setError('retry');
      } finally {
        clearTimers();
      }
    })();
    return () => { active = false; clearTimers(); request.abort(); };
  }, [idToken, revision, profileEntry]);

  useEffect(() => {
    if (error && window.__rf1216ProfileClock) stopEntryClock('read-failed');
  }, [error]);
  return { dashboard, error, slow, retry: () => setRevision(value => value + 1) };
}
