'use client';

import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { LinkPlan } from '@/lib/customers/member-pet-link';

type LinkProps = {
  status: LinkPlan | { kind: 'unlinked' };
  onReview: () => Promise<void>;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
};

// The parent owns both authenticated sessions. Only counts, never credentials
// or profile contents, are passed to this confirmation panel.
export function PetLinkPanel({ status, onReview, onConfirm, onCancel }: LinkProps) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function submit(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailed(false);
    try { await fn(); }
    catch { setFailed(true); }
    finally { lock.current = false; setBusy(false); }
  }
  if (status.kind === 'linked') return (
    <p role="status" className="flex items-center gap-2 text-sm leading-6 text-[#435c79]">
      <span className="h-2 w-2 shrink-0 rounded-full bg-[#218553]" aria-hidden />
      已綁定 LINE，官網和 LINE 共用同一份毛孩資料。
    </p>
  );
  if (status.kind === 'blocked') return (
    <div role="alert" className="rounded-2xl bg-[#fff1d2] p-4 text-[#803d11]">
      {status.reason === 'capacity' ? '兩邊合計超過 12 隻，請先聯絡匠寵客服。' :
        '帳號綁定需要確認，請聯絡匠寵客服。'}原本的資料都會保留。
      <button type="button" className="block min-h-11 font-bold underline" onClick={onCancel}>返回我的毛孩</button>
    </div>
  );
  const reviewing = status.kind === 'confirm';
  return (
    <section aria-label="LINE 帳號綁定" className="rounded-[22px] border-2 border-[#ead189] bg-[#fff7d7] p-4 text-[#17345f] sm:p-5">
      <p className="text-lg font-black">{reviewing ? '確認要共用這些毛孩資料嗎？' : '在 LINE 填過毛孩資料嗎？'}</p>
      {reviewing ? <div className="mt-2 space-y-2">
        <p>LINE 有 {status.lineCount} 隻，官網有 {status.webCount} 隻。綁定後會保留全部 {status.lineCount + status.webCount} 筆資料，之後兩邊都能查看和編輯。</p>
        {status.sameNames && <p className="font-bold text-[#803d11]">有同名的毛孩，會分開保留，請確認後再綁定。</p>}
        <p>請確認登入的是你自己的 LINE 帳號。</p>
      </div> : <p className="mt-1 leading-6">綁定後就能帶入舊資料。沒有 LINE 也可以直接新增毛孩。</p>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="button" disabled={busy} className="min-h-11 rounded-full border-0 bg-[#17345f] px-5 font-bold text-white hover:bg-[#1d549a]"
          onClick={() => void submit(reviewing && !failed ? onConfirm : onReview)}>
          {busy ? '確認中…' : failed ? '重新確認帳號' : reviewing ? '確認綁定並共用' : '綁定 LINE'}
        </Button>
        {reviewing && <button type="button" className="min-h-11 px-2 font-bold underline" disabled={busy}
          onClick={() => { setFailed(false); onCancel(); }}>先不要</button>}
      </div>
      {failed && <p role="alert" className="mt-2 text-[#803d11]">無法確認最新狀態，請重新核對再繼續。</p>}
    </section>
  );
}
