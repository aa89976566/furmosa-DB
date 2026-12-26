import { memberEarnings } from './earnings.ts'
import { startSyntheticPreviewHttp } from './loopback-preview-http.ts'

type Grant = { tenant: string; subject: string; scope: string; expiresAt: number }
type Snapshot = { tenant: string; report: Parameters<typeof memberEarnings>[1] }
type Options = {
  tenant: string
  now: () => number
  grants: readonly Grant[]
  load: (tenant: string) => Promise<Snapshot>
  // Trusted, dedicated server template; never supplied by a request.
  template: string
}
const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}
const reply = (status: number, body: string) => new Response(body, { status, headers })
const time = (n: number) => Number.isSafeInteger(n) && n >= 0
const present = (s: string) => typeof s === 'string' && s.length > 0 && s.trim() === s
function allowed(grant: Grant | null, tenant: string, now: number): grant is Grant {
  return !!grant && present(tenant) && grant.tenant === tenant && present(grant.subject) &&
    grant.scope === 'partners:read-own' && time(now) && time(grant.expiresAt) && now < grant.expiresAt
}

// Offline HTTP projection only. Never return HQ/order data, unverified zero,
// client-selected subject or a static demo fallback. Recheck expiry after I/O.
export async function readMemberEarningsPreview(grant: Grant | null, tenant: string,
  now: () => number, load: Options['load'], template: string) {
  const started = now()
  if (!allowed(grant, tenant, started)) return reply(403, '沒有隔離收益讀取權限')
  let snapshot: Snapshot
  try { snapshot = await load(tenant) } catch { return reply(503, '測試收益暫時無法讀取') }
  const finished = now()
  if (!allowed(grant, tenant, finished)) return reply(403, '沒有隔離收益讀取權限')
  try {
    if (finished < started || snapshot.tenant !== tenant) throw new Error('INVALID_SNAPSHOT')
    const result = memberEarnings({ scope: 'partners:read-own', subject: grant.subject,
      expiresAt: grant.expiresAt }, snapshot.report, finished)
    if (!result || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(result.asOfTaipei) ||
        !time(result.estimateTwd)) throw new Error('INVALID_PROJECTION')
    // WAIT is a delivery-period state, not a promise of a future reward.
    // Only the authorized subject's already-reconciled orders can influence it.
    // Never use another member's orders, an unassigned hold, or HQ exceptions
    // to label a user's zero. An inconsistent own WAIT must not show money.
    let waiting = false
    for (const order of snapshot.report.preview.orders) {
      if (order.partner !== grant.subject) continue
      // An explicitly attributed order or line-level evidence hold is not a verified
      // zero. Use the same generic refusal as an inconsistent projection; do
      // not expose its reason or whether any unassigned order exists.
      const trial = order.detail?.trial
      if (order.reason.startsWith('HOLD_') || trial?.rows.some(row => row.reason.startsWith('HOLD_')))
        throw new Error('OWN_ORDER_HELD')
      if (order.reason !== 'WAIT' && trial?.blocked !== 'WAIT' && order.detail?.reason !== 'WAIT') continue
      if (order.reason !== 'WAIT' || order.attribution !== 'MATCH' ||
          order.detail?.reason !== 'WAIT' || trial?.blocked !== 'WAIT' ||
          order.totalTwd !== 0 || order.detail.totalTwd !== 0 || trial.totalTwd !== 0 ||
          !trial.rows.length || trial.rows.some(row => row.reason !== 'WAIT' || row.twd !== 0))
        throw new Error('INVALID_WAIT_PROJECTION')
      waiting = true
    }
    const heading = waiting ? '有推薦訂單尚待滿期' :
      result.estimateTwd === 0 ? '目前沒有可計試算' : '目前試算結果'
    const amount = '{{ESTIMATE_TWD}}', date = '{{AS_OF_TAIPEI}}', state = '{{EARNINGS_HEADING}}'
    if (template.split(amount).length !== 2 || template.split(date).length !== 2 || template.split(state).length !== 2 ||
        !template.includes('<span id="amount">' + amount + '</span>') ||
        !template.includes('<time id="day">' + date + '</time>') ||
        !template.includes('<h2 id="heading">' + state + '</h2>') ||
        /<script\b|data-twd=|<nav\b/i.test(template))
      throw new Error('INVALID_TEMPLATE')
    return reply(200, template.replace(amount, String(result.estimateTwd)).replace(date, result.asOfTaipei).replace(state, heading))
  } catch { return reply(409, '收益證據不一致，已暫緩顯示') }
}

export function startSyntheticMemberEarningsPreview(options: Options) {
  const { tenant, now, load, template } = options
  return startSyntheticPreviewHttp({
    path: '/partners/member/earnings', grants: options.grants,
    read: grant => readMemberEarningsPreview(grant, tenant, now, load, template),
  })
}
