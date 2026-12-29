'use client';

import { useState } from 'react';
import { PetBookView } from './member-pets';
import { PetLinkPanel } from './pet-link-panel';
import type { LinkPlan } from '@/lib/customers/member-pet-link';
import type { PetCommand, PetList } from '@/lib/customers/member-pets';

export type AccountPetGateway = {
  request: (command: PetCommand, signal?: AbortSignal) => Promise<PetList>;
} & ({
  review: () => Promise<LinkPlan>;
  confirm: () => Promise<void>;
} | { openLink: () => void });

// Mount this component with a new React key on every authenticated identity change.
// The gateway must validate both accounts independently and commit atomically.
export function AccountPetBook({ gateway, linked, reloadHref, canLink = true }: {
  gateway: AccountPetGateway; linked: boolean; reloadHref: string; canLink?: boolean;
}) {
  const [status, setStatus] = useState<LinkPlan | {kind: 'unlinked'}>(
    linked ? { kind: 'linked' } : { kind: 'unlinked' });
  const panel = !canLink ? <p role="status">測試站尚未設定 LINE 綁定。你仍可在官網編輯毛孩資料。</p>
    : <PetLinkPanel status={status}
    onReview={async () => {
      if ('openLink' in gateway) gateway.openLink();
      else setStatus(await gateway.review());
    }}
    onConfirm={async () => {
      if (!('confirm' in gateway)) throw new Error('請先確認 LINE 帳號');
      await gateway.confirm();
      setStatus({ kind: 'linked' });
    }}
    onCancel={() => setStatus({ kind: 'unlinked' })} />;
  // Hide edits while reviewing. Always reload the latest list after a decision.
  if (status.kind === 'confirm' || status.kind === 'blocked') return panel;
  return <PetBookView key={status.kind} request={gateway.request} notice={isLinked => isLinked
    ? <p role="status">已綁定 LINE，兩邊都能查看和編輯這些毛孩資料。</p> : panel} reloadHref={reloadHref} />;
}
