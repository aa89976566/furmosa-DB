// Only the first document's navigation timestamp crosses the LIFF redirect.
// The request carries elapsed milliseconds, never the timestamp or entry URL.
const storageKey = 'rf1216:entry-start';
const ttl = 30_000;
export const entryTimingHeader = 'x-rf1216-entry';

// The early SDK entry and React load this module in separate bundles.
declare global {
  interface Window { __rf1216EntryTimes?: number[] }
}

function now() {
  return Math.round(window.performance.timeOrigin + window.performance.now());
}

export function startEntryClock(primary: boolean) {
  if (typeof window === 'undefined') return;
  delete window.__rf1216EntryTimes;
  if (typeof window.performance?.now !== 'function') return;
  const origin = Math.round(window.performance.timeOrigin);
  if (!Number.isSafeInteger(origin) || origin <= 0) return;
  let first = origin;
  try {
    if (primary) {
      window.sessionStorage.setItem(storageKey, String(origin));
    } else {
      const saved = window.sessionStorage.getItem(storageKey);
      window.sessionStorage.removeItem(storageKey);
      const prior = saved && /^\d{1,15}$/.test(saved) ? Number(saved) : 0;
      if (prior > 0 && prior < origin && now() - prior < ttl) first = prior;
    }
  } catch { /* Storage is optional in embedded browsers. */ }
  window.__rf1216EntryTimes = [first, origin, now()];
}

export function markEntryClock(stage: 'init' | 'read' | 'paint') {
  const marks = typeof window !== 'undefined' && window.__rf1216EntryTimes;
  if (!Array.isArray(marks)) return;
  if (stage === 'init') {
    // A redirect leaves init pending. A resolved init no longer needs a marker.
    try { window.sessionStorage.removeItem(storageKey); } catch { /* optional */ }
  }
  if (marks.length === { init: 3, read: 4, paint: 5 }[stage]) marks.push(now());
}

export function entryTimingHeaders(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  const sample = window.__rf1216EntryTimes;
  delete window.__rf1216EntryTimes;
  if (!Array.isArray(sample) || sample.length !== 6 || !Array.from(sample).every(Number.isSafeInteger)) return {};
  const age = now() - sample[5];
  if (!Number.isFinite(age) || age < 0 || age >= ttl) return {};
  const spans = sample.slice(1).map((value, i) => value - sample[i]);
  const total = sample[5] - sample[0];
  if (spans.some(ms => ms < 0) || total <= 0 || total > ttl) return {};
  return { [entryTimingHeader]: spans.join(',') };
}

export function entryTimingSummary(value: string | null) {
  if (typeof value !== 'string' || value.length > 29 || !/^(?:0|[1-9]\d{0,4})(?:,(?:0|[1-9]\d{0,4})){4}$/.test(value)) return null;
  const [prior, boot, init, ready, receipt] = value.split(',').map(Number);
  const total = prior + boot + init + ready + receipt;
  if (!total || total > ttl) return null;
  return `rf1216-entry prior=${prior} boot=${boot} init=${init} ready=${ready} receipt=${receipt} total=${total}`;
}
