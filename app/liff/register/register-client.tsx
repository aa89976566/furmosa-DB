'use client';

import liff from '@line/liff';
import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Check } from 'lucide-react';
import { LiffShell } from '@/components/liff/liff-shell';
import { LiffStatus } from '@/components/liff/liff-status';
import { LinePetFields } from './line-pet-fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FURMOSA_OFFICIAL_LINE_CHAT_URL } from '@/lib/line/official-line';

import { memberEntries, memberEntry, unavailableStoreMessage, type MemberEntry } from './member-return';
import { isExpiredLogin, MemberRetry, useMemberDashboard, type MemberDashboard } from './member-query';
import { MemberLinkHelp } from './member-link-help';

type PartnerStoreOption = { slug: string; name: string };
type Props = { liffId: string; stores: PartnerStoreOption[] };
type ReturnMode = 'line' | 'mobile' | 'desktop';

export function LiffRegisterClient({ liffId, stores }: Props) {
  const intent = memberEntry(useSearchParams());
  const reconnectPath = intent ? memberEntries[intent].registration : '/liff/register';

  return (
    <LiffShell liffId={liffId} title="匠寵會員" variant="sunny" reconnectPath={reconnectPath}>
      {({ idToken }) => <RegisterGate idToken={idToken} stores={stores} reconnectPath={reconnectPath} intent={intent} />}
    </LiffShell>
  );
}

type GateProps = {
  idToken: string;
  stores: PartnerStoreOption[];
  reconnectPath: string;
  intent: MemberEntry | null;
};

function RegisterGate(props: GateProps) {
  const { idToken, stores, reconnectPath, intent } = props;
  const { dashboard, error, retry } = useMemberDashboard(idToken);
  if (error) return <MemberRetry reconnectPath={reconnectPath} expired={error === 'expired'} retry={retry} />;
  if (!dashboard) return <LiffStatus message="正在確認會員資料…" variant="info" />;
  if (dashboard.registered && (dashboard.hasStoreBinding || dashboard.storeName || dashboard.storeUnavailable)) {
    return <ExistingMember dashboard={dashboard} intent={intent} />;
  }
  if (!stores.length) {
    return (
      <div className="space-y-4">
        <LiffStatus message="目前沒有可選的合作店家，請稍後再試。" variant="info" />
        <Button type="button" className="min-h-12 w-full rounded-full bg-[#2368b5] font-bold text-white" onClick={() => window.location.replace(reconnectPath)}>
          重新載入合作店家
        </Button>
        {!dashboard.registered && <MemberLinkHelp intent={intent ?? 'profile'} retry={retry} />}
      </div>
    );
  }
  if (dashboard.registered) return <MissingStoreForm {...props} retry={retry} />;
  return <RegisterForm {...props} retry={retry} />;
}

type FormProps = GateProps & { retry: () => void };

function MissingStoreForm({ idToken, stores, reconnectPath, intent, retry }: FormProps) {
  const destination = memberEntries[intent ?? 'refill'];
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loginExpired, setLoginExpired] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    try {
      const res = await fetch('/api/line/liff/store', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken, signupStore: String(form.get('signupStore') ?? '') }),
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (isExpiredLogin(res.status, data.error)) return setLoginExpired(true);
      if (res.ok && data.ok) return window.location.replace(destination.path);
      if (res.status !== 400) return retry();
      setError(data.error ?? '無法儲存合作店家');
      submitting.current = false;
      setBusy(false);
    } catch {
      // An interrupted save may already have succeeded. Check membership, never replay the write.
      retry();
    }
  }

  if (loginExpired) return <MemberRetry reconnectPath={reconnectPath} expired />;
  return (
    <form onSubmit={onSubmit} className="space-y-5 rounded-[28px] border-2 border-[#5b9bec] bg-white p-5 text-[#17345f] shadow-[6px_7px_0_#ffd84d]">
      <div>
        <p className="text-xs font-bold tracking-[0.12em] text-[#5a78a0]">會員資料補充</p>
        <h2 className="mt-1 text-2xl font-bold">補上取貨店家</h2>
        <p className="mt-2 text-sm leading-6 text-[#52677e]">補上合作店家後就能{destination.action}，不用重新註冊。</p>
      </div>
      <Field label="換罐合作店家（必填）">
        <select name="signupStore" required defaultValue="" className="h-12 w-full rounded-2xl border-2 border-[#91bdf3] bg-[#f8fbff] px-4 text-base text-[#17345f] focus:outline-none focus:ring-2 focus:ring-[#2368b5]">
          <option value="" disabled>請選擇領取與換罐的店家</option>
          {stores.map((store) => <option key={store.slug} value={store.slug}>{store.name}</option>)}
        </select>
      </Field>
      {error ? <LiffStatus message={error} variant="error" /> : null}
      <Button type="submit" disabled={busy} className="min-h-12 w-full rounded-full bg-[#2368b5] text-base font-bold text-white shadow-[4px_5px_0_#ffd84d] hover:bg-[#1c5798]">
        {busy ? '正在儲存…' : `儲存並${destination.action}`}
      </Button>
      <p className="text-center text-xs leading-5 text-zinc-500">選定後如需更換，請聯絡原店或匠寵。</p>
    </form>
  );
}

function ExistingMember({
  dashboard, intent,
}: {
  dashboard: Extract<MemberDashboard, { registered: true }>;
  intent: MemberEntry | null;
}) {
  const destination = intent ? memberEntries[intent] : null;
  useEffect(() => {
    if (destination) window.location.replace(destination.path);
  }, [destination]);
  if (destination) return <a className="block p-4 text-center font-bold underline" href={destination.path}>{destination.action}</a>;
  return (
    <section className="space-y-4 rounded-[28px] border-2 border-[#5b9bec] bg-white p-5 text-[#17345f] shadow-[6px_7px_0_#ffd84d]">
      <div>
        <h2 className="text-2xl font-bold">我的會員資料</h2>
        {dashboard.storeUnavailable && <p className="mt-2 text-sm leading-6">{unavailableStoreMessage(dashboard)}</p>}
      </div>
      <dl className="divide-y divide-[#d8e6f7] rounded-2xl bg-[#eef6ff] px-4">
        <div className="flex items-center justify-between py-3"><dt>會員</dt><dd className="font-bold">{dashboard.name}</dd></div>
        {dashboard.petName ? <div className="flex items-center justify-between py-3"><dt>毛孩</dt><dd className="font-bold">{dashboard.petName}</dd></div> : null}
        <div className="flex items-center justify-between py-3"><dt>合作店家</dt><dd className="font-bold">{dashboard.storeName ?? '請聯絡匠寵確認'}</dd></div>
        <div className="flex items-center justify-between py-3"><dt>本店換罐點數</dt><dd className="font-bold">{dashboard.pointsBalance} 點</dd></div>
      </dl>
      {!dashboard.storeReferenceOnly && <p className="text-sm leading-6 text-[#52677e]">領取後輸入新罐罐底的 8 位序號，驗證成功可得 1 點。集滿 10 點可兌換 NT$200 店家折價券。</p>}
      {!dashboard.storeUnavailable && <a href="/liff/refill" className="flex min-h-12 w-full items-center justify-center rounded-full bg-[#2368b5] px-5 text-base font-bold text-white">線上預購換罐</a>}
      <a href="/liff/refill?view=profile" className="flex min-h-12 w-full items-center justify-center rounded-full border-2 border-[#91bdf3] bg-white px-5 text-base font-bold text-[#17345f]">我的會員與紀錄</a>
      <p className="text-center text-xs leading-5 text-zinc-500">需要更換合作店家時，請聯絡原店或匠寵。</p>
    </section>
  );
}

function RegisterForm({ idToken, stores, intent, reconnectPath, retry }: FormProps) {
  const destination = intent ? memberEntries[intent] : null;
  const submitting = useRef(false);
  const [loginExpired, setLoginExpired] = useState(false);
  const autoCloseTimerRef = useRef<number | null>(null);
  const autoCloseScheduledRef = useRef(false);
  const successHeadingRef = useRef<HTMLHeadingElement>(null);
  const [status, setStatus] = useState<{
    type: 'idle' | 'loading' | 'ok' | 'err';
    text?: string;
  }>({ type: 'idle' });
  const [returnMode, setReturnMode] = useState<ReturnMode>('desktop');

  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (status.type === 'ok') {
      successHeadingRef.current?.focus();
    }
  }, [status.type]);

  function returnToOfficialLineChat() {
    try {
      if (liff.isInClient()) {
        const context = liff.getContext();
        if (context?.type === 'utou') {
          liff.closeWindow();
          return;
        }
        liff.openWindow({ url: FURMOSA_OFFICIAL_LINE_CHAT_URL, external: false });
        return;
      }
    } catch {
      // Fall through to the universal LINE URL below.
    }
    window.location.href = FURMOSA_OFFICIAL_LINE_CHAT_URL;
  }

  function resolveReturnMode(): ReturnMode {
    try {
      if (liff.isInClient()) return 'line';
      const os = liff.getOS();
      return os === 'ios' || os === 'android' ? 'mobile' : 'desktop';
    } catch {
      return 'desktop';
    }
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setStatus({ type: 'loading' });
    const fd = new FormData(e.currentTarget);

    const petSpecies = String(fd.get('petSpecies') ?? '').trim() || null;
    const body = {
      idToken,
      name: String(fd.get('name') ?? ''),
      phone: String(fd.get('phone') ?? '').trim() || null,
      signupStore: String(fd.get('signupStore') ?? '').trim(),
      petSpecies,
      petSpeciesOther: String(fd.get('petSpeciesOther') ?? '').trim() || null,
      petName: String(fd.get('petName') ?? '').trim() || null,
      next: intent ?? undefined,
    };

    try {
      const res = await fetch('/api/line/liff/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; isNew?: boolean };
      if (isExpiredLogin(res.status, data.error)) return setLoginExpired(true);
      if (!res.ok || !data.ok || typeof data.isNew !== 'boolean') {
        if (res.status !== 400) return retry();
        submitting.current = false;
        setStatus({ type: 'err', text: data.error ?? '無法儲存，請確認資料後再試。' });
        return;
      }
      // Another tab may have registered this account. Read its current binding before continuing.
      if (!data.isNew) return retry();
      if (destination) {
        window.location.replace(destination.path);
        return;
      }
      const nextReturnMode = resolveReturnMode();
      setReturnMode(nextReturnMode);
      setStatus({ type: 'ok' });
      if (nextReturnMode === 'line' && !autoCloseScheduledRef.current) {
        autoCloseScheduledRef.current = true;
        autoCloseTimerRef.current = window.setTimeout(returnToOfficialLineChat, 1200);
      }
    } catch {
      retry();
    }
  }

  if (loginExpired) return <MemberRetry reconnectPath={reconnectPath} expired />;
  if (status.type === 'ok') {
    return (
      <section
        className="rounded-[28px] border-2 border-[#5b9bec] bg-white px-5 py-8 text-center shadow-[6px_7px_0_#ffd84d]"
        role="status"
        aria-live="polite"
      >
        <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#ffd84d] text-[#17345f]">
          <Check className="h-8 w-8" strokeWidth={2.5} aria-hidden="true" />
        </span>
        <h2
          ref={successHeadingRef}
          tabIndex={-1}
          className="mt-5 text-2xl font-bold tracking-tight text-[#17345f] outline-none"
        >
          已加入匠寵會員
        </h2>
        <p className="mt-2 text-sm leading-6 text-zinc-600">
          {returnMode === 'line'
            ? '正在帶您回到 LINE…'
            : '資料已儲存，可以回到匠寵官方帳號繼續。'}
        </p>

        {returnMode === 'line' ? (
          <>
            <Button
              type="button"
              className="mt-6 min-h-12 w-full rounded-full bg-[#2368b5] text-base font-semibold text-white hover:bg-[#1c5798]"
              onClick={returnToOfficialLineChat}
            >
              回到匠寵 LINE 對話
            </Button>
            <a
              href={FURMOSA_OFFICIAL_LINE_CHAT_URL}
              className="mt-4 inline-flex min-h-11 items-center justify-center text-sm font-semibold text-[#2368b5] underline underline-offset-4"
            >
              開啟匠寵官方帳號
            </a>
            <p className="mt-3 text-xs leading-5 text-zinc-500">
              從匠寵對話開啟時會直接返回；其他入口請點上方按鈕。
            </p>
          </>
        ) : (
          <>
            <a
              href={FURMOSA_OFFICIAL_LINE_CHAT_URL}
              target={returnMode === 'desktop' ? '_blank' : undefined}
              rel={returnMode === 'desktop' ? 'noopener noreferrer' : undefined}
              className="mt-6 inline-flex min-h-12 w-full items-center justify-center rounded-full bg-[#2368b5] px-5 text-base font-semibold text-white hover:bg-[#1c5798]"
            >
              {returnMode === 'mobile' ? '開啟 LINE 匠寵對話' : '開啟匠寵官方帳號'}
            </a>
            <p className="mt-3 text-xs leading-5 text-zinc-500">
              {returnMode === 'desktop'
                ? '官方帳號會在新分頁開啟，本頁將保留。'
                : '將開啟 LINE，回到匠寵官方帳號繼續。'}
            </p>
          </>
        )}
      </section>
    );
  }

  return (
    <form
      className="space-y-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]"
      onSubmit={onSubmit}
      aria-busy={status.type === 'loading'}
    >
      <div className="flex justify-center">
        <span className="inline-flex items-center gap-2 rounded-full border-2 border-[#91bdf3] bg-white px-4 py-2 text-xs font-bold text-[#17345f] shadow-[3px_3px_0_#ffd84d]">
          <span className="h-2 w-2 rounded-full bg-[#2368b5]" aria-hidden="true" />
          {destination ? `完成後將${destination.action}` : '完成後會帶你回到 LINE 對話'}
        </span>
      </div>

      <MemberLinkHelp intent={intent ?? 'profile'} retry={retry} disabled={status.type === 'loading'} />
      <section className="overflow-hidden rounded-[28px] border-2 border-[#5b9bec] bg-white shadow-[6px_7px_0_#ffd84d]">
        <div className="relative mx-auto h-44 w-full bg-[#fffaf0]">
          <Image
            src="/line/refill/intro-products.png"
            alt="匠寵換罐計畫的棒棒牛、菜菜雞與脆脆鴨真實罐裝"
            fill
            priority
            sizes="(max-width: 448px) 100vw, 416px"
            className="object-cover object-[center_34%]"
          />
        </div>
        <div className="space-y-3 p-5">
          <div className="flex items-end gap-3">
            <span
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#2368b5] text-sm font-black text-white"
              aria-hidden="true"
            >
              匠
            </span>
            <div className="max-w-[82%] rounded-[22px] rounded-bl-md bg-[#eef6ff] px-4 py-3 text-[#17345f]">
              <h2 className="text-base font-bold">嗨！先告訴我怎麼稱呼你？</h2>
              <p className="mt-1 text-sm leading-6 text-[#52677e]">
                只需基本資料，毛孩資料可以之後再補。
              </p>
            </div>
          </div>
          <div className="flex justify-end">
            <span className="rounded-full bg-[#ffd84d] px-3 py-1 text-xs font-bold text-[#17345f]">
              約 30 秒
            </span>
          </div>
        </div>
      </section>

      <section className="space-y-4 rounded-[28px] border-2 border-[#91bdf3] bg-white p-5">
        <div>
          <p className="text-xs font-bold tracking-[0.12em] text-[#5a78a0]">你的回覆</p>
          <h2 className="mt-1 text-base font-bold text-[#17345f]">基本資料</h2>
        </div>

        <Field label="您的稱呼（必填）">
          <Input
            name="name"
            required
            maxLength={80}
            placeholder="例：王小姐"
            autoComplete="name"
            className="h-12 rounded-2xl border-2 border-[#91bdf3] bg-[#f8fbff] px-4 text-base text-[#17345f] focus-visible:ring-[#2368b5]"
          />
        </Field>

        <Field label="手機（選填）">
          <Input
            name="phone"
            type="tel"
            inputMode="tel"
            maxLength={20}
            placeholder="例：0912345678"
            autoComplete="tel"
            className="h-12 rounded-2xl border-2 border-[#91bdf3] bg-[#f8fbff] px-4 text-base text-[#17345f] focus-visible:ring-[#2368b5]"
          />
        </Field>

        <Field label="合作店家（必填）">
          <select
            name="signupStore"
            required
            defaultValue=""
            className="h-12 w-full rounded-2xl border-2 border-[#91bdf3] bg-[#f8fbff] px-4 text-base text-[#17345f] focus:outline-none focus:ring-2 focus:ring-[#2368b5]"
          >
            <option value="" disabled>請選擇平常換罐的店家</option>
            {stores.map((store) => <option key={store.slug} value={store.slug}>{store.name}</option>)}
          </select>
          <p className="mt-2 text-xs leading-5 text-[#52677e]">選定後如需更換，請聯絡原店或匠寵。</p>
        </Field>
      </section>

      <LinePetFields />

      {status.type === 'err' && status.text && (
        <div role="alert">
          <LiffStatus message={status.text} variant="error" />
        </div>
      )}

      <Button
        type="submit"
        className="min-h-12 w-full rounded-full bg-[#2368b5] text-base font-bold text-white shadow-[4px_5px_0_#ffd84d] hover:bg-[#1c5798]"
        disabled={status.type === 'loading'}
      >
        {status.type === 'loading' ? '正在完成…' : destination ? `完成並${destination.action}` : '完成並回到 LINE'}
      </Button>

      <p className="px-2 text-center text-xs leading-5 text-zinc-500">
        送出即代表同意讓匠寵以此 LINE 建立毛孩服務紀錄。
      </p>
    </form>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-2 block text-sm font-semibold text-[#17345f]">{label}</label>
      {children}
    </div>
  );
}
