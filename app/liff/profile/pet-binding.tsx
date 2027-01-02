'use client';

import { useCallback, useEffect, useState } from 'react';
import { LiffShell } from '@/components/liff/liff-shell';
import { ACCOUNT_PETS, PET_LINK, PET_LOGIN } from '@/lib/customers/member-pets';
import type { LinkReview } from '@/lib/customers/member-pet-store';
import { accountAction } from '../member-pets/web-pet-book';
import { PetLinkPanel } from './pet-link-panel';
import { ReloadNeeded } from './member-pets';

export function LiffPetBinding({ liffId }: { liffId: string }) {
  return <LiffShell liffId={liffId} title="綁定我的毛孩" variant="sunny" reconnectPath={PET_LINK} wide>
    {({ idToken }) => <PetBinding key={idToken} idToken={idToken} />}
  </LiffShell>;
}

type Review = LinkReview & { lineName?: string };

export function PetBinding({ idToken }: { idToken: string }) {
  const [review, setReview] = useState<Review | null>(null);
  const [problem, setProblem] = useState('');
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const result = await accountAction<Review>({ action: 'review', idToken }, signal);
    if (!signal?.aborted) setReview(result);
  }, [idToken]);
  useEffect(() => {
    const abort = new AbortController();
    refresh(abort.signal).catch(e => {
      if (!abort.signal.aborted) setProblem(e instanceof ReloadNeeded ? e.message : '暫時無法確認帳號，請稍後再試。');
    });
    return () => abort.abort();
  }, [refresh]);
  if (problem) return <div role="alert" className="space-y-3">
    <p>{problem}</p>
    <a className="block min-h-11 font-bold underline" href={PET_LOGIN}>重新登入官網會員</a>
    <a className="block min-h-11 underline" href={ACCOUNT_PETS}>回到我的毛孩</a>
  </div>;
  if (!review) return <p role="status">正在核對官網與 LINE 帳號…</p>;
  const back = () => window.location.replace(ACCOUNT_PETS);
  return <div className="space-y-4">
    {review.lineName && <p className="break-all font-bold">目前登入的 LINE 帳號為 {review.lineName}</p>}
    <PetLinkPanel status={review.plan} onCancel={back} onReview={() => refresh()}
      onConfirm={async () => {
        const { reviewedLine, reviewedWeb } = review;
        if (!reviewedLine || !reviewedWeb || review.plan.kind !== 'confirm') throw new Error('請先核對帳號');
        const result = await accountAction<Review>({ action: 'confirm', idToken, reviewedLine, reviewedWeb, consent: true });
        if (result.plan.kind !== 'linked') throw new Error('請重新核對帳號');
        setReview(result);
      }} />
    {review.plan.kind === 'linked' && <a className="block min-h-11 font-bold underline" href={ACCOUNT_PETS}>查看共用的毛孩資料</a>}
  </div>;
}
