import {
  canonicalizeParsedKind,
  parseCanonicalLineIntent,
  type CanonicalLineIntent,
} from '@/lib/line/canonical-intents';

export type CanonicalLineIntentRequest = {
  intent: CanonicalLineIntent;
  source: 'legacy_text' | 'legacy_postback';
};

type LegacyLineEntry =
  | { type: 'text'; value: string }
  | { type: 'postback'; value: string };

const LEGACY_POSTBACK_KIND: Readonly<Record<string, string>> = {
  hub_jar: 'hub_jar',
  hub_chaos: 'hub_chaos',
  hub_wild: 'hub_wild',
  hub_home: 'hub_wild',
  wild_story: 'hub_wild',
  activity: 'hub_chaos',
  unbox: 'hub_chaos',
  contact: 'hub_wild',
};

export function adaptLegacyLineEntry(
  entry: LegacyLineEntry,
): CanonicalLineIntentRequest | null {
  if (entry.type === 'text') {
    const intent = parseCanonicalLineIntent(entry.value);
    if (!intent || !['預約美容', '漂亮一下', '一起野放', '野放一下', '回家', '還有很多故事'].includes(entry.value.trim())) {
      return null;
    }
    return { intent, source: 'legacy_text' };
  }

  const params = new URLSearchParams(entry.value);
  if (params.getAll('jd').length !== 1) return null;
  const action = params.get('jd');
  if (!action) return null;
  const oldHub = action.startsWith('chaos_') || action.startsWith('hub_');
  const parsedKind = Object.hasOwn(LEGACY_POSTBACK_KIND, action)
    ? LEGACY_POSTBACK_KIND[action]
    : oldHub ? 'hub_chaos' : null;
  if (!parsedKind) return null;
  const intent = canonicalizeParsedKind(parsedKind);
  return intent ? { intent, source: 'legacy_postback' } : null;
}
