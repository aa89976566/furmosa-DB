'use client';

import { useEffect, useState } from 'react';
import { LiffStatus } from '@/components/liff/liff-status';
import { requestDashboard } from '@/lib/line/profile-launch';
import { stopEntryClock } from '@/lib/line/preview-entry-clock';
import type { getLineMemberDashboard, MemberBalance } from '@/lib/line/liff-customer';

export type MemberDashboard = Awaited<ReturnType<typeof getLineMemberDashboard>>;
type DashboardReply = { dashboard?: MemberDashboard; error?: string };

// Two newline-delimited records, in one authenticated response. Chunks need
// not match record boundaries and can split a Chinese character.
async function readDashboard(res: Response, show: (value: MemberBalance) => void): Promise<DashboardReply> {
  if (!res.ok || res.headers.get('content-type')?.split(';')[0] !== 'application/x-ndjson') {
    return res.json().catch(() => ({}));
  }
  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let first: MemberBalance | undefined;
  for (;;) {
    const chunk = reader && await reader.read();
    if (!chunk || chunk.done) {
      buffer += reader ? decoder.decode() : await res.text();
    } else {
      buffer += decoder.decode(chunk.value, { stream: true });
    }
    const split = buffer.indexOf('\n');
    if (!first && split >= 0) {
      const { balance } = JSON.parse(buffer.slice(0, split)) as { balance: MemberBalance };
      if (!Number.isSafeInteger(balance?.pointsBalance) || !Number.isSafeInteger(balance?.totalPointsBalance) ||
          typeof balance?.storeName !== 'string' || !balance.storeName.trim()) throw Error('點數資料不完整');
      first = balance;
      buffer = buffer.slice(split + 1);
      show(balance);
    }
    if (!chunk || chunk.done) break;
  }
  const reply = JSON.parse(buffer) as DashboardReply;
  const full = reply.dashboard;
  if (!first || !full?.registered || first.storeName !== full.storeName ||
      first.pointsBalance !== full.pointsBalance || first.totalPointsBalance !== full.totalPointsBalance) {
    throw Error('會員資料已更新');
  }
  return reply;
}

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
  const [balance, setBalance] = useState<MemberBalance | null>(null);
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
    setBalance(null);
    setError(null);
    setSlow(false);
    void (async () => {
      try {
        const boot = profileEntry && window.__rf1216ProfileBoot;
        const firstRead = boot && !boot.primary && revision === 0 ? boot.take(idToken, request.signal) : null;
        if (boot) delete window.__rf1216ProfileBoot;
        const res = await (firstRead ?? requestDashboard(idToken, request.signal));
        const data = await readDashboard(res, value => {
          if (active && !request.signal.aborted && profileEntry) setBalance(value);
        });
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
        if (active) setBalance(null);
        clearTimers();
      }
    })();
    return () => { active = false; clearTimers(); request.abort(); };
  }, [idToken, revision, profileEntry]);

  useEffect(() => {
    if (error && window.__rf1216ProfileClock) stopEntryClock('read-failed');
  }, [error]);
  return { dashboard, balance, error, slow, retry: () => setRevision(value => value + 1) };
}
