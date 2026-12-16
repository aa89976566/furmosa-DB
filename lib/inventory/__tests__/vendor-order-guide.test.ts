import test from 'node:test';
import assert from 'node:assert/strict';
import { canRegister, currentOrderProduct, missingSetup, orderAdvice, vendorGuide } from '../vendor-order-guide';
import { supplySettings } from '../supply-settings';

const url = 'https://docs.google.com/spreadsheets/d/demoVendor/edit#gid=1';
const web = 'https://example.invalid/item';
const base = '[HQ供貨] order\n[HQ進貨] g 1000 100 -';
const p = (notes: string) => ({ sku: 'TEST', notes });
const sheets = '[HQ訂貨表] ' + url + '\n[HQ寄貨明細表] ' + url + '2';

test('較慢的頁面更新不得覆蓋已儲存的自訂最低量、級距、叫貨管道或商品識別', () => {
  const vendor = { name: '測試廠商', status: 'active', notes: sheets };
  const settings = (date: number, notes: string) => supplySettings({
    id: 'one', sku: 'sku', updatedAt: new Date(date), notes, vendor,
  });
  const initial = { ...settings(100, ''), channel: vendorGuide(vendor).setup(p('')).channel, pending: 9 };
  const edited = settings(200, '[HQ供貨] order\n[HQ叫貨] line\n[HQ進貨] 包 10 2 -');
  const current = currentOrderProduct(initial, edited, url);
  assert.equal(canRegister(initial), false);
  assert.equal(canRegister(current), true);
  assert.equal(current.pending, 9);
  assert.equal(current.rule?.minimum, 10);
  assert.equal(current.rule?.step, 2);
  assert.equal(current.channel.kind, 'line');
  assert.equal(currentOrderProduct(initial, { ...edited, id: 'two' }, url), initial);
  assert.equal(currentOrderProduct(current, settings(150, ''), url), current);
  assert.equal(currentOrderProduct(current, edited, url), current);
  assert.deepEqual(currentOrderProduct(current, settings(300, base), url).channel, { kind: 'sheet', url });
});

test('同一廠商保留 LINE 和網頁覆寫，表單只當另一個入口', () => {
  for (const name of ['QiQi天然寵食', '寵物村', ' Nibo ']) {
    const guide = vendorGuide({ name, notes: sheets });
    const onWeb = p(base + '\n[HQ叫貨] web\n貨源連結：' + web + '\n貨源連結：https://lin.ee/sample');
    const onLine = p(base + '\n貨源連結：' + web);
    assert.deepEqual(guide.setup(onLine).channel, { kind: 'line', url: null });
    assert.deepEqual(guide.setup(onWeb).channel, { kind: 'web', url: web });
    assert.deepEqual(guide.summary([onLine, onWeb]), {
      ready: 2, incomplete: 0, missing: 0, make: 0, line: true, web: true, order: true, dispatch: true, needsSource: false,
    });
    assert.match(orderAdvice([guide.setup(onLine).channel, guide.setup(onWeb).channel]), /不同叫貨管道/);
    assert.equal(guide.setup(p(base + '\n[HQ叫貨] web')).channel.kind, 'unknown');
  }
});

test('寄貨明細與聯絡網址不充當訂購頁，傳給清單的摘要不含網址與備註', () => {
  const vendor = { name: '測試廠商', notes: '[HQ寄貨明細表] ' + url };
  const onlyDelivery = vendorGuide(vendor);
  assert.equal(onlyDelivery.setup(p(base)).channel.kind, 'unknown');
  assert.equal(onlyDelivery.summary([p(base)]).needsSource, true);
  const contact = vendorGuide({ ...vendor, notes: vendor.notes + '\n貨源：' + web });
  assert.equal(contact.setup(p(base)).channel.kind, 'contact');
  const normal = vendorGuide({ ...vendor, notes: sheets + '\n測試備註' });
  assert.deepEqual(normal.setup(p(base)).channel, { kind: 'sheet', url });
  assert.doesNotMatch(JSON.stringify(normal.summary([p(base)])), /http|測試備註/);
});

test('待補資料依商品計一次，現做排除，單位錯誤或重複設定不視為可登記', () => {
  const guide = vendorGuide({ name: '測試廠商', notes: sheets });
  const items = [p(base), p('[HQ供貨] stock\n[HQ進貨] 箱 1 1 - 瓶 12'), p('[HQ供貨] direct\n[HQ進貨] 盒 2 2 -'),
    p('[HQ供貨] make'), p(''), p('[HQ供貨] stock\n[HQ進貨] 公斤 1 1 -'), p(base + '\n[HQ供貨] direct')];
  const summary = guide.summary(items);
  assert.equal(summary.ready, 3);
  assert.equal(summary.ready, items.map(guide.setup).filter(canRegister).length);
  assert.equal(summary.make, 1);
  assert.equal(summary.missing, 3);
  assert.equal(missingSetup(guide.setup(items[3])), '');
  assert.equal(missingSetup(guide.setup(items[4])), '供貨方式、進貨規格');
  assert.equal(missingSetup(guide.setup(items[5])), '進貨規格');
  assert.equal(missingSetup(guide.setup(items[6])), '供貨方式');
});

test('下單提示按已選品項變更，不同 LINE 窗口需分開確認', () => {
  const guide = vendorGuide({ name: '測試廠商', notes: null });
  const line = guide.setup(p(base + '\n貨源：https://lin.ee/one')).channel;
  const second = guide.setup(p(base + '\n貨源：https://lin.ee/two')).channel;
  assert.match(orderAdvice([line, line]), /貼到廠商 LINE/);
  assert.match(orderAdvice([line, second]), /不同叫貨管道/);
  assert.match(orderAdvice([{ kind: 'sheet', url }]), /訂貨表/);
  assert.match(orderAdvice([{ kind: 'web', url: web }]), /商品訂購頁/);
  assert.doesNotMatch(orderAdvice([{ kind: 'unknown', url: null }]), /LINE/);
});
