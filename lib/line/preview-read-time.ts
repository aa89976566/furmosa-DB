// Preview-only elapsed milliseconds. Never pass a request, a customer, a
// payment, an error or the database connection string to the logger.
type Env = Readonly<Record<string, string | undefined>>;

function poolRegion(env: Env) {
  const url = env.DATABASE_URL?.trim() || env.POSTGRES_PRISMA_URL?.trim() || env.POSTGRES_URL?.trim();
  if (!url) return 'unknown';
  try {
    return new URL(url).hostname.match(/^aws-\d+-((?:ap|us|eu)-(?:northeast|southeast|east|west|central)-\d)\.pooler\.supabase\.com$/)?.[1] ?? 'unknown';
  } catch { return 'unknown'; }
}

export function previewReadTime(route: 'receipt' | 'profile', env: Env = process.env) {
  const enabled = env.VERCEL_ENV === 'preview' && env.APP_ENV === 'preview' &&
    env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216';
  const start = performance.now();
  let previous = start;
  const spans: string[] = [];
  return {
    mark(label: 'member' | 'order' | 'credit') {
      if (!enabled) return;
      const now = performance.now();
      spans.push(label + '=' + Math.round(now - previous));
      previous = now;
    },
    finish() {
      if (!enabled) return;
      const region = env.VERCEL_REGION ?? '';
      console.info(['rf1216-read', route, /^[a-z]{3}\d$/.test(region) ? region : 'unknown',
        poolRegion(env), ...spans, 'total=' + Math.round(performance.now() - start)].join(' '));
    },
  };
}
