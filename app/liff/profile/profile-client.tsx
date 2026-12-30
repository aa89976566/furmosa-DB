'use client';

import { useCallback, useEffect, useState } from 'react';
import { PetBook } from './member-pets';
import { PET_ROUTE } from '@/lib/customers/member-pets';
import { LiffShell } from '@/components/liff/liff-shell';
import { LiffStatus } from '@/components/liff/liff-status';
import { ecoNoteForJarCount } from '@/lib/line/jar-deposit-copy';

type Dashboard =
  | { registered: false }
  | {
      registered: true;
      name: string;
      customerCode: string;
      petName: string | null;
      petSpeciesLabel: string | null;
      petAgeYears: number | null;
      petBirthday: string | null;
      phone: string | null;
      storeName: string | null;
      pointsBalance: number;
      jarsDeposited: number;
      rewardsRedeemed: number;
      rewardProgress: {
        current: number;
        target: number;
        remaining: number;
        canRedeem: boolean;
        label: string;
      };
      recentCodes: { code: string; redeemedAt: string | null }[];
      recentPreorders: {
        id: string;
        orderType: string;
        totalAmount: number;
        status: string;
        statusLabel: string;
        createdAt: string;
        flavourName: string | null;
        storeName: string;
      }[];
      availableCoupons: {
        couponCode: string;
        discountAmount: number;
        storeName: string;
        expiresAt: string;
      }[];
    };

type Props = {
  liffId: string;
  petsEnabled?: boolean;
  mode?: 'profile' | 'merchant-bind';
  bindToken?: string;
};

export function LiffPetClient({ liffId }: { liffId: string }) {
  return (
    <LiffShell liffId={liffId} title="我的毛孩" variant="sunny" reconnectPath={PET_ROUTE} wide>
      {({ idToken }) => <PetBook idToken={idToken} />}
    </LiffShell>
  );
}

function PetsLink() {
  return (
    <a href={PET_ROUTE} className="mt-4 flex min-h-12 items-center justify-between gap-3 rounded-2xl bg-[#ffda54] px-4 py-3 font-bold text-[#17345f]">
      我的毛孩<span className="text-sm">查看與編輯 →</span>
    </a>
  );
}

export function LiffProfileClient({ liffId, petsEnabled = false, mode = 'profile', bindToken }: Props) {
  return (
    <LiffShell
      liffId={liffId}
      title={mode === 'merchant-bind' ? '綁定店家 LINE 通知' : '會員中心'}
    >
      {({ idToken }) =>
        mode === 'merchant-bind' ? (
          <MerchantBindBody idToken={idToken} bindToken={bindToken} />
        ) : (
          <ProfileBody idToken={idToken} petsEnabled={petsEnabled} />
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

function ProfileBody({ idToken, petsEnabled }: { idToken: string; petsEnabled: boolean }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/line/liff/me', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      });
      const data = (await res.json()) as { dashboard?: Dashboard; error?: string };
      if (!res.ok) throw new Error(data.error ?? '讀取失敗');
      setDashboard(data.dashboard ?? { registered: false });
    } catch (e) {
      setError(e instanceof Error ? e.message : '讀取失敗');
    } finally {
      setLoading(false);
    }
  }, [idToken]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return <p className="text-sm text-muted-foreground">載入中…</p>;
  }

  if (error) {
    return <LiffStatus message={error} variant="error" />;
  }

  if (!dashboard?.registered) {
    return (
      <div className="space-y-4">
        <LiffStatus
          message="還沒有找到會員資料。完成一次註冊後，會員中心就會直接顯示毛孩、合作店家、點數與預購紀錄。"
          variant="info"
        />
        <a
          href="/liff/register?return=%2Fliff%2Frefill%3Fview%3Dprofile"
          className="flex min-h-[48px] w-full items-center justify-center rounded-xl bg-primary px-4 font-medium text-primary-foreground"
        >
          完成會員註冊
        </a>
        {petsEnabled && <PetsLink />}
      </div>
    );
  }

  const eco = ecoNoteForJarCount(dashboard.jarsDeposited);
  const petBits = [
    dashboard.petSpeciesLabel,
    dashboard.petName ? `「${dashboard.petName}」` : null,
    dashboard.petAgeYears !== null ? `約 ${dashboard.petAgeYears} 歲` : null,
    dashboard.petBirthday ? `生日 ${dashboard.petBirthday}` : null,
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      <section className="rounded-xl border bg-card p-4 shadow-sm">
        <h2 className="text-sm font-medium text-muted-foreground">會員</h2>
        <p className="mt-1 text-lg font-semibold">{dashboard.name}</p>
        <p className="mt-1 text-xs text-muted-foreground">會員編號 {dashboard.customerCode}</p>
        {dashboard.phone && (
          <p className="mt-1 text-sm text-muted-foreground">手機 {dashboard.phone}</p>
        )}
        {petsEnabled && <PetsLink />}
        {petBits.length > 0 && (
          <p className="mt-2 text-sm text-foreground">毛孩：{petBits.join(' · ')}</p>
        )}
        <div className="mt-3 flex items-center justify-between border-t pt-3 text-sm">
          <span className="text-muted-foreground">綁定合作店家</span>
          <strong>{dashboard.storeName ?? '請由原店或 HQ 補登'}</strong>
        </div>
        {!dashboard.storeName ? (
          <div className="mt-3 space-y-2 border-t pt-3">
            <p className="text-xs leading-5 text-muted-foreground">
              只補上目前空白的店家；完成後，預購、點數與折價券會連到該店 POS。
            </p>
            <a
              href="/liff/register?return=%2Fliff%2Frefill%3Fview%3Dprofile"
              className="flex min-h-[48px] w-full items-center justify-center rounded-xl bg-primary px-4 font-medium text-primary-foreground"
            >
              補上合作店家
            </a>
          </div>
        ) : null}
      </section>

      <section className="rounded-xl border-2 border-[#8cbaf2] bg-[#eef6ff] p-4 shadow-[4px_5px_0_#ffd84d]">
        <h2 className="text-sm font-medium text-muted-foreground">罐罐點數</h2>
        <div className="mt-1 flex items-end justify-between gap-3">
          <p className="text-3xl font-bold tabular-nums text-primary">{dashboard.pointsBalance}<span className="ml-1 text-sm font-medium">點</span></p>
          <p className="text-right text-xs font-medium text-[#315d91]">{dashboard.rewardProgress.label}</p>
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-full bg-white">
          <div className="h-full rounded-full bg-[#ffd447]" style={{ width: `${Math.min(100, (dashboard.pointsBalance % 10 || (dashboard.pointsBalance >= 10 ? 10 : 0)) * 10)}%` }} />
        </div>
      </section>

      <section className="grid grid-cols-2 gap-3">
        <StatCard label="累積已換罐" value={dashboard.jarsDeposited} suffix="罐" />
        <StatCard label="已兌換獎勵" value={dashboard.rewardsRedeemed} suffix="次" />
      </section>

      {eco && (
        <p className="rounded-xl border border-dashed bg-muted/20 p-3 text-sm text-muted-foreground">{eco}</p>
      )}

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">換罐預購</h2>
          <a href="/liff/refill" className="text-sm font-medium text-primary">線上預購</a>
        </div>
        {dashboard.recentPreorders.length > 0 ? (
          <div className="divide-y">
            {dashboard.recentPreorders.map((order) => (
              <div key={order.id} className="py-3 first:pt-0 last:pb-0">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium">{order.flavourName ?? (order.orderType === 'exchange' ? '換罐預購' : '第一罐')}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{order.storeName} · {formatMemberDate(order.createdAt)}</p>
                  </div>
                  <div className="text-right"><p className="font-medium">NT${order.totalAmount}</p><p className="mt-1 text-xs text-primary">{order.statusLabel}</p></div>
                </div>
              </div>
            ))}
          </div>
        ) : <p className="text-sm text-muted-foreground">目前沒有預購紀錄。</p>}
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-semibold">我的店家折價券</h2>
        {dashboard.availableCoupons.length > 0 ? dashboard.availableCoupons.map((coupon) => (
          <div key={coupon.couponCode} className="rounded-lg bg-[#fff7d6] p-3 text-sm">
            <div className="flex justify-between gap-3"><strong>NT${coupon.discountAmount}</strong><span>{coupon.couponCode}</span></div>
            <p className="mt-1 text-xs text-muted-foreground">限 {coupon.storeName} · 到期 {formatMemberDate(coupon.expiresAt)}</p>
          </div>
        )) : <p className="text-sm text-muted-foreground">目前沒有可用折價券；集滿 10 點可兌換 NT$200。</p>}
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-semibold">最近輸入的序號</h2>
        {dashboard.recentCodes.length > 0 ? (
          <div className="space-y-2">{dashboard.recentCodes.map((item) => <div key={item.code} className="flex justify-between gap-3 text-sm"><code>{item.code}</code><span className="text-muted-foreground">{item.redeemedAt ? formatMemberDate(item.redeemedAt) : '已入帳'}</span></div>)}</div>
        ) : <p className="text-sm text-muted-foreground">領到新罐後，把罐底 8 位序號傳到 LINE，就會出現在這裡。</p>}
      </section>

      <p className="text-center text-xs text-muted-foreground">
        領到新罐後，在聊天室傳送新罐罐底的 8 位序號，即可累積 1 點。
      </p>

      <button
        type="button"
        onClick={() => void load()}
        className="w-full text-center text-xs text-primary underline-offset-2 hover:underline"
      >
        重新整理
      </button>
    </div>
  );
}

function formatMemberDate(value: string) {
  return new Intl.DateTimeFormat('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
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
