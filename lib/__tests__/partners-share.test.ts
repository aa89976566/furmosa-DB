import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { shareUrl } from '../partners/referral.ts'

const html = readFileSync('docs/partners/FURMOSA-Share.html', 'utf8')
function setup(navigator: object) {
  const elements: Record<string, any> = {}
  for (const [,id] of html.matchAll(/ id="([^"]+)"/g)) {
    elements[id] = { style: {}, setAttribute() {}, focus() {}, select(){this.selected=true},
      showModal(){this.open=true}, close(){this.open=false} }
  }
  runInNewContext(html.split('<script>')[1].split('</script>')[0], {
    navigator, document: { getElementById: (id: string) => elements[id] },
  })
  elements.open.onclick()
  return elements
}

test('demo copy matches both shareUrl paths without production traffic', async () => {
  let copied = ''
  const ui = setup({clipboard:{writeText:(url:string)=>{copied=url}}})
  for (const path of ['/products/chicken','/blogs/pet/senior']) {
    await ui.copy.onclick()
    const expected = shareUrl([{member:'m',code:'DEMO26',from:0,until:null}], 'm',path,1)
    assert.equal(copied,expected?.replace('furmosa.com','furmosa.invalid'))
    assert.match(ui.status.textContent,/已複製/)
    ui.close.onclick()
    ui.story.onclick()
    ui.open.onclick()
  }
})
test('unavailable share and clipboard denial preserve manual copy',async()=>{
  const ui=setup({})
  await ui.share.onclick()
  assert.match(ui.status.textContent,/不支援/)
  await ui.copy.onclick()
  assert.ok(ui.link.selected)
  assert.equal(ui.copy.disabled,false)
})
test('native share includes disclosure and cancellation does not copy',async()=>{
  const ui=setup({share: async (data:{text:string;url:string})=>{
    assert.match(data.text,/獎勵/)
    assert.match(data.url,/invalid\/products/)
    throw {name:'AbortError'}
  }})
  await ui.share.onclick()
  assert.match(ui.status.textContent,/已取消/)
  assert.equal(ui.link.selected,undefined)
  assert.equal(ui.share.disabled,false)
})
test('a late native result cannot overwrite a different panel', async()=>{
  let finish!: () => void
  const ui=setup({share:()=>new Promise<void>(resolve=>{finish=resolve})})
  const pending=ui.share.onclick()
  assert.ok(ui.copy.disabled)
  ui.close.onclick()
  ui.story.onclick()
  ui.open.onclick()
  finish()
  await pending
  assert.equal(ui.status.textContent,'')
  assert.match(ui.link.value,/blogs/)
})
