import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { startSyntheticMemberEarningsPreview, readMemberEarningsPreview } from '../partners/member-earnings-preview.ts'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { rehearseCheckout, type PreviewCheckout } from '../partners/shop-preview.ts'
import { catalog, article, member } from './share-fixture.ts'
import { cutoff, day, lateRefund, sample, t } from './hq-fixture.ts'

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
function inspect(html:string,amount:number,date:string) {
  assert.doesNotMatch(html,noEvidence)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom=new JSDOM(html)
  try {
    const doc:Document=dom.window.document
    assert.equal(doc.querySelector('#amount')?.textContent,String(amount))
    assert.equal(doc.querySelector('#day')?.textContent,date)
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
          for (const stage of [1,2]) {
            select(stage)
            const response=stage===1?await page.goto(url):await page.reload()
            assert.equal(response?.status(),200)
            assert.equal(response?.headers()['cache-control'],'no-store')
            const amount=index===0?(stage===1?28:26):0
            assert.equal(await page.locator('#amount').innerText(),String(amount))
            assert.equal(await page.locator('#day').innerText(),stage===1?'2026-12-24':'2026-12-25')
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true)
            assert.equal(await page.locator('article').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
            const html=await page.content()
            inspect(html,amount,stage===1?'2026-12-24':'2026-12-25')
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
        inspect(html,index===0?[0,28,26][stage]:0,stage===2?'2026-12-25':'2026-12-24')
        assert.equal(server.credentials.some(c=>html.includes(c)),false)
      }
    }
    assert.equal(reads,6)
    if(process.env.PARTNERS_BROWSER_ACCEPTANCE==='1') {
      await browserJourney(server.url,[own,second],select,()=>{now=grant.expiresAt})
      assert.equal(reads,18)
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
  await check(valid,template.replace('</body>','<script>0</script></body>'),409)
  await check(valid,readFileSync('docs/partners/FURMOSA-Earnings.html','utf8'),409)
  let clock=cutoff
  await check(async()=>{clock=grant.expiresAt;return valid()},template,403,()=>clock)
  clock=cutoff
  await check(async()=>{clock=cutoff-1;return valid()},template,409,()=>clock)
})
