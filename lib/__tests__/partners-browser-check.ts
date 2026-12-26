import assert from 'node:assert/strict'

// Called only by the explicit isolated Chromium acceptance step. Ordinary
// unit tests still run unchanged; the browser step must fail if Chromium is
// missing. No credentials, screenshots, traces, or URLs are logged.
type Counts = { hold: number; ok: number; skip: number }
export async function checkReconciliationBrowser(
  url: string, credential: string, counts: Counts, label: string, held = 0,
) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ headless: true })
  try {
    for (const width of [1280, 375, 320]) {
      const mobile = width < 540
      const context = await browser.newContext({
        viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile,
        serviceWorkers: 'block',
      })
      try {
        const unexpected: string[] = []
        // Credentials go ONLY to the single loopback document, never to an
        // arbitrary subresource, redirect, query parameter or client script.
        await context.route('**/*', async route => {
          const request = route.request()
          if (request.url() === url && request.method() === 'GET' &&
              request.resourceType() === 'document') {
            await route.continue({ headers: { ...request.headers(), authorization: credential } })
          } else {
            unexpected.push(request.resourceType())
            await route.abort()
          }
        })
        const page = await context.newPage()
        page.setDefaultTimeout(5000)
        const errors: string[] = []
        page.on('pageerror', () => errors.push('script error'))
        page.on('console', message => { if (message.type() === 'error') errors.push('console error') })
        const response = await page.goto(url)
        assert.equal(response?.status(), 200)
        assert.equal(response?.headers()['cache-control'], 'no-store')
        const all = counts.hold + counts.ok + counts.skip
        const safeLayout = async () => {
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true,
            'page must not require horizontal scrolling')
          assert.equal(await page.locator('details[open] aside, details:visible summary, nav button, section > div').evaluateAll(elements =>
            elements.every(el => el.scrollWidth <= el.clientWidth + 1)), true,
            'expanded evidence and visible controls must not clip horizontally')
        }
        const activate = async (selector: string) => {
          const control = page.locator(selector).first()
          if (mobile) await control.tap()
          else await control.click()
        }
        assert.equal(await page.locator('#stats').innerText(),
          '待查核 ' + counts.hold + ' 筆　已試算 ' + counts.ok + ' 筆　略過 ' + counts.skip + ' 筆')
        for (const [filter, count] of [['hold', counts.hold], ['skip', counts.skip], ['ok', counts.ok], ['all', all]] as const) {
          await activate('[data-filter="' + filter + '"]')
          assert.equal(await page.locator('details:visible').count(), count)
          assert.equal(await page.locator('[data-filter="' + filter + '"]').getAttribute('aria-pressed'), 'true')
          assert.equal(await page.locator('[aria-pressed="true"]').count(), 1)
          assert.equal(await page.locator('#count').innerText(), '顯示 ' + count + ' / ' + all + ' 筆')
          assert.equal(await page.locator('#total').innerText(), 'NT$26')
          assert.equal(await page.locator('#held-total').innerText(), 'NT$' + held)
          assert.match(await page.locator('#held-total').locator('..').innerText(), /不可發款[\s\S]*缺證金額未計入/)
          await safeLayout()
        }
        if (counts.hold) {
          await activate('details[data-state="hold"] summary')
          // Multiple held cards exist in the six-row fixture; expand the
          // first one only, and inspect its actually visible guidance.
          assert.equal(await page.locator('details[data-state="hold"][open] aside').isVisible(), true)
          assert.match(await page.locator('details[data-state="hold"][open] aside').innerText(), /不能視為可發款/)
          await safeLayout()
        }
        await activate('details[data-state="ok"] summary')
        const history = page.locator('details[data-state="ok"][open] aside')
        assert.equal(await history.isVisible(), true)
        const visible = await history.innerText()
        assert.match(visible, /NT\$28/)
        assert.match(visible, /NT\$26（差額 [-−]2）/)
        assert.match(visible, /台北/)
        await safeLayout()
        await activate('details[data-state="ok"] summary')
        assert.equal(await page.locator('details[data-state="ok"] aside').isVisible(), false)
        assert.equal(await page.locator('form').count(), 0)
        assert.equal((await page.content()).includes(credential), false)
        assert.deepEqual(unexpected, [])
        assert.deepEqual(errors, [])
        console.info('Partners Chromium ' + label + ' ' + width + 'px: PASS')
      } finally { await context.close() }
    }
    const anonymous = await browser.newContext({ serviceWorkers: 'block' })
    try {
      await anonymous.route('**/*', route =>
        route.request().url() === url && route.request().resourceType() === 'document'
          ? route.continue() : route.abort())
      const page = await anonymous.newPage()
      assert.equal((await page.goto(url))?.status(), 403)
      assert.doesNotMatch(await page.locator('body').innerText(), /測試單|NT\$26|NT\$28/)
      console.info('Partners Chromium ' + label + ' anonymous 403: PASS')
    } finally { await anonymous.close() }
  } finally { await browser.close() }
}
