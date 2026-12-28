'use client';

import { useState } from 'react';
import { PetBookView } from './member-pets';
import { PetLinkPanel } from './pet-link-panel';
import type { LinkPlan } from '@/lib/customers/member-pet-link';
import type { PetCommand, PetList } from '@/lib/customers/member-pets';

export type AccountPetGateway = {
  request: (command: PetCommand, signal?: AbortSignal) => Promise<PetList>;
  review: () => Promise<LinkPlan>;
  confirm: () => Promise<void>;
};

// Mount this component with a new React key on every authenticated identity change.
// The gateway must validate both accounts independently and commit atomically.
export function AccountPetBook({ gateway, linked, reloadHref }: {
  gateway: AccountPetGateway; linked: boolean; reloadHref: string;
}) {
  const [status, setStatus] = useState<LinkPlan | {kind: 'unlinked'}>(
    linked ? { kind: 'linked' } : { kind: 'unlinked' });
  const panel = <PetLinkPanel status={status}
    onReview={async () => setStatus(await gateway.review())}
    onConfirm={async () => { await gateway.confirm(); setStatus({ kind: 'linked' }); }}
    onCancel={() => setStatus({ kind: 'unlinked' })} />;
  // Hide edits while reviewing. Always reload the latest list after a decision.
  if (status.kind === 'confirm' || status.kind === 'blocked') return panel;
  return <PetBookView key={status.kind} request={gateway.request} notice={panel} reloadHref={reloadHref} />;
}
