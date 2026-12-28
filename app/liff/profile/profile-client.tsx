'use client';

import { MemberPreorderList, formatMemberDate, type InlineReceipt } from '../refill/member-preorder-list';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { LiffShell } from '@/components/liff/liff-shell';
import { memberRewardProgress, nextCouponProgress } from '@/lib/line/member-dashboard';
import { markEntryClock } from '@/lib/line/preview-entry-clock';
import { LiffStatus } from '@/components/liff/liff-status';
import { MemberRetry, useMemberDashboard } from '../register/member-query';
import { MemberLinkHelp } from '../register/member-link-help';
import { memberEntries, memberEntry, unavailableStoreMessage } from '../register/member-return';

type Props = {
  liffId: string;
  mode?: 'profile' | 'merchant-bind';
  bindToken?: string;
};

export function LiffProfileClient({ liffId, mode = 'profile', bindToken }: Props) {
  const requested = memberEntry(useSearchParams() ?? new URLSearchParams());
  const intent = requested === 'savings' || requested === 'enter_code' ? requested : 'profile';
  return (
    <LiffShell
      liffId={liffId}
      reconnectPath={mode === 'profile' ? memberEntries[intent].path : undefined}
      title={mode === 'merchant-bind' ? '綁定店家 LINE 通知'
        : intent === 'savings' ? '點數與折價券' : intent === 'enter_code' ? '輸入序號' : '會員中心'}
      variant={mode === 'profile' ? 'sunny' : 'default'}
    >
      {({ idToken }) =>
        mode === 'merchant-bind' ? (
          <MerchantBindBody idToken={idToken} bindToken={bindToken} />
        ) : (
          <ProfileBody idToken={idToken} intent={intent} />
        )
      }
    </LiffShell>
  );
}

function MerchantBindBody({
  idToken,
  bindToken,
}: {
  idToken: string;
  bindToken?: string;
}) {
  const [status, setStatus] = useState<'binding' | 'done' | 'error'>('binding');
  const [message, setMessage] = useState('正在綁定 LINE…');

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!bindToken) throw new Error('綁定連結無效，請回 POS 重新點擊綁定。');
        const res = await fetch('/api/line/liff/merchant-bind', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken, bindToken }),
        });
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error ?? '綁定失敗');
        if (active) {
          setStatus('done');
          setMessage('LINE 綁定完成，之後補貨寄出時會收到通知。');
        }
      } catch (error) {
        if (active) {
          setStatus('error');
          setMessage(error instanceof Error ? error.message : '綁定失敗，請重新登入 POS 後再試。');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [bindToken, idToken]);

  return (
    <div className="space-y-4">
      <LiffStatus
        message={message}
        variant={status === 'error' ? 'error' : status === 'done' ? 'success' : 'info'}
      />
      {status !== 'binding' ? (
        <a
          href="/pos/account"
          className="flex min-h-[48px] w-full items-center justify-center rounded-md bg-primary px-4 font-medium text-primary-foreground"
        >
          返回店家資料
        </a>
      ) : null}
    </div>
  );
}

function BalanceCard({ dashboard, missingStore }: {
  dashboard: { pointsBalance: number; totalPointsBalance?: number; storeReferenceOnly?: boolean;
    rewardProgress: ReturnType<typeof memberRewardProgress> };
  missingStore: boolean;
}) {
  return (
    <section className="rounded-xl border-2 border-[#8cbaf2] bg-[#eef6ff] p-4 shadow-[4px_5px_0_#ffd84d]">
      <h2 className="text-sm font-medium text-muted-foreground">本店罐罐點數</h2>
      <div className="mt-1 flex items-end justify-between gap-3">
        <p className="text-3xl font-bold tabular-nums text-primary">{dashboard.pointsBalance}<span className="ml-1 text-sm font-medium">點</span></p>
        <p className="text-right text-xs font-medium text-[#315d91]">{missingStore ? '補上合作店家後可集點' : dashboard.storeReferenceOnly ? '原店資料待確認' : dashboard.rewardProgress.label}</p>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-white">
        <div className="h-full rounded-full bg-[#ffd447]" style={{ width: `${Math.min(100, dashboard.pointsBalance * 100 / dashboard.rewardProgress.target)}%` }} />
      </div>
      {dashboard.totalPointsBalance != null &&
        <p className="mt-2 text-sm text-[#315d91]">全部點數：{dashboard.totalPointsBalance} 點（各店分開計算）</p>}
      {dashboard.rewardProgress.canRedeem && !missingStore && !dashboard.storeReferenceOnly &&
        <p className="mt-2 text-sm text-[#315d91]">{nextCouponProgress(dashboard.pointsBalance)}</p>}
    </section>
  );
}

export function ProfileBody({ idToken, intent, inlineReceipt }: {
  idToken: string; intent: 'profile' | 'savings' | 'enter_code'; inlineReceipt?: InlineReceipt;
}) {
  const { dashboard, balance, error, retry, slow } = useMemberDashboard(idToken, intent === 'profile' && !inlineReceipt);
  const balanceVisible = !!balance || (dashboard?.registered && dashboard.totalPointsBalance != null);
  useEffect(() => {
    if (!window.__rf1216ProfileClock || intent !== 'profile' || !balanceVisible || error) return;
    // Measure the rendered balances, never the loading message or SDK completion.
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        if (window.__rf1216ProfileClock && document.visibilityState !== 'hidden') markEntryClock('paint');
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [balanceVisible, intent, error]);
  if (error) return <MemberRetry readOnly reconnectPath={memberEntries[intent].path} expired={error === 'expired'} retry={retry} />;
  if (!dashboard && balance) return <div className="space-y-5">
    <BalanceCard dashboard={{ ...balance, rewardProgress: memberRewardProgress(balance.pointsBalance) }} missingStore={false} />
    <p role="status" className="text-sm text-muted-foreground">{balance.storeName} · 正在載入會員紀錄…</p>
  </div>;
  if (!dashboard) return <p role="status" className="text-sm text-muted-foreground">
    {slow ? '正在讀取會員資料，請稍候，不用重新整理。' : '正在讀取會員資料…'}
  </p>;

  if (!dashboard.registered) {
    return (
      <div className="space-y-4">
        <LiffStatus
          message={`新會員請先完成註冊，已有會員可直接連結，接著就能${memberEntries[intent].action}。`}
          variant="info"
        />
        <a
          href={memberEntries[intent].registration}
          className="flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#2368b5] px-4 font-bold text-white"
        >
          完成會員註冊
        </a>
        <MemberLinkHelp intent={intent} retry={retry} />
      </div>
    );
  }

  const missingStore = !dashboard.hasStoreBinding && !dashboard.storeName && !dashboard.storeUnavailable;
  const storeNotice = dashboard.storeUnavailable && <LiffStatus message={unavailableStoreMessage(dashboard)} variant="info" />;
  const backToProfile = <a href={memberEntries.profile.path} className="block p-3 text-center font-bold underline">回會員中心</a>;
  const completeStore = missingStore && (
    <div className="space-y-3">
      <p className="text-sm">只補上目前空白的店家，儲存後就能{memberEntries[intent].action}。</p>
      <a href={memberEntries[intent].registration}
        className="flex min-h-12 items-center justify-center rounded-full bg-[#2368b5] px-4 font-bold text-white">
        補上取貨店家
      </a>
    </div>
  );
  if (intent !== 'profile' && missingStore) return completeStore;
  if (intent === 'enter_code') {
    return <div className="space-y-4">
      {storeNotice}
      {!dashboard.storeReferenceOnly && <LiffStatus message="領取後，回到匠寵 LINE 聊天室輸入新罐罐底的 8 位序號，驗證成功可得 1 點。" variant="info" />}
      {backToProfile}
    </div>;
  }
  const petBits = [
    dashboard.petSpeciesLabel,
    dashboard.petName ? `「${dashboard.petName}」` : null,
    dashboard.petAgeYears !== null ? `約 ${dashboard.petAgeYears} 歲` : null,
    dashboard.petBirthday ? `生日 ${dashboard.petBirthday}` : null,
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      {storeNotice}
      <BalanceCard dashboard={dashboard} missingStore={missingStore} />
      {intent === 'profile' && <section className="rounded-xl border bg-card p-4 shadow-sm">
        <h2 className="text-sm font-medium text-muted-foreground">會員</h2>
        <p className="mt-1 text-lg font-semibold">{dashboard.name}</p>
        <p className="mt-1 text-xs text-muted-foreground">會員編號 {dashboard.customerCode}</p>
        {dashboard.phone && (
          <p className="mt-1 text-sm text-muted-foreground">手機 {dashboard.phone}</p>
        )}
        {petBits.length > 0 && (
          <p className="mt-2 text-sm text-foreground">毛孩：{petBits.join(' · ')}</p>
        )}
        <div className="mt-3 flex items-center justify-between border-t pt-3 text-sm">
          <span className="text-muted-foreground">綁定合作店家</span>
          <strong>{dashboard.storeName ?? (missingStore ? '尚未選擇' : '請聯絡匠寵確認')}</strong>
        </div>
        {completeStore}
      </section>}

      {intent === 'profile' && !missingStore && <nav aria-label="會員服務" className="flex flex-wrap gap-3">
        {!dashboard.storeReferenceOnly && <a className="rounded-full bg-[#2368b5] px-4 py-3 font-bold text-white" href={memberEntries.enter_code.path}>輸入序號</a>}
        <a className="rounded-full bg-[#2368b5] px-4 py-3 font-bold text-white" href={memberEntries.savings.path}>點數折價券</a>
        <a className="rounded-full border-2 border-[#91bdf3] px-4 py-3 font-bold text-[#17345f]" href="#records">換罐紀錄</a>
      </nav>}

      {intent === 'profile' && <section className="grid grid-cols-2 gap-3">
        <StatCard label="已登錄罐數" value={dashboard.jarsDeposited} suffix="罐" />
        <StatCard label="已兌換獎勵" value={dashboard.rewardsRedeemed} suffix="次" />
      </section>}

      {intent === 'profile' && <section id="records" className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">換罐預購</h2>
          {!dashboard.storeUnavailable && !missingStore && <a href="/liff/refill" className="text-sm font-medium text-primary">線上預購</a>}
        </div>
        {dashboard.recentPreorders.length > 0 ? (
          <MemberPreorderList scope="recent" idToken={idToken} initial={dashboard.recentPreorders} more={dashboard.morePreorders}
            inlineReceipt={inlineReceipt} />
        ) : <p className="text-sm text-muted-foreground">目前沒有預購紀錄。</p>}
      </section>}

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-semibold">我的店家折價券</h2>
        {dashboard.availableCoupons.length > 0 ? dashboard.availableCoupons.map((coupon) => (
          <div key={coupon.couponCode} className="rounded-lg bg-[#fff7d6] p-3 text-sm">
            <div className="flex justify-between gap-3"><strong>NT${coupon.discountAmount}</strong><span>{coupon.couponCode}</span></div>
            <p className="mt-1 text-xs text-muted-foreground">限 {coupon.storeName} · 到期 {formatMemberDate(coupon.expiresAt)}</p>
          </div>
        )) : <p className="text-sm text-muted-foreground">
          {dashboard.storeReferenceOnly ? '目前沒有可用的店家折價券。' : missingStore ? '請先補上合作店家，再兌換折價券。'
            : dashboard.rewardProgress.canRedeem
              ? '回 LINE 聊天室輸入「兌換店家折價券」，確認後就能用 10 點換 NT$200 折價券。'
              : `再集 ${dashboard.rewardProgress.remaining} 點，就能換 NT$200 店家折價券。`}
        </p>}
      </section>

      {intent === 'profile' ? <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-semibold">最近輸入的序號</h2>
        {dashboard.recentCodes.length > 0 ? (
          <div className="space-y-2">{dashboard.recentCodes.map((item) => <div key={item.code} className="flex justify-between gap-3 text-sm"><code>{item.code}</code><span className="text-muted-foreground">{item.redeemedAt ? formatMemberDate(item.redeemedAt) : '已入帳'}</span></div>)}</div>
        ) : <p className="text-sm text-muted-foreground">{dashboard.storeReferenceOnly || missingStore
          ? '目前沒有登錄紀錄。' : '領取後，輸入新罐罐底的 8 位序號，驗證成功可得 1 點。'}</p>}
      </section> : backToProfile}

      <button
        type="button"
        onClick={retry}
        className="w-full text-center text-xs text-primary underline-offset-2 hover:underline"
      >
        重新整理
      </button>
    </div>
  );
}

function StatCard({ label, value, suffix }: { label: string; value: number; suffix: string }) {
  return (
    <div className="rounded-xl border bg-card p-3 text-center">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">
        {value}
        <span className="ml-0.5 text-sm font-normal text-muted-foreground">{suffix}</span>
      </p>
    </div>
  );
}
