import { PET_LIMIT, type MemberPet } from './member-pets';

export type LinkPlan =
  | { kind: 'confirm'; lineCount: number; webCount: number; sameNames: boolean }
  | { kind: 'blocked'; reason: 'capacity' | 'conflict' }
  | { kind: 'linked' };

// Inputs are already authenticated snapshots. This is a pure merge policy, NOT
// authentication. Never accept a linked/unlinked state or a pet list from a client.
export function planPetLink(line: MemberPet[], web: MemberPet[], state: 'new' | 'linked' | 'conflict'): LinkPlan {
  if (state === 'linked') return { kind: 'linked' };
  const ids = [...line, ...web].map(p => p.id);
  if (state !== 'new' || new Set(ids).size !== ids.length || web.some(p => p.id === 'primary'))
    return { kind: 'blocked', reason: 'conflict' };
  if (ids.length > PET_LIMIT) return { kind: 'blocked', reason: 'capacity' };
  const lineNames = new Set(line.map(p => p.name.trim()).filter(Boolean));
  return { kind: 'confirm', lineCount: line.length, webCount: web.length,
    sameNames: web.some(p => lineNames.has(p.name.trim())) };
}

// Only after explicit consent, re-read both versions inside the same transaction.
// Refuse stale previews or changes in ownership. No deduplication by name or species.
export function combineConfirmedPets(
  line: MemberPet[], web: MemberPet[],
  check: { binding: 'new' | 'linked' | 'conflict'; consent: boolean;
    currentLine: string; currentWeb: string; reviewedLine: string; reviewedWeb: string },
) {
  if (!check.consent || !check.currentLine || !check.currentWeb ||
      check.currentLine !== check.reviewedLine || check.currentWeb !== check.reviewedWeb ||
      planPetLink(line, web, check.binding).kind !== 'confirm') return null;
  return [...line, ...web];
}
