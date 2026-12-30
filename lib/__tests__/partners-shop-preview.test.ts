import { previewSettlement, type VerifiedEstimate } from '../partners/settlement-preview.ts'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readStaffPreview, StaffEvidenceInconsistent, type StaffPreviewSnapshot } from '../partners/staff-reconciliation.ts'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { rehearseCheckout, type PreviewCheckout } from '../partners/shop-preview.ts'
import { catalog, member } from './share-fixture.ts'
import { cutoff, day, lateRefund, sample, t } from './hq-fixture.ts'

const target = catalog.records.find(record => record.kind === 'product')!
const directory = { tenant: target.tenant, catalog }
const signer = createPreviewSigner(randomBytes(32))
const at = t - 7 * day
const grant = { tenant: target.tenant, subject: member, scope: 'partners:share-own', expiresAt: at }
const url = signer.issue(directory, target, grant, at - 1, at + day)!

function delivery(id: string, order = sample()): PreviewCheckout {
  const { clicks: _clicks, ...evidence } = order.evidence
  return {
    eventId: id,
    input: { order: order.order, evidence },
    touch: { id: `touch-${order.order.id}`, at, buyer: evidence.buyer!, target, url },
  }
}
const rehearse = (events: PreviewCheckout[], when = cutoff) =>
  rehearseCheckout(directory, signer.verify, events, when)

test('a verified product share survives repeated checkout and refund deliveries without double counting', () => {
  const checkout = delivery('checkout-event')
  const refund = delivery('refund-event', lateRefund())
  const line = structuredClone(checkout)
  line.input.evidence.source = 'line'

  assert.equal(rehearse([line, checkout, checkout], cutoff - 1).preview.totalTwd, 0)
  const initial = rehearse([line, checkout, checkout])
  assert.deepEqual(initial.blocked, [])
  assert.equal(initial.preview.orders.length, 1)
  assert.equal(initial.preview.orders[0].partner, member)
  assert.equal(initial.preview.totalTwd, 28)

  const updated = rehearse([refund, line, checkout, refund], cutoff + day)
  assert.equal(updated.preview.orders.length, 1)
  assert.equal(updated.preview.totalTwd, 26)
  assert.equal(rehearse([checkout, refund, line], cutoff + day).preview.totalTwd, 26)
})

test('missing signatures or buyer mismatch hold the order even if checkout was redelivered', () => {
  const unsigned = delivery('unsigned')
  unsigned.touch!.url = url.split('&sig=')[0]
  const mismatch = delivery('wrong-buyer')
  mismatch.touch!.buyer = 'another-test-buyer'
  for (const events of [[unsigned, mismatch, unsigned], [mismatch, unsigned]]) {
    const r = rehearse(events)
    assert.deepEqual(r.blocked,
      [{ hqOrder: 'A', reasons: ['INVALID_SHARE_LINK', 'UNVERIFIED_BUYER'] }])
    assert.equal(r.preview.totalTwd, 0)
  }
  assert.deepEqual(rehearse([mismatch, mismatch]).blocked,
    [{ hqOrder: 'A', reasons: ['UNVERIFIED_BUYER'] }])
})

test('event conflicts hold both affected orders while an unrelated checkout still reconciles', () => {
  const first = delivery('reused-id')
  const second = delivery('reused-id', sample('B'))
  const independent = delivery('independent-id', sample('C'))
  independent.input.order.externalOrderId = 'external-3'
  const missing = delivery('', sample('D'))
  for (const events of [[first, second, independent, missing], [missing, independent, second, first]]) {
    const r = rehearse(events)
    assert.deepEqual(r.blocked, [
      { hqOrder: 'A', reasons: ['CHECKOUT_EVENT_CONFLICT'] },
      { hqOrder: 'B', reasons: ['CHECKOUT_EVENT_CONFLICT'] },
      { hqOrder: 'D', reasons: ['MISSING_EVENT_ID'] },
    ])
    assert.equal(r.preview.orders.length, 1)
    assert.equal(r.preview.totalTwd, 28)
  }
})

test('missing history on one channel holds a signed order, explicit empty history does not', () => {
  const web = delivery('shared')
  const chat = structuredClone(web)
  chat.input.evidence.source = 'line'
  chat.touch = null
  assert.equal(rehearse([web, chat]).preview.orders[0].reason, 'MISSING_HISTORY')
  assert.equal(rehearse([chat]).preview.orders[0].reason, 'MISSING_HISTORY')
  chat.historyComplete = true
  assert.equal(rehearse([chat]).preview.orders[0].reason, 'ORGANIC')
  assert.equal(rehearse([web, chat]).preview.totalTwd, 28)
  const other = delivery('shared', sample('B'))
  other.input.order.externalOrderId = 'distinct'
  other.input.evidence.source = 'line'
  assert.equal(rehearse([web, other]).preview.totalTwd, 56)
})

test('staff review counts unique orders, separates missing evidence and shows only current money', async () => {
  function row(id: string) {
    const x = delivery(id, sample(id))
    x.input.order.externalOrderId = 'synthetic-' + id
    return x
  }
  const a = row('A'), b = row('B'), unsigned = row('C'), mismatch = row('C')
  b.eventId = a.eventId
  unsigned.touch!.url = url.split('&sig=')[0]
  mismatch.eventId = 'mismatch'
  mismatch.touch!.buyer = 'other'
  const missing = row('D'), chat = row('D'), organic = row('E')
  chat.input.evidence.source = 'line'
  chat.touch = organic.touch = null
  organic.historyComplete = true
  const first = row('F'), late = row('F')
  late.eventId = 'late'
  late.input.order.paymentStatus = 'partial'
  late.input.evidence.basket = lateRefund().evidence.basket
  late.input.evidence.sourceUpdatedAt = cutoff + day
  const batch = [a,b,unsigned,mismatch,missing,chat,organic,first,late,late]
  const report = rehearse(batch, cutoff + day)
  assert.deepEqual(report, rehearse([...batch].reverse(), cutoff + day))
  assert.equal(rehearse([first]).preview.totalTwd, 28)
  assert.equal(report.preview.totalTwd, 26)
  const expected = new Map([
    ...report.blocked.map(r => [r.hqOrder, [r.reasons.join(' '), 'hold', null]] as const),
    ...report.preview.orders.map(r => [r.hqOrder, [r.reason,
      r.reason === 'TRIAL' ? 'ok' : r.reason === 'ORGANIC' ? 'skip' : 'hold',
      r.totalTwd ? String(r.totalTwd) : null]] as const),
  ])
  const html = readFileSync('docs/partners/FURMOSA-Reconciliation.html','utf8')
  assert.doesNotMatch(html, /buyer-private|DEMO26|sig=|https?:|<form|fetch\(/)
  const grant = { tenant: directory.tenant, subject: 'staff-demo', scope: 'partners:staff-preview', expiresAt: cutoff + day + 1 }
  const history = [rehearse([first]),report].map(r => {
    const order = r.preview.orders.find(o=>o.hqOrder === 'F')!
    return { tenant: directory.tenant, hqOrder: 'F', asOf:r.preview.asOf,
      sourceUpdatedAt: order.sourceUpdatedAt!,rule:order.detail!.trial!.version,amount:order.totalTwd }
  })
  const response = await readStaffPreview(grant,directory.tenant,cutoff + day,
    async tenant => ({tenant,report,history}),html)
  assert.equal(response.status,200)
  const dynamic = await response.text()
  assert.equal(dynamic,html)
  if (process.env.PARTNERS_BROWSER_ACCEPTANCE === '1') {
    const { startSyntheticStaffPreview } = await import('../partners/staff-preview-http.ts')
    const { checkReconciliationBrowser } = await import('./partners-browser-check.ts')
    const server = await startSyntheticStaffPreview({ tenant: directory.tenant,
      now: () => cutoff + day, grants: [grant], template: html,
      load: async tenant => ({tenant,report,history}),
    })
    try {
      await checkReconciliationBrowser(server.url,server.credentials[0],{hold:4,ok:1,skip:1},'six-row')
    } finally { await server.close() }
  }

  const staticDocument = new (createRequire(import.meta.url)('jsdom').JSDOM)(html)
  try {
    const staticCards: NodeListOf<HTMLElement> = staticDocument.window.document.querySelectorAll('details')
    assert.equal(staticCards.length,6)
    for (const card of staticCards) {
      const rowId = card.querySelector('summary')!.textContent!.split(' ')[1][0]
      assert.deepEqual([card.dataset.reason,card.dataset.state,card.getAttribute('data-twd')],expected.get(rowId))
    }
  } finally { staticDocument.window.close() }
  assert.doesNotMatch(dynamic, /buyer-private|DEMO26|sig=|member-0|https?:|<form|fetch\(/)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(dynamic, { runScripts: 'outside-only' })
  try {
    const doc: Document = dom.window.document
    dom.window.eval(doc.querySelector('script')!.textContent!)
    const cards = Array.from(doc.querySelectorAll('details'))
    assert.equal(cards.length, 6)
    for (const card of cards) {
      const id = card.querySelector('summary')!.textContent!.split(' ')[1][0]
      assert.deepEqual([card.dataset.reason, card.dataset.state, card.getAttribute('data-twd')], expected.get(id))
      expected.delete(id)
    }
    assert.equal(expected.size, 0)
    assert.equal(doc.querySelector('#stats')!.textContent, '待查核 4 筆　已試算 1 筆　略過 1 筆')
    for (const [filter,count] of [['hold',4],['skip',1],['ok',1],['all',6]] as const) {
      doc.querySelector<HTMLButtonElement>('[data-filter="' + filter + '"]')!.click()
      assert.equal(cards.filter(c => !c.hidden).length, count)
      assert.equal(doc.querySelector('#total')!.textContent, 'NT$26')
      assert.equal(doc.querySelector('#held-total')!.textContent, 'NT$0')
      assert.equal(doc.querySelector('#count')!.textContent, '顯示 ' + count + ' / 6 筆')
    }
    cards[0].querySelector('summary')!.click()
    assert.equal(cards[0].open, true)
  } finally { dom.window.close() }
})

test('staff read boundary denies before loading and renders partial estimates without hiding unresolved lines', async () => {
  const grant = { tenant: directory.tenant, subject: 'staff-demo', scope: 'partners:staff-preview', expiresAt: cutoff + 1 }
  const first = delivery('partial')
  first.input.evidence.basket.lines = first.input.evidence.basket.lines.map((l,i) =>
    i ? { ...l, cost: null } : l)
  const report = rehearse([first])
  assert.equal(report.preview.orders[0].reason, 'TRIAL')
  assert.equal(report.preview.totalTwd, 14)
  const snapshot: StaffPreviewSnapshot = { tenant: directory.tenant, report, history: [] }
  const template = readFileSync('docs/partners/FURMOSA-Reconciliation.html','utf8')
  let reads = 0
  const load = async (tenant: string) => {
    reads++
    assert.equal(tenant,directory.tenant)
    return structuredClone(snapshot)
  }
  for (const access of [null, { ...grant, scope: 'partners:read-own' },
    { ...grant, scope: 'review' }, { ...grant, tenant: 'another-test-tenant' },
    { ...grant, expiresAt: cutoff }, { ...grant, subject: '' }]) {
    const blocked = await readStaffPreview(access,directory.tenant,cutoff,load,template)
    assert.equal(blocked.status,403)
    assert.doesNotMatch(await blocked.text(), /測試單|NT\$14/)
  }
  assert.equal(reads,0)
  const response = await readStaffPreview(grant,directory.tenant,cutoff,load,template)
  assert.equal(response.status,200)
  assert.equal(response.headers.get('cache-control'),'no-store')
  assert.equal(reads,1)
  const html = await response.text()
  assert.doesNotMatch(html, /buyer-private|DEMO26|sig=|member-0|https?:|<form|fetch\(/)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(html, { runScripts: 'outside-only' })
  try {
    const doc: Document = dom.window.document
    dom.window.eval(doc.querySelector('script')!.textContent!)
    const card = doc.querySelector('details')!
    assert.equal(doc.querySelectorAll('details').length,1)
    assert.equal(card.dataset.state,'hold')
    assert.equal(card.dataset.reason,'HOLD_DATA TRIAL')
    assert.equal(card.dataset.twd,'14')
    assert.equal(doc.querySelector('#total')!.textContent,'NT$0')
    assert.equal(doc.querySelector('#held-total')!.textContent,'NT$14')
    assert.match(card.textContent!,/HOLD_DATA/)
    assert.equal(doc.querySelector('#stats')!.textContent,'待查核 1 筆　已試算 0 筆　略過 0 筆')
    doc.querySelector<HTMLButtonElement>('[data-filter=ok]')!.click()
    assert.equal(card.hidden,true)
    doc.querySelector<HTMLButtonElement>('[data-filter=hold]')!.click()
    assert.equal(card.hidden,false)
    card.querySelector('summary')!.click()
    assert.equal(card.open,true)
  } finally { dom.window.close() }
  const wrongTenant = { ...snapshot, tenant: 'other' }
  const wrongTotal = structuredClone(snapshot)
  wrongTotal.report.preview.totalTwd++
  const duplicate = structuredClone(snapshot)
  duplicate.report.preview.orders.push(duplicate.report.preview.orders[0])
  const unsafe = structuredClone(snapshot)
  unsafe.report.preview.orders[0].hqOrder = '<img src=x onerror=alert(1)>'
  const wrongHistory = { ...snapshot, history: [{
    tenant: 'other', hqOrder: 'A', asOf: cutoff, sourceUpdatedAt: cutoff,
    rule: report.preview.orders[0].detail!.trial!.version, amount: 14,
  }] }
  for (const bad of [wrongTenant, wrongTotal, duplicate, unsafe, wrongHistory]) {
    const refused = await readStaffPreview(grant,directory.tenant,cutoff,async () => bad,template)
    assert.equal(refused.status,409)
    assert.equal(refused.headers.get('x-partners-preview-diagnostic'),'STAFF_EVIDENCE_INCONSISTENT')
    assert.doesNotMatch(await refused.text(), /測試單|NT\$14|<img/)
  }
  const unavailable = await readStaffPreview(grant,directory.tenant,cutoff,async () => {
    throw new Error('test-private-reader-error')
  },template)
  assert.equal(unavailable.status,503)
  assert.equal(unavailable.headers.get('x-partners-preview-diagnostic'),'STAFF_READ_UNAVAILABLE')
  assert.doesNotMatch(await unavailable.text(), /test-private-reader-error/)
})

test('HQ diagnostic is allowlisted, not inferred from error strings, and expiry or clock rollback hides it', async () => {
  const grant={tenant:directory.tenant,subject:'staff-demo',scope:'partners:staff-preview',expiresAt:cutoff+1}
  const template=readFileSync('docs/partners/FURMOSA-Reconciliation.html','utf8')
  const snapshot:StaffPreviewSnapshot={tenant:directory.tenant,report:rehearse([delivery('verified')]),history:[]}
  const typed=new StaffEvidenceInconsistent()
  const spoofed=Object.assign(new Error('STAFF_EVIDENCE_INCONSISTENT private-message'),{
    code:'STAFF_EVIDENCE_INCONSISTENT',detail:'private-order'
  })
  for(const [error,diagnostic] of [[typed,'STAFF_EVIDENCE_INCONSISTENT'],[spoofed,'STAFF_READ_UNAVAILABLE']] as const) {
    const response=await readStaffPreview(grant,directory.tenant,()=>cutoff,async()=>{throw error},template)
    assert.equal(response.status,503)
    assert.equal(response.headers.get('x-partners-preview-diagnostic'),diagnostic)
    const body=await response.text()
    assert.ok(body.includes(diagnostic))
    assert.doesNotMatch(body,/private-message|private-order|NT\$|data-twd=|<details/)
  }
  for(const changed of [grant.expiresAt,cutoff-1]) {
    for(const outcome of ['verified','integrity','read'] as const) {
      let now=cutoff
      const response=await readStaffPreview(grant,directory.tenant,()=>now,async()=>{
        now=changed
        if(outcome==='integrity')throw typed
        if(outcome==='read')throw spoofed
        return snapshot
      },template)
      assert.equal(response.status,403)
      assert.equal(response.headers.get('x-partners-preview-diagnostic'),null)
      assert.doesNotMatch(await response.text(),/STAFF_|NT\$|<details/)
    }
  }
})

// Use the same isolated browser job as the checkout and HQ rehearsals.
if (process.env.PARTNERS_BROWSER_ACCEPTANCE === '1') {
  test('private draft snapshot shows Taipei time and read-only details on desktop and mobile', async () => {
    const { chromium } = await import('playwright-core')
    const html = readFileSync('docs/partners/FURMOSA-Staff-Review.html', 'utf8')
    const browser = await chromium.launch({ headless: true })
    try {
      for (const width of [1440, 390, 320]) {
        const page = await browser.newPage({
          viewport: { width, height: 900 }, timezoneId: 'Europe/Lisbon', offline: true,
          isMobile: width < 540, hasTouch: width < 540, serviceWorkers: 'block',
        })
        await page.setContent(html)
        const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        assert.ok(await fits())
        const bowl = page.locator('#submissions button').filter({ hasText: '慢食碗' })
        const timestamp = /台北查核時間 2026\/12\/15 10:00:00/
        assert.match(await bowl.innerText(), timestamp)
        await bowl.click()
        assert.ok(await fits())
        assert.match(await page.locator('#review-note').innerText(), timestamp)
        assert.equal(await page.locator('#detail button, #detail a, #detail form').count(), 1)
        await page.locator('#back').click()
        assert.ok(await bowl.evaluate(el => el === document.activeElement))
        await page.close()
      }
    } finally { await browser.close() }
  })
}

test('staff monthly summary keeps qualified and held known estimates separate', async () => {
  const partial = delivery('partial')
  partial.input.evidence.basket.lines = partial.input.evidence.basket.lines.map((l,i) =>
    i ? { ...l, cost: null } : l)
  const first = delivery('qualified', sample('F'))
  first.input.order.externalOrderId = 'distinct-qualified-order'
  const late = structuredClone(first)
  late.eventId = 'qualified-refund'
  late.input.order.paymentStatus = 'partial'
  late.input.evidence.basket = lateRefund().evidence.basket
  late.input.evidence.sourceUpdatedAt = cutoff + day
  const now = cutoff + day
  const grant = { tenant: directory.tenant, subject: 'staff-demo', scope: 'partners:staff-preview', expiresAt: now + 1 }
  const template = readFileSync('docs/partners/FURMOSA-Reconciliation.html','utf8')
  const report = rehearse([partial,first,late],now)
  assert.equal(report.preview.totalTwd,40)
  const history = [rehearse([first]),report].map(r => {
    const order = r.preview.orders.find(o=>o.hqOrder === 'F')!
    return { tenant: directory.tenant, hqOrder: 'F', asOf:r.preview.asOf,
      sourceUpdatedAt: order.sourceUpdatedAt!,rule:order.detail!.trial!.version,amount:order.totalTwd }
  })
  const load = async (tenant: string) => ({tenant,report,history})
  // The actual server HTML must be correct even before JavaScript executes.
  const response = await readStaffPreview(grant,directory.tenant,now,load,template)
  assert.equal(response.status,200)
  const html = await response.text()
  assert.match(html, /已試算合計（非發款）<strong id="total">NT\$26<\/strong>/)
  assert.match(html, /待查核已知試算（不可發款）<strong id="held-total">NT\$14<\/strong><small>缺證金額未計入。/)
  const onlyHeld = await readStaffPreview(grant,directory.tenant,now,
    async tenant => ({tenant,report:rehearse([partial],now),history:[]}),template)
  assert.equal(onlyHeld.status,200)
  const heldHtml = await onlyHeld.text()
  assert.match(heldHtml, /id="total">NT\$0<\/strong>/)
  assert.match(heldHtml, /id="held-total">NT\$14<\/strong>/)
  const malformed = await readStaffPreview(grant,directory.tenant,now,load,
    template.replace('id="held-total"','id="wrong-total"'))
  assert.equal(malformed.status,409)
  if (process.env.PARTNERS_BROWSER_ACCEPTANCE === '1') {
    const { startSyntheticStaffPreview } = await import('../partners/staff-preview-http.ts')
    const { checkReconciliationBrowser } = await import('./partners-browser-check.ts')
    const server = await startSyntheticStaffPreview({ tenant: directory.tenant,
      now: () => now, grants: [grant], template, load })
    try {
      await checkReconciliationBrowser(server.url,server.credentials[0],{hold:1,ok:1,skip:0},'separate summaries',14)
    } finally { await server.close() }
  }
})

test('signed order, two members and HQ agree across a Taipei month boundary and a full refund', async () => {
  const { readMemberEarningsPreview } = await import('../partners/member-earnings-preview.ts')
  const template = readFileSync('docs/partners/FURMOSA-Earnings-ReadOnly.html', 'utf8')
  const staffTemplate = readFileSync('docs/partners/FURMOSA-Reconciliation.html', 'utf8')
  const { tenant } = directory
  const jan = Date.parse('2027-01-01T00:00:00+08:00')
  const end = jan + day
  const staff = { tenant, subject: 'staff-demo', scope: 'partners:staff-preview', expiresAt: end + 1 }
  const checkout = delivery('paid')
  const chat = structuredClone(checkout)
  chat.input.evidence.source = 'line'
  const partial = delivery('partial', lateRefund())
  partial.input.evidence.sourceUpdatedAt = jan
  const full = delivery('full', lateRefund())
  full.input.order.paymentStatus = 'refunded'
  full.input.evidence.sourceUpdatedAt = end
  full.input.evidence.basket.refunds = [...full.input.evidence.basket.refunds!, {
    id: 'balance', cents: 27700,
    parts: [{ lineId: 'a', cents: 12850 }, { lineId: 'b', cents: 14850 }],
  }]
  const journal: VerifiedEstimate[] = []
  const events = [checkout, chat, checkout]
  const history: StaffPreviewSnapshot['history'][number][] = []
  for (const [when, amount] of [[cutoff - 1, 0], [jan - 1, 28], [jan, 26], [end, 0]]) {
    if (when === jan) events.unshift(partial, partial)
    if (when === end) events.unshift(full, full)
    const report = rehearse(events, when)
    journal.push({ tenant, sequence: journal.length + 1, batch: 'batch-' + when,
      shop: checkout.input.order.externalStore!, external: checkout.input.order.externalOrderId!, report })
    assert.deepEqual(report, rehearse([...events].reverse(), when))
    assert.equal(report.preview.orders.length, 1)
    const [order] = report.preview.orders
    assert.equal(order.partner, member)
    assert.equal(order.totalTwd, amount)
    history.push({ tenant, hqOrder: order.hqOrder, asOf: when, sourceUpdatedAt: order.sourceUpdatedAt!,
      rule: order.detail!.trial!.version, amount: order.totalTwd })
    const load = async () => ({ tenant, report, history: [...history].reverse() })
    for (const subject of [member, catalog.invites[1].member]) {
      const own = await readMemberEarningsPreview({ tenant, scope: 'partners:read-own',
        subject, expiresAt: end + 1 }, tenant, () => when, load, template)
      assert.equal(own.status, 200)
      const html = await own.text()
      assert.ok(html.includes('<span id="amount">' + (subject === member ? amount : 0) + '</span>'))
      assert.doesNotMatch(html, /buyer-private|DEMO26|測試單|差額|sig=/)
    }
    const response = await readStaffPreview(staff, tenant, when, load, staffTemplate)
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.ok(text.includes('id="total">NT$' + amount + '</strong>'))
    if (when === jan) assert.match(text, /2027-01 · NT\$28 → NT\$26（差額 -2）/)
    if (when === end) {
      assert.match(text, /商品款已全退/)
      assert.match(text, /2027-01 · NT\$28 → NT\$0（差額 -28）/)
      assert.match(text, /NT\$0（差額 -26）/)
      const backward = history.map((h, i) => i === 1 ? { ...h, sourceUpdatedAt: 0 } : h)
      assert.equal((await readStaffPreview(staff, tenant, when,
        async () => ({ tenant, report, history: backward }), staffTemplate)).status, 409)
    }
  }
  const feb = Date.parse('2027-02-01T00:00:00+08:00')
  const viewer = { ...staff, expiresAt: feb + 1 }
  const read = async (tenant: string, endExclusive: number) => ({
    tenant, endExclusive, through: endExclusive === jan ? 2 : 4,
    entries: journal.filter(e => e.report.preview.asOf < endExclusive).reverse(),
  })
  const dec = await previewSettlement(viewer, tenant, '2026-12', () => feb, read)
  assert.ok(dec?.status === 'DRAFT' && dec.payable === false)
  assert.deepEqual(dec.balances, [{ member, openingTwd: 0, accrualTwd: 28, reversalTwd: 0, closingTwd: 28 }])
  const close = (entries: VerifiedEstimate[]) => previewSettlement(viewer, tenant, '2027-01', () => feb,
    async () => ({ tenant, endExclusive: feb, entries, through: 4 }))
  const statement = await close([...journal].reverse())
  assert.ok(statement?.status === 'DRAFT' && statement.payable === false)
  assert.deepEqual(statement.movements.map(m => m.changeTwd), [-2, -26])
  assert.deepEqual(statement.balances, [{ member, openingTwd: 28, accrualTwd: 0, reversalTwd: 28, closingTwd: 0 }])
  assert.deepEqual(await close([...journal, structuredClone(journal[2])]), statement)
  for (const invalid of [journal.slice(1), [...journal, { ...journal[2], batch: 'conflict' }],
    journal.map((row,i) => i === 3 ? { ...row, tenant: 'elsewhere' } : row),
    journal.map((row,i) => i === 2 ? { ...row, external: 'changed' } : row)]) {
    assert.deepEqual(await close(invalid), { status: 'HOLD', payable: false })
  }
  let reads = 0
  const tracked = (t: string, end: number) => { reads++; return read(t, end) }
  assert.equal(await previewSettlement(viewer, 'elsewhere', '2027-01', () => feb, tracked), null)
  assert.equal((await previewSettlement(viewer, tenant, '2027-01', () => feb - 1, tracked))?.status, 'HOLD')
  assert.equal(reads, 0)
  assert.equal(await previewSettlement(viewer, tenant, '2027-01', () => feb + reads, tracked), null)
  assert.equal(reads, 1)
})
