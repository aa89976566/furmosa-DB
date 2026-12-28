// Called only by the independent Preview's receipt and profile launchers. The first
// document shares only timestamps across the SDK redirect, never an identity.
const receiptKey = 'rf1216:entry-start';
const profileKey = 'rf1216:profile-start';
const ttl = 30_000;
const stages = { init: 5, read: 6, response: 7, paint: 8 } as const;

declare global {
  interface Window { __rf1216EntryTimes?: number[]; __rf1216FirstByte?: number; __rf1216ProfileClock?: boolean }
}

export type EntryReport = { total: number; status: number } | null;

export function startEntryClock(primary: boolean, view: 'receipt' | 'profile' = 'receipt') {
  if (typeof window === 'undefined') return;
  const profile = view === 'profile';
  const storageKey = profile ? profileKey : receiptKey;
  if (profile && window.__rf1216ProfileClock && window.__rf1216EntryTimes) return;
  delete window.__rf1216EntryTimes;
  delete window.__rf1216FirstByte;
  delete window.__rf1216ProfileClock;
  if (typeof window.performance?.now !== 'function') return;
  // Use one fixed document origin across the SDK and React bundles, even
  // on WebViews that expose only navigationStart or the monotonic clock.
  const elapsed = window.performance.now();
  const origin = Math.round(window.performance.timeOrigin || window.performance.timing?.navigationStart ||
    (Date.now() - elapsed));
  const started = origin + Math.round(elapsed);
  if (!Number.isSafeInteger(origin) || origin <= 0 || !Number.isSafeInteger(started)) return;
  let first = origin;
  let boot = origin;
  let response = origin;
  try {
    const nav = window.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (nav && nav.responseStart > 0 && origin + Math.round(nav.responseStart) <= started) {
      response += Math.round(nav.responseStart);
    }
  } catch { /* Without navigation timing, boot includes time to first byte. */ }
  try {
    if (primary) {
      const start = [origin, started];
      if (response > origin) start.push(response);
      window.sessionStorage.setItem(storageKey, start.join(','));
    } else {
      const saved = window.sessionStorage.getItem(storageKey);
      window.sessionStorage.removeItem(storageKey);
      if (saved && /^\d{1,15},\d{1,15}(?:,\d{1,15})?$/.test(saved)) {
        const [start, launch, byte] = saved.split(',').map(Number);
        if (start > 0 && start <= launch && launch <= origin && started - start < ttl) {
          first = start;
          boot = launch;
          if (start < byte && byte <= launch) window.__rf1216FirstByte = byte - start;
        }
      }
    }
  } catch { /* Storage is optional in embedded browsers. */ }
  // The early SDK entry and React load this module in separate bundles.
  window.__rf1216EntryTimes = [first, boot, origin, response, started];
  if (profile) window.__rf1216ProfileClock = true;
}

export function markEntryClock(stage: keyof typeof stages, report?: (result: EntryReport) => void) {
  const marks = typeof window !== 'undefined' && window.__rf1216EntryTimes;
  if (!Array.isArray(marks) || marks.length !== stages[stage]) {
    if (stage === 'paint') report?.(null);
    return;
  }
  if (stage === 'init') {
    // When the SDK redirects, init stays pending and the next document takes the marker.
    try { window.sessionStorage.removeItem(window.__rf1216ProfileClock ? profileKey : receiptKey); } catch { /* optional */ }
  }
  marks.push(marks[2] + Math.round(window.performance.now()));
  if (stage !== 'paint') return;
  submitEntryClock(marks, report);
}

const stops = ['init-timeout','read-timeout','init-failed','read-failed','left'] as const;
type StopReason = typeof stops[number];

// Keep the interrupted span's elapsed time and leave unvisited spans at zero.
// The server separates these events from completed paints. Never send error text.
export function stopEntryClock(reason: StopReason) {
  if (typeof window === 'undefined') return;
  const marks = window.__rf1216EntryTimes;
  if (!Array.isArray(marks) || marks.length < 5 || marks.length > 8) return;
  const end = marks[2] + Math.round(window.performance.now());
  while (marks.length < 9) marks.push(end);
  submitEntryClock(marks, undefined, reason);
}

function submitEntryClock(marks: number[], report?: (result: EntryReport) => void, reason?: StopReason) {
  const firstByte = window.__rf1216FirstByte;
  const profile = window.__rf1216ProfileClock === true;
  delete window.__rf1216ProfileClock;
  if (profile && reason) {
    try { window.sessionStorage.removeItem(profileKey); } catch { /* optional */ }
  }
  delete window.__rf1216FirstByte;
  delete window.__rf1216EntryTimes;
  if (!Array.from(marks).every(Number.isSafeInteger)) return report?.(null);
  const spans = marks.slice(1).map((value, i) => value - marks[i]);
  if (!validSpans(spans)) return report?.(null);
  const total = marks[8] - marks[0];
  const failed = () => report?.({ total, status: 0 });
  try {
    // Send only the origin so older WebViews can prove same-origin even
    // without Sec-Fetch-Site. Never include a path, order or login query.
    void window.fetch('/api/line/liff/entry-timing', {
      method: 'POST', mode: 'same-origin', redirect: 'error', keepalive: true, referrerPolicy: 'origin',
      headers: {
        'Content-Type': 'application/json',
        ...(profile ? { 'X-Entry-View': 'profile' } : {}),
        ...(reason ? { 'X-Receipt-Stop':reason } : {}),
        ...(firstByte ? { 'X-Receipt-First-Byte':String(firstByte) } : {}),
      },
      body: JSON.stringify(spans),
    }).then(response => report?.({ total, status: response.status }), failed);
  } catch { failed(); } // No retries. Timing never gates a receipt.
}

function validSpans(spans: number[]) {
  const total = spans.reduce((sum, ms) => sum + ms, 0);
  return spans.length === 8 && spans.every(ms => Number.isSafeInteger(ms) && ms >= 0) && total > 0 && total <= ttl;
}

// Eight unsigned relative durations, each at most five digits, with no free text.
export const maxTimingBytes = 49;
export function entryTimingSummary(value: string, reason: string | null = null, firstByte: string | null = null,
  view: string | null = null) {
  if (view !== null && view !== 'profile') return null;
  if (reason !== null && !stops.some(r => r === reason)) return null;
  if (value.length > maxTimingBytes || !/^\[(?:0|[1-9]\d{0,4})(?:,(?:0|[1-9]\d{0,4})){7}\]$/.test(value)) return null;
  const spans = value.slice(1, -1).split(',').map(Number);
  if (!validSpans(spans)) return null;
  const names = ['firstBoot', 'redirect', 'ttfb', 'boot', 'init', 'ready', 'read', 'paint'];
  const total = spans.reduce((sum, ms) => sum + ms, 0);
  const label = view === 'profile'
    ? (reason ? 'rf1216-profile-stop reason=' + reason : 'rf1216-profile')
    : (reason ? 'rf1216-stop reason=' + reason : 'rf1216-entry');
  const fields = [label, ...names.map((name, i) => name + '=' + spans[i]), 'total=' + total];
  // This is a breakdown of firstBoot, never an additional span in the total.
  if (firstByte !== null) {
    if (!/^[1-9]\d{0,4}$/.test(firstByte) || Number(firstByte) > spans[0]) return null;
    fields.push('firstTtfb=' + firstByte, 'firstAfterByte=' + (spans[0] - Number(firstByte)));
  }
  return fields.join(' ');
}
