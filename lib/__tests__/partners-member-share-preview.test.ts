import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { ShareCatalog } from '../partners/catalog.ts'
import { startSyntheticMemberSharePreview, readMemberSharePreview } from '../partners/member-share-preview.ts'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { rehearseCheckout, type PreviewCheckout } from '../partners/shop-preview.ts'
import { memberEarnings } from '../partners/earnings.ts'
import { catalog, article, member } from './share-fixture.ts'
import { cutoff, day, lateRefund, sample, t } from './hq-fixture.ts'

const tenant = article.tenant
const dir = { tenant,catalog }
const other = catalog.invites[1].member
const at = t - 7 * day
const targets = [catalog.records.find(r => r.kind === 'product')!,article]
const template = readFileSync('docs/partners/FURMOSA-Share.html','utf8')
const grant = { tenant, subject: member, scope: 'partners:share-own', expiresAt: at + 1 }

// The only values taken from the share UI are links. Buyer, time, order and
// source evidence remain trusted synthetic server fixtures, not browser claims.
function verifyJourney(signer: ReturnType<typeof createPreviewSigner>, links: string[], subject: string) {
  assert.equal(links.length,2)
  const expectedCode = catalog.invites.find(i=>i.member===subject)!.code
  for (const [i,url] of links.entries()) {
    assert.equal(new URL(url).hostname,'furmosa.invalid')
    assert.equal(new URL(url).searchParams.get('ref'),expectedCode)
    assert.equal(signer.verify(dir,targets[i],url,at)?.member,subject)
    assert.equal(signer.verify(dir,targets[1-i],url,at),null)
    assert.equal(signer.verify(dir,targets[i],url,at+day),null)
    function delivery(id: string, order: ReturnType<typeof sample>): PreviewCheckout {
      const {clicks: _clicks,...evidence} = order.evidence
      return { eventId:id,input:{order:order.order,evidence},
        touch:{id:'touch',buyer:evidence.buyer!,at,target:targets[i],url} }
    }
    const web = delivery('checkout',sample())
    const chat = structuredClone(web)
    chat.input.evidence.source = 'line'
    const refund = delivery('refund',lateRefund())
    const rehearse = (events: PreviewCheckout[], when: number) => rehearseCheckout(dir,signer.verify,events,when)
    assert.equal(rehearse([web,chat],cutoff-1).preview.totalTwd,0)
    const mature = rehearse([web,chat,web],cutoff)
    assert.equal(mature.preview.orders.length,1)
    assert.equal(mature.preview.totalTwd,28)
    const updated = rehearse([refund,chat,web,refund],cutoff+day)
    assert.equal(updated.preview.orders.length,1)
    assert.equal(updated.preview.totalTwd,26)
    assert.deepEqual(updated,rehearse([web,refund,chat],cutoff+day))
    assert.equal(memberEarnings({subject,scope:'partners:read-own',expiresAt:cutoff+day+1},
      updated,cutoff+day)?.estimateTwd,26)
    assert.equal(memberEarnings({subject:subject===member?other:member,scope:'partners:read-own',expiresAt:cutoff+day+1},
      updated,cutoff+day)?.estimateTwd,0)
    // Signed link is reusable, not buyer authentication, and a query edited
    // by a visitor or a forwarded unsigned URL stays held.
    for (const changed of [url.split('&sig=')[0],url.replace('ref='+expectedCode,'ref=WRONG26')]) {
      const forged = structuredClone(web)
      forged.touch!.url = changed
      const result = rehearse([forged],cutoff)
      assert.equal(result.preview.totalTwd,0)
      assert.deepEqual(result.blocked,[{hqOrder:web.input.order.id,reasons:['INVALID_SHARE_LINK']}])
    }
    const natural = {...web,touch:null,historyComplete:true}
    assert.equal(rehearse([natural],cutoff).preview.orders[0].reason,'ORGANIC')
  }
}

async function copyWithDom(html: string) {
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(html,{runScripts:'outside-only'})
  try {
    const doc: Document = dom.window.document
    const panel = doc.querySelector('dialog')!
    // JSDOM lacks native dialog and system clipboard; exercise actual script
    // here and independently use real Chromium below for those browser APIs.
    panel.showModal = ()=>{panel.open=true}
    panel.close = ()=>{panel.open=false}
    let copied = ''
    Object.defineProperty(dom.window.navigator,'clipboard',{value:{writeText:async (url:string)=>{copied=url}}})
    dom.window.eval(doc.querySelector('script')!.textContent!)
    const links: string[] = []
    for (const tab of ['product','story']) {
      doc.getElementById(tab)!.click()
      doc.getElementById('open')!.click()
      await doc.getElementById('copy')!.onclick!(new dom.window.MouseEvent('click'))
      assert.match(doc.getElementById('status')!.textContent!,/已複製/)
      assert.ok(copied === (doc.getElementById('link') as HTMLInputElement).value)
      links.push(copied)
      doc.getElementById('close')!.click()
    }
    return links
  } finally { dom.window.close() }
}

async function verifyBrowser(url: string, credentials: [string,string], signer: ReturnType<typeof createPreviewSigner>) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({headless:true})
  try {
    // Separate contexts and credentials; browser permissions exist only
    // within this disposable offline test. No native OS share or real order.
    for (const width of [1280,375,320]) {
      const mobile = width < 540
      const subject = width === 320 ? other : member
      const credential = credentials[subject===member?0:1]
      const context = await browser.newContext({viewport:{width,height:900},
        isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'})
      try {
        await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:new URL(url).origin})
        const unexpected: string[] = []
        await context.route('**/*',async route=>{
          const request=route.request()
          if (request.url()===url && request.method()==='GET' && request.resourceType()==='document')
            await route.continue({headers:{...request.headers(),authorization:credential}})
          else { unexpected.push(request.resourceType()); await route.abort() }
        })
        const page=await context.newPage()
        page.setDefaultTimeout(5000)
        const errors: string[] = []
        page.on('pageerror',()=>errors.push('script error'))
        page.on('console',m=>{if(m.type()==='error')errors.push('console error')})
        const response=await page.goto(url)
        assert.equal(response?.status(),200)
        assert.equal(response?.headers()['cache-control'],'no-store')
        const activate=async (id:string)=>{
          const control=page.locator('#'+id)
          if (mobile) await control.tap()
          else await control.click()
        }
        const links:string[]=[]
        for (const tab of ['product','story']) {
          await activate(tab)
          await activate('open')
          assert.equal(await page.locator('#panel').isVisible(),true)
          assert.equal(await page.locator('#link').getAttribute('readonly'),'')
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true)
          assert.equal(await page.locator('#panel').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true)
          await activate('copy')
          await page.getByText('已複製推薦連結。',{exact:true}).waitFor()
          const copied=await page.evaluate(()=>navigator.clipboard.readText())
          assert.ok(copied===await page.locator('#link').inputValue())
          links.push(copied)
          await activate('close')
          assert.equal(await page.locator('#panel').isVisible(),false)
        }
        verifyJourney(signer,links,subject)
        assert.equal((await page.content()).includes(credential),false)
        assert.deepEqual(unexpected,[])
        assert.deepEqual(errors,[])
        console.info('Partners Chromium signed member share '+width+'px: PASS')
      } finally { await context.close() }
    }
  } finally { await browser.close() }
}

test('authorized synthetic member UI returns own signed product and article links, then rehearses checkout',async()=>{
  const signer=createPreviewSigner(randomBytes(32))
  let directory: { tenant: string; catalog: ShareCatalog }=dir
  let reads=0,now=at
  const server=await startSyntheticMemberSharePreview({tenant,now:()=>now,expires:()=>at+day,
    grants:[grant,{...grant,subject:other},{...grant,scope:'partners:read-own'},
      {...grant,tenant:'else'},{...grant,expiresAt:at}],
    load:async requested=>{reads++;assert.equal(requested,tenant);return structuredClone(directory)},
    signer,template})
  try {
    const [own,second,wrongScope,wrongTenant,expired]=server.credentials
    const request=(credential?:string,suffix='',options:RequestInit={})=>fetch(server.url+suffix,
      {...options,headers:{...(credential?{Authorization:credential}:{}),...options.headers}})
    for (const res of await Promise.all([
      request(),request(wrongScope),request(wrongTenant),request(expired),
      request(undefined,'',{headers:{'X-Subject':member,'X-Role':'partners:share-own'}}),
    ])) {
      assert.equal(res.status,403)
      assert.doesNotMatch(await res.text(),/sig=|DEMO26|PARTNER1|分享給朋友/)
    }
    assert.equal(reads,0)
    assert.equal((await request(own,'?member='+other)).status,404)
    assert.equal((await request(own,'',{method:'POST',body:'{}'})).status,405)
    assert.equal((await request(own,'',{headers:{Origin:'https://other.invalid'}})).status,403)
    assert.equal(reads,0)
    for (const [credential,subject] of [[own,member],[second,other]]) {
      const res=await request(credential)
      assert.equal(res.status,200)
      assert.equal(res.headers.get('cache-control'),'no-store')
      assert.equal(res.headers.get('referrer-policy'),'no-referrer')
      const html=await res.text()
      assert.equal(server.credentials.some(c=>html.includes(c)),false)
      assert.equal(html.includes(subject===member?'PARTNER1':'DEMO26'),false)
      verifyJourney(signer,await copyWithDom(html),subject)
    }
    assert.equal(reads,2)
    if(process.env.PARTNERS_BROWSER_ACCEPTANCE==='1') {
      await verifyBrowser(server.url,[own,second],signer)
      assert.equal(reads,5)
    }
    const before=reads
    for (const records of [
      catalog.records.map(r=>r.id===article.id?{...r,publication:null}:r),
      catalog.records.map(r=>r.id===article.id?{...r,revision:2}:r),
    ]) {
      directory={tenant,catalog:{...catalog,records}}
      const res=await request(own)
      assert.equal(res.status,409)
      assert.doesNotMatch(await res.text(),/sig=|DEMO26|PARTNER1|分享給朋友/)
    }
    directory={tenant,catalog:{...catalog,invites:catalog.invites.map(i=>i.member===member?{...i,until:at}:i)}}
    const revoked=await request(own)
    assert.equal(revoked.status,409)
    assert.doesNotMatch(await revoked.text(),/sig=|DEMO26|分享給朋友/)
    now=grant.expiresAt
    assert.equal((await request(own)).status,403)
    assert.equal(reads,before+3)
  } finally { await server.close() }
  await assert.rejects(fetch(server.url))
})

test('invalid template or directory never falls back to unsigned static link',async()=>{
  const signer=createPreviewSigner(randomBytes(32))
  for (const [html,load,expected] of [
    [template.replace(' // demo-only',''),async()=>dir,409],
    [template.replace("'/products/chicken'","'/products/other'"),async()=>dir,409],
    [template,async()=>({...dir,tenant:'else'}),409],
    [template,async()=>{throw new Error('test unavailable')},503],
  ] as const) {
    const res=await readMemberSharePreview(grant,tenant,()=>at,at+day,load,signer,html)
    assert.equal(res.status,expected)
    assert.doesNotMatch(await res.text(),/sig=|DEMO26|PARTNER1|分享給朋友/)
  }
})
