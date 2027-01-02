import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { startSyntheticMemberEarningsPreview, readMemberEarningsPreview } from '../partners/member-earnings-preview.ts'
import { reconcileHq } from '../partners/hq.ts'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { rehearseCheckout, type PreviewCheckout } from '../partners/shop-preview.ts'
import { catalog, article, member } from './share-fixture.ts'
import { cutoff, day, invites, lateRefund, sample, t } from './hq-fixture.ts'

const tenant = article.tenant
const dir = { tenant,catalog }
const other = catalog.invites[1].member
const template = readFileSync('docs/partners/FURMOSA-Earnings-ReadOnly.html','utf8')
const grant = { tenant, subject: member, scope: 'partners:read-own', expiresAt: cutoff+2*day }
type Report = ReturnType<typeof rehearseCheckout>

// Same synthetic signed product checkout as the share journey. Sources and
// buyer identity are trusted fixtures; not browser assertions or real orders.
function reports() {
  const signer = createPreviewSigner(randomBytes(32))
  const at = t - 7*day
  const target = catalog.records.find(r=>r.kind==='product')!
  const url = signer.issue(dir,target,{ ...grant,scope:'partners:share-own' },at,at+day)
  assert.ok(url)
  const delivery = (eventId:string,row:ReturnType<typeof sample>):PreviewCheckout => {
    const { clicks:_clicks,...evidence } = row.evidence
    return { eventId,input:{ order:row.order,evidence },
      touch:{id:'touch',buyer:evidence.buyer!,at,target,url} }
  }
  const web=delivery('checkout',sample())
  const chat=structuredClone(web)
  chat.input.evidence.source='line'
  const refund=delivery('refund',lateRefund())
  const run=(events:PreviewCheckout[],when:number)=>rehearseCheckout(dir,signer.verify,events,when)
  const waiting=run([web,chat],cutoff-1)
  const mature=run([web,chat,web],cutoff)
  const updated=run([refund,chat,web,refund],cutoff+day)
  assert.deepEqual(updated,run([web,refund,chat],cutoff+day))
  assert.equal(mature.preview.orders.length,1)
  assert.equal(updated.preview.orders.length,1)
  return [waiting,mature,updated] as const
}

const noEvidence = /buyer-private|external-1|member-0|member-1|DEMO26|PARTNER1|data-twd|切換合成範例|試試不同階段|sig=|\{\{(?:ESTIMATE_TWD|AS_OF_TAIPEI)\}\}/
const waitingHeading='有推薦訂單尚待滿期'
const zeroHeading='目前沒有可計試算'
const readyHeading='目前試算結果'
function expectedHeading(index:number,stage:number) {
  return index!==0?zeroHeading:stage===0?waitingHeading:readyHeading
}
function inspect(html:string,amount:number,date:string,heading:string) {
  assert.doesNotMatch(html,noEvidence)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom=new JSDOM(html)
  try {
    const doc:Document=dom.window.document
    assert.equal(doc.querySelector('#amount')?.textContent,String(amount))
    assert.equal(doc.querySelector('#day')?.textContent,date)
    assert.equal(doc.querySelector('#heading')?.textContent,heading)
    assert.doesNotMatch(html,/\{\{EARNINGS_HEADING\}\}/)
    assert.equal(doc.querySelectorAll('script, nav, [data-twd], button').length,0)
    assert.match(doc.body.textContent!,/不會入帳/)
    assert.match(doc.body.textContent!,/僅顯示本人/)
    assert.doesNotMatch(doc.body.textContent!,/已滿 14 天|退款後/)
  } finally { dom.window.close() }
}

async function browserJourney(url:string, credentials:readonly string[], select:(stage:number)=>void,
  expire:()=>void) {
  const { chromium }=await import('playwright-core')
  const browser=await chromium.launch({headless:true})
  try {
    for (const width of [1280,375,320]) {
      const mobile=width<540
      for (const index of [0,1]) {
        const context=await browser.newContext({viewport:{width,height:900},
          isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'})
        try {
          const unexpected:string[]=[]
          await context.route('**/*',async route=>{
            const request=route.request()
            if(request.url()===url && request.method()==='GET' && request.resourceType()==='document')
              await route.continue({headers:{...request.headers(),authorization:credentials[index]}})
            else { unexpected.push(request.resourceType());await route.abort() }
          })
          const page=await context.newPage()
          page.setDefaultTimeout(5000)
          const errors:string[]=[]
          page.on('pageerror',()=>errors.push('pageerror'))
          page.on('console',m=>{if(m.type()==='error')errors.push('console error')})
          for (const stage of [0,1,2]) {
            select(stage)
            const response=stage===0?await page.goto(url):await page.reload()
            assert.equal(response?.status(),200)
            assert.equal(response?.headers()['cache-control'],'no-store')
            const amount=index===0?[0,28,26][stage]:0
            assert.equal(await page.locator('#amount').innerText(),String(amount))
            assert.equal(await page.locator('#day').innerText(),stage===2?'2026-12-25':'2026-12-24')
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true)
            assert.equal(await page.locator('article').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
            const html=await page.content()
            inspect(html,amount,stage===2?'2026-12-25':'2026-12-24',expectedHeading(index,stage))
            assert.equal(credentials.some(c=>html.includes(c)),false)
            const summary=page.locator('details summary')
            const activate=()=>mobile?summary.tap():summary.click()
            const open=()=>page.locator('details').evaluate(el=>(el as HTMLDetailsElement).open)
            const previous=await open()
            await activate()
            assert.equal(await open(),!previous)
            if(previous) await activate()
            assert.equal(await open(),true)
          }
          assert.deepEqual(unexpected,[])
          assert.deepEqual(errors,[])
          expire()
          assert.equal((await page.reload())?.status(),403)
          assert.equal(await page.locator('#amount').count(),0)
          assert.doesNotMatch(await page.content(),noEvidence)
        } finally { await context.close() }
      }
      console.info('Partners Chromium member earnings '+width+'px (both members, refund, expiry): PASS')
    }
  } finally { await browser.close() }
}

test('loopback earnings UI serves only own fresh signed-checkout totals and rejects unauthorized requests before read',async()=>{
  const snapshots=reports()
  let now=cutoff-1
  let snapshot={tenant,report:snapshots[0]}
  let reads=0
  const select=(stage:number)=>{
    snapshot={tenant,report:snapshots[stage]}
    now=[cutoff-1,cutoff,cutoff+day][stage]
  }
  const server=await startSyntheticMemberEarningsPreview({tenant,now:()=>now,
    grants:[grant,{...grant,subject:other},{...grant,scope:'partners:share-own'},
      {...grant,tenant:'else'},{...grant,expiresAt:cutoff-1},{...grant,subject:' '}],
    load:async requested=>{reads++;assert.equal(requested,tenant);return structuredClone(snapshot)},template})
  try {
    const [own,second,wrongScope,wrongTenant,expired,badSubject]=server.credentials
    const request=(credential?:string,suffix='',options:RequestInit={})=>fetch(server.url+suffix,
      {...options,headers:{...(credential?{Authorization:credential}:{}),...options.headers}})
    for(const credential of [undefined,wrongScope,wrongTenant,expired,badSubject,'Bearer counterfeit']) {
      const response=await request(credential)
      assert.equal(response.status,403)
      assert.doesNotMatch(await response.text(),/id="amount"|NT\$/)
    }
    assert.equal((await request(undefined,'',{headers:{'X-Subject':member,'X-Role':'partners:read-own'}})).status,403)
    assert.equal((await request(own,'?member='+other)).status,404)
    assert.equal((await request(own,'',{method:'POST',body:'{}'})).status,405)
    assert.equal((await request(own,'',{headers:{Origin:'https://other.invalid'}})).status,403)
    assert.equal(reads,0)
    for (const stage of [0,1,2]) {
      select(stage)
      for (const [index,credential] of [own,second].entries()) {
        const response=await request(credential)
        assert.equal(response.status,200)
        assert.equal(response.headers.get('cache-control'),'no-store')
        assert.equal(response.headers.get('referrer-policy'),'no-referrer')
        assert.match(response.headers.get('content-security-policy')!,/script-src 'none'/)
        const html=await response.text()
        inspect(html,index===0?[0,28,26][stage]:0,stage===2?'2026-12-25':'2026-12-24',expectedHeading(index,stage))
        assert.equal(server.credentials.some(c=>html.includes(c)),false)
      }
    }
    assert.equal(reads,6)
    if(process.env.PARTNERS_BROWSER_ACCEPTANCE==='1') {
      await browserJourney(server.url,[own,second],select,()=>{now=grant.expiresAt})
      assert.equal(reads,24)
    }
    now=grant.expiresAt
    const before=reads
    assert.equal((await request(own)).status,403)
    assert.equal(reads,before)
  } finally { await server.close() }
  await assert.rejects(fetch(server.url))
})

test('inconsistent or unavailable snapshots never masquerade as zero or leak private evidence',async()=>{
  const [,mature]=reports()
  const cases: ((report:Report)=>void)[]=[
    r=>{r.preview.partners.push(r.preview.partners[0])},
    r=>{r.preview.partners[0].totalTwd++},
    r=>{r.preview.asOf=cutoff+day},
    r=>{const row=r.preview.orders[0];assert.ok(row.detail);r.preview.orders.push({...row,partner:other})},
  ]
  const valid=async():Promise<{tenant:string;report:Report}>=>({tenant,report:structuredClone(mature)})
  const unavailable=async()=>{throw new Error('buyer-private')}
  const check=async(load:typeof valid,html:string,status:number,clock=()=>cutoff)=>{
    const response=await readMemberEarningsPreview(grant,tenant,clock,load,html)
    assert.equal(response.status,status)
    assert.doesNotMatch(await response.text(),/id="amount"|NT\$|buyer-private|external-1|member-0/)
  }
  for(const edit of cases) await check(async()=>{
    const report=structuredClone(mature)
    edit(report)
    return {tenant,report}
  },template,409)
  await check(async()=>({...await valid(),tenant:'foreign'}),template,409)
  await check(unavailable,template,503)
  await check(valid,template.replace('{{ESTIMATE_TWD}}','0'),409)
  await check(valid,template.replace('{{EARNINGS_HEADING}}','目前試算結果'),409)
  await check(valid,template.replace('</body>','{{EARNINGS_HEADING}}</body>'),409)
  await check(valid,template.replace('</body>','<script>0</script></body>'),409)
  await check(valid,readFileSync('docs/partners/FURMOSA-Earnings.html','utf8'),409)
  let clock=cutoff
  await check(async()=>{clock=grant.expiresAt;return valid()},template,403,()=>clock)
  clock=cutoff
  await check(async()=>{clock=cutoff-1;return valid()},template,409,()=>clock)
})

test('member status distinguishes verified waiting from zero and never promises the eventual reward',async()=>{
  const ready=sample('ready')
  const waiting=sample('waiting')
  waiting.order.externalOrderId='another-synthetic'
  waiting.evidence.parcels=waiting.evidence.parcels!.map(p=>p.id==='q'?{...p,customerReceivedAt:cutoff-14*day+1}:p)
  waiting.evidence.sourceUpdatedAt=cutoff-14*day+1
  const report=reconcileHq(invites,[ready,waiting],cutoff)
  assert.deepEqual(report.preview.orders.map(o=>o.reason).sort(),['TRIAL','WAIT'])
  const own={...grant,subject:invites[0].member}
  const response=await readMemberEarningsPreview(own,tenant,()=>cutoff,async()=>({tenant,report}),template)
  assert.equal(response.status,200)
  const html=await response.text()
  inspect(html,28,'2026-12-24',waitingHeading)
  assert.match(html,/滿期不代表一定有收益/)
  const otherResponse=await readMemberEarningsPreview({...own,subject:'unrelated'},tenant,()=>cutoff,async()=>({tenant,report}),template)
  assert.equal(otherResponse.status,200)
  const otherHtml=await otherResponse.text()
  inspect(otherHtml,0,'2026-12-24',zeroHeading)
  // Other people's WAIT or unassigned holds cannot be distinguished from an
  // empty report. Zero means only the current counted subtotal, not no orders.
  const empty=reconcileHq(invites,[],cutoff)
  const noOrder=await readMemberEarningsPreview({...own,subject:'unrelated'},tenant,()=>cutoff,async()=>({tenant,report:empty}),template)
  assert.equal(await noOrder.text(),otherHtml)
  const missingReceipt=sample('unconfirmed-delivery')
  missingReceipt.order.externalOrderId='missing-receipt-synthetic'
  missingReceipt.evidence.parcels=missingReceipt.evidence.parcels!.map(p=>({...p,customerReceivedAt:null}))
  const held=reconcileHq(invites,[missingReceipt],cutoff)
  assert.equal(held.preview.orders[0].reason,'HOLD_RECEIPT')
  const noConfirmed=await readMemberEarningsPreview(own,tenant,()=>cutoff,async()=>({tenant,report:held}),template)
  assert.equal(noConfirmed.status,409)
  assert.doesNotMatch(await noConfirmed.text(),/id="amount"|NT\$|unconfirmed-delivery|HOLD_RECEIPT/)
  const partial=reconcileHq(invites,[ready,missingReceipt],cutoff)
  assert.deepEqual(partial.preview.orders.map(o=>o.reason).sort(),['HOLD_RECEIPT','TRIAL'])
  assert.equal(partial.preview.totalTwd,28)
  // Even an otherwise valid amount is not a complete preview when the same
  // verified viewer has an order-wide hold; the generic error reveals no ID.
  const heldMixed=await readMemberEarningsPreview(own,tenant,()=>cutoff,async()=>({tenant,report:partial}),template)
  assert.equal(heldMixed.status,409)
  assert.doesNotMatch(await heldMixed.text(),/id="amount"|NT\$|unconfirmed-delivery|HOLD_RECEIPT/)
  const heldOther=await readMemberEarningsPreview({...own,subject:'unrelated'},tenant,()=>cutoff,async()=>({tenant,report:held}),template)
  assert.equal(heldOther.status,200)
  assert.equal(await heldOther.text(),otherHtml)
  for(const damage of [
    (r:Report)=>{r.preview.orders.find(o=>o.reason==='WAIT')!.attribution='SELF'},
    (r:Report)=>{r.preview.orders.find(o=>o.reason==='WAIT')!.detail!.trial!.blocked=null},
    (r:Report)=>{r.preview.orders.find(o=>o.reason==='WAIT')!.reason='TRIAL'},
  ]) {
    const bad=structuredClone(report);damage(bad)
    const result=await readMemberEarningsPreview(own,tenant,()=>cutoff,async()=>({tenant,report:bad}),template)
    assert.equal(result.status,409)
    assert.doesNotMatch(await result.text(),/id="amount"|NT\$|another-synthetic/)
  }
})

test('member line-level evidence holds are not incomplete totals or verified zero',async t=>{
  const own={...grant,subject:invites[0].member}
  const request=(report:Report,viewer=own)=>readMemberEarningsPreview(viewer,tenant,()=>cutoff,async()=>({tenant,report}),template)
  await t.test('own partially or entirely held lines suppress amounts',async()=>{
    for(const all of [false,true]) {
      const input=sample()
      input.evidence.basket.lines[1].cost=null
      if(all) input.evidence.basket.lines[0].cost=null
      const report=reconcileHq(invites,[input],cutoff)
      assert.equal(report.preview.orders[0].reason,'TRIAL')
      assert.deepEqual(report.preview.orders[0].detail?.trial?.rows.map(r=>r.reason),[all?'HOLD_DATA':'TRIAL','HOLD_DATA'])
      const response=await request(report)
      assert.equal(response.status,409)
      assert.equal(await response.text(),'收益證據不一致，已暫緩顯示')
    }
  })
  await t.test('an ineligible line does not suppress a verified estimate',async()=>{
    const input=sample()
    input.evidence.basket.lines[1].category='other'
    const report=reconcileHq(invites,[input],cutoff)
    assert.deepEqual(report.preview.orders[0].detail?.trial?.rows.map(r=>r.reason),['TRIAL','INELIGIBLE'])
    const response=await request(report)
    assert.equal(response.status,200)
    assert.match(await response.text(),/<span id="amount">14<\/span>/)
  })
  await t.test('another member’s held lines do not affect a verified amount',async()=>{
    const second={member:'other-member',code:'FUR002',from:0,until:null}
    const held=sample('held')
    held.evidence.basket.lines[1].cost=null
    const ready=sample('ready-other')
    ready.order.externalOrderId='external-other-synthetic'
    ready.evidence.buyer='other-buyer-synthetic'
    ready.evidence.clicks=[{...ready.evidence.clicks![0],id:'second-click',buyer:ready.evidence.buyer,code:second.code}]
    const members=[...invites,second]
    const viewer={...own,subject:second.member}
    const baseline=await request(reconcileHq(members,[ready],cutoff),viewer)
    const mixed=await request(reconcileHq(members,[ready,held],cutoff),viewer)
    assert.equal(baseline.status,200)
    assert.equal(mixed.status,200)
    const baselineHtml=await baseline.text()
    assert.match(baselineHtml,/<span id="amount">28<\/span>/)
    assert.equal(await mixed.text(),baselineHtml)
  })
})
