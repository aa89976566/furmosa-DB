import type { reconcileHq } from './hq.ts'

// Isolated read/preview contract. The grant and tenant must be resolved by a
// trusted server; a URL, referral code or client-supplied role is not a grant.
// No production route, database client or payout operation is defined here.
export type StaffPreviewGrant = {
  tenant: string
  subject: string
  scope: string
  expiresAt: number
}
export type StaffEstimateHistory = {
  tenant: string
  hqOrder: string
  asOf: number
  sourceUpdatedAt: number
  rule: string
  amount: number
}
type Report = ReturnType<typeof reconcileHq>
export type StaffPreviewSnapshot = {
  tenant: string
  report: Report
  history: readonly StaffEstimateHistory[]
}
const money = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
const time = (x: unknown): x is number => money(x) && Number.isFinite(new Date(x).getTime())
const key = (x: unknown): x is string => typeof x === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(x)
const code = (x: unknown): x is string => typeof x === 'string' && /^[A-Z_]{1,80}$/.test(x)
const taipei = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const escape = (x: string | number) => String(x).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const invalid = () => { throw new Error('INVALID_STAFF_SNAPSHOT') }
const excluded = new Set(['ORGANIC', 'SELF', 'EXCLUDED', 'EXPIRED', 'INELIGIBLE', 'LOW_MARGIN', 'REFUNDED'])

type StaffRow = {
  id: string
  state: 'hold' | 'ok' | 'skip'
  reasons: string[]
  amount: number
  lines: { id: string; reason: string; amount: number }[]
  history: { asOf: number; sourceUpdatedAt: number; amount: number }[]
}

function project(snapshot: StaffPreviewSnapshot, tenant: string, now: number) {
  const { report, history } = snapshot
  const { preview } = report
  if (snapshot.tenant !== tenant || report.version !== 'partners-hq-preview-1' ||
      preview.version !== 'partners-replay-1' || !time(preview.asOf) || preview.asOf > now ||
      !money(preview.totalTwd)) return invalid()
  const rows = new Map<string, StaffRow>()
  for (const blocked of report.blocked) {
    if (!key(blocked.hqOrder) || rows.has(blocked.hqOrder) || !blocked.reasons.length ||
        !blocked.reasons.every(code)) return invalid()
    rows.set(blocked.hqOrder, { id: blocked.hqOrder, state: 'hold',
      reasons: [...new Set(blocked.reasons)].sort(), amount: 0, lines: [], history: [] })
  }
  for (const order of preview.orders) {
    if (!key(order.hqOrder) || rows.has(order.hqOrder) || !code(order.reason) ||
        !money(order.totalTwd)) return invalid()
    const lines: StaffRow['lines'] = []
    const versions: StaffRow['history'] = []
    let reasons = [order.reason]
    let state: StaffRow['state'] = excluded.has(order.reason) ? 'skip' : 'hold'
    if (order.reason === 'TRIAL') {
      const trial = order.detail?.trial
      if (!trial || trial.blocked || !time(order.sourceUpdatedAt) ||
          order.sourceUpdatedAt > preview.asOf || !trial.rows.length ||
          trial.totalTwd !== order.totalTwd || order.attribution !== 'MATCH' || !order.partner) return invalid()
      const seen = new Set<string>()
      for (const line of trial.rows) {
        if (!key(line.id) || seen.has(line.id) || !code(line.reason) || !money(line.twd) ||
            (line.reason !== 'TRIAL' && line.twd !== 0)) return invalid()
        seen.add(line.id)
        lines.push({ id: line.id, reason: line.reason, amount: line.twd })
      }
      if (lines.reduce((sum, line) => sum + line.amount, 0) !== order.totalTwd) return invalid()
      const issues = lines.filter(l => l.reason !== 'TRIAL' && !excluded.has(l.reason))
      // Preserve approved per-line arithmetic. An order with any unresolved
      // line remains in the staff queue even if other lines have an estimate.
      state = issues.length ? 'hold' : lines.some(l => l.reason === 'TRIAL') ? 'ok' : 'skip'
      reasons = [...new Set(lines.map(l => l.reason))].sort()
      const retained = history.filter(h => h.hqOrder === order.hqOrder && h.rule === trial.version)
        .sort((a,b) => a.asOf - b.asOf)
      for (let i = 0; i < retained.length; i++) {
        const h = retained[i]
        if (i && (h.asOf === retained[i - 1].asOf ||
            h.sourceUpdatedAt < retained[i - 1].sourceUpdatedAt)) return invalid()
        versions.push({ asOf: h.asOf, sourceUpdatedAt: h.sourceUpdatedAt, amount: h.amount })
      }
      const latest = retained.at(-1)
      if (latest && (latest.asOf !== preview.asOf || latest.amount !== order.totalTwd ||
          latest.sourceUpdatedAt !== order.sourceUpdatedAt)) return invalid()
    } else if (order.totalTwd !== 0) return invalid()
    rows.set(order.hqOrder, { id: order.hqOrder, state, reasons, amount: order.totalTwd, lines, history: versions })
  }
  // The trusted read must not return foreign tenant or future records.
  for (const h of history) {
    if (h.tenant !== tenant || !rows.has(h.hqOrder) || !key(h.rule) ||
        !time(h.asOf) || h.asOf > preview.asOf || !time(h.sourceUpdatedAt) ||
        h.sourceUpdatedAt > h.asOf || !money(h.amount)) return invalid()
  }
  const total = [...rows.values()].reduce((sum,r) => sum + r.amount,0)
  if (!money(total) || total !== preview.totalTwd) return invalid()
  return { asOf: preview.asOf, rows: [...rows.values()].sort((a,b) => a.id.localeCompare(b.id)) }
}

const reasonText: Record<string,string> = {
  MISSING_HISTORY: '缺少通路點擊紀錄', INVALID_SHARE_LINK: '連結驗簽失敗',
  UNVERIFIED_BUYER: '買家證據不符', CHECKOUT_EVENT_CONFLICT: '同來源事件內容衝突',
  ORGANIC: '自然單', TRIAL: '試算', HOLD_DATA: '商品成本或退款資料待補',
  HOLD_REFUND: '退款明細待查', HOLD_RECEIPT: '實際交付待查', WAIT: '等待交付滿 14 天',
  REFUNDED: '商品款已全退', HOLD_REFUND_BASIS: '退款前後商品金額或品項不符',
  HOLD_PAYMENT: '原付款或退款證據待補', HOLD_HQ_STATUS: '訂單狀態待查核',
  LOW_MARGIN: '毛利不足', INELIGIBLE: '非適用商品', SELF: '自購', EXCLUDED: '排除訂單',
  EXPIRED: '超過推薦期間',
}

const actions: Record<string,string> = {
  MISSING_HISTORY: '核對 Shopify 與 LINE 通路的完整點擊紀錄。',
  INVALID_SHARE_LINK: '核對伺服器的簽章驗證結果。',
  UNVERIFIED_BUYER: '核對點擊與結帳的買家證據。',
  CHECKOUT_EVENT_CONFLICT: '比對來源、店別、事件 ID 與內容；衝突訂單暫緩。',
  HOLD_DATA: '補齊適用商品的成本、費用及退款證據。',
  HOLD_REFUND: '核對退款 ID、各品項分攤與原實收。',
  HOLD_RECEIPT: '核對最後一件商品的客戶實際簽收。',
  WAIT: '在實際交付滿 14 天後再試算。',
}

// Only show changes with a known prior close. The first observed balance
// is not income. Missing months do not establish an opening balance.
function changes(row: StaffRow) {
  if (row.state === 'hold' || row.history.length < 2) return ''
  const close = new Map<number, number>()
  for (const h of row.history) {
    const [year, month] = taipei.format(h.asOf).slice(0, 7).split('-').map(Number)
    close.set(year * 12 + month - 1, h.amount)
  }
  let html = ''
  for (const [id, balance] of close) {
    const previous = close.get(id - 1)
    if (previous === undefined) continue
    const month = Math.floor(id / 12) + '-' + String(id % 12 + 1).padStart(2, '0')
    const delta = balance - previous
    html += '<li>' + month + ' · NT$' + previous + ' → NT$' + balance +
      '（差額 ' + (delta >= 0 ? '+' : '') + delta + '）</li>'
  }
  return html ? '<h3>跨月試算變動（台北）</h3><ul>' + html + '</ul>' : ''
}

function card(row: StaffRow) {
  const label = { hold: '待查核', ok: '已試算', skip: '略過' }[row.state]
  const explanation = row.reasons.map(r => reasonText[r] ?? '請核對來源證據').join('、')
  const amount = row.amount ? '　NT$' + row.amount : ''
  const next = [...new Set(row.reasons.map(r => actions[r]).filter(Boolean))]
  const lineList = row.lines.map(l => '<li>' + escape(l.id) + ' · ' +
    escape(l.reason) + ' · NT$' + l.amount + '</li>').join('')
  const versionList = row.history.map((h,i) => {
    const delta = i ? h.amount - row.history[i - 1].amount : null
    return '<li>' + taipei.format(h.asOf) + ' · NT$' + h.amount +
      (delta === null ? '' : '（差額 ' + (delta >= 0 ? '+' : '') + delta + '）') +
      ' · 來源 ' + taipei.format(h.sourceUpdatedAt) + '</li>'
  }).join('')
  return '<details data-state="' + row.state + '" data-reason="' + escape(row.reasons.join(' ')) +
    '"' + (row.amount ? ' data-twd="' + row.amount + '"' : '') + '><summary>測試單 ' +
    escape(row.id) + '<em>' + label + '</em><b>' + escape(explanation + amount) +
    '</b></summary><aside>' + (row.state === 'hold'
      ? '此筆需查核。已知商品的試算僅供核對，不能視為可發款。<br>' +
        escape(next.length ? next.join(' ') : '核對來源及原因碼。') + '<br>' : '') +
    '<code>' + escape(row.reasons.join(' · ')) + '</code>' +
    (lineList ? '<h3>商品試算</h3><ul>' + lineList + '</ul>' : '') +
    (versionList ? '<h3>保留試算歷史（台北）</h3><ul>' + versionList + '</ul>' : '') +
    changes(row) + '</aside></details>'
}

const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
}
type StaffDiagnostic = 'STAFF_EVIDENCE_INCONSISTENT' | 'STAFF_READ_UNAVAILABLE'

// Trusted, local verifier signal only. Never infer it from raw database
// messages, SQLSTATE guesses, exception names or request-supplied strings.
export class StaffEvidenceInconsistent extends Error {
  constructor() { super('STAFF_EVIDENCE_INCONSISTENT') }
}
const reply = (status: number, body: string, diagnostic?: StaffDiagnostic) =>
  new Response(diagnostic ? body + '（' + diagnostic + '）' : body, {
    status,
    headers: diagnostic ? { ...headers, 'X-Partners-Preview-Diagnostic': diagnostic } : headers,
  })
const allowed = (grant: StaffPreviewGrant | null, tenant: string, at: number) =>
  !!grant && grant.scope === 'partners:staff-preview' && key(grant.subject) &&
  key(tenant) && grant.tenant === tenant && time(at) && time(grant.expiresAt) && grant.expiresAt > at

// The template is the repository's existing synthetic reconciliation page,
// never caller-provided HTML. Only the date, two summaries and article are replaced.
export async function readStaffPreview(
  grant: StaffPreviewGrant | null, tenant: string, now: number | (() => number),
  load: (tenant: string) => Promise<StaffPreviewSnapshot>, template: string,
) {
  // A number is the existing fixed synthetic clock for direct fixture reads.
  // HTTP uses a callback to recheck authorization after asynchronous I/O.
  const clock = typeof now === 'function' ? now : () => now
  const started = clock()
  const denied = () => reply(403, '沒有隔離對帳讀取權限')
  if (!allowed(grant, tenant, started)) return denied()
  let snapshot: StaffPreviewSnapshot
  try { snapshot = await load(tenant) } catch (error) {
    const finished = clock()
    if (finished < started || !allowed(grant, tenant, finished)) return denied()
    return error instanceof StaffEvidenceInconsistent
      ? reply(503, '測試對帳證據不一致，已暫緩顯示', 'STAFF_EVIDENCE_INCONSISTENT')
      : reply(503, '測試資料暫時無法讀取', 'STAFF_READ_UNAVAILABLE')
  }
  const finished = clock()
  if (finished < started || !allowed(grant, tenant, finished)) return denied()
  try {
    const view = project(snapshot, tenant, finished)
    const cutoff = /<p id="cutoff">[^<]*<\/p>/g
    const article = /<article aria-label="測試訂單">[^]*?<\/article>/g
    const total = /<strong id="total">[^<]*<\/strong>/g
    const heldTotal = /<strong id="held-total">[^<]*<\/strong>/g
    if ([cutoff, article, total, heldTotal].some(part => [...template.matchAll(part)].length !== 1)) return invalid()
    const sum = (state: StaffRow['state']) => view.rows.reduce((n, row) => n + (row.state === state ? row.amount : 0), 0)
    const html = template.replace(cutoff, () => '<p id="cutoff">' + taipei.format(view.asOf) + ' · 台北時間</p>')
      .replace(total, () => '<strong id="total">NT$' + sum('ok') + '</strong>')
      .replace(heldTotal, () => '<strong id="held-total">NT$' + sum('hold') + '</strong>')
      .replace(article, () => '<article aria-label="測試訂單">' +
        view.rows.map(card).join('\n') + '</article>')
    return reply(200, html)
  } catch { return reply(409, '測試對帳資料不一致，已暫緩顯示', 'STAFF_EVIDENCE_INCONSISTENT') }
}
