"""Offline DOM smoke test. Requires Playwright and local Chromium, no store access."""
import hashlib
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

script = Path(__file__).with_name('weekly-deals.mjs').read_text()
start = 1797210000000  # 2026-12-14 01:00 UTC
end = start + 604800000
picks = [dict(productId='5', variantId='51', price=12500, sale=11250)]
revision = hashlib.sha256(json.dumps(['weekly-v1', start, end, picks], separators=(',', ':')).encode()).hexdigest()
item = dict(productId='5', variantId='51', priceMinor=12500, title='模擬商品 <b>測試</b>',
            variantTitle='一包', imageUrl='https://cdn.shopify.com/s/files/1/a.jpg?v=42')
sample = dict(feed=dict(version=2, currency='TWD', revision=revision, startsAt=start, endsAt=end,
                        products=[dict(item, saleMinor=11250)]),
              catalog=[dict(item, handle='example', available=True, currency='TWD')])
html = """<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>img,small,s,strong{display:block}img{width:100%;max-width:100px}a{overflow-wrap:anywhere}</style>
<div id="other">任選 5 包 9 折</div>
<section data-weekly="home"></section><section data-weekly="rail"></section>
<section data-weekly="page"></section>"""

def offline(route):
    url = route.request.url
    if url == 'https://store.test/':
        route.fulfill(content_type='text/html', body=html)
    elif url == 'https://store.test/weekly-deals.mjs':
        route.fulfill(content_type='text/javascript', body=script)
    else:
        route.abort()

with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True)
    for width in [320, 390, 1280]:
        page = browser.new_page(viewport=dict(width=width, height=800), service_workers='block')
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/*', offline)
        page.goto('https://store.test/')
        page.evaluate("""async sample=>{
          const {weeklyStorefront}=await import('/weekly-deals.mjs');
          window.sample=sample;
          window.read=async()=>sample;
          window.now=sample.feed.startsAt;
          window.ui=weeklyStorefront(document.querySelectorAll('[data-weekly]'),()=>read(),()=>now);
          await ui.refresh();
        }""", sample)
        def verify(active):
            assert page.locator('#other').text_content() == '任選 5 包 9 折'
            assert page.locator('b').count() == 0
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
            for root in page.locator('section').all():
                assert root.locator('a').count() == 1
                assert root.locator('a').get_attribute('href') == ('/products/example?variant=51' if active else '/collections/all')
                if active:
                    assert root.locator('strong').text_content() == '優惠價 NT$112.50'
                    assert root.locator('img').get_attribute('src') == item['imageUrl']
                    assert '2026-12-21 09:00 前有效' in root.text_content()
                else:
                    assert 'NT$' not in root.text_content()
            assert not errors, errors
        verify(True)
        page.evaluate("""async()=>{
          read=()=>new Promise(resolve=>window.release=resolve);
          const old=ui.refresh();
          read=async()=>{throw Error('offline')};
          await ui.refresh(); release(sample); await old;
        }""")
        verify(False)
        page.evaluate("async()=>{read=async()=>sample;now=sample.feed.endsAt-1000;await ui.refresh()}")
        verify(True)
        page.wait_for_function("document.querySelectorAll('strong').length===0", timeout=3500)
        verify(False)
        page.evaluate("()=>{now=sample.feed.endsAt;window.dispatchEvent(new Event('pageshow'))}")
        verify(False)
        page.evaluate("async()=>{now=sample.feed.startsAt;await ui.refresh();ui.stop();await ui.refresh()}")
        verify(False)
        print(width, 'passed')
        page.close()
    browser.close()
