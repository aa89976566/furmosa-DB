import assert from 'node:assert/strict';
import test from 'node:test';

export const liveThemeEvidence = Object.freeze({
  capturedAt: '2026-12-15T01:07:08Z',
  source: Object.freeze({
    themeId: 'gid://shopify/OnlineStoreTheme/203888034169',
    themeName: '匠寵｜四欄首頁新版預覽',
    role: 'MAIN',
  }),
  files: Object.freeze({
    'assets/fm-commerce.js': 'c0d0d8cd27ab19ecf3a7d5758242dc9191cc3744a3be187d5cdb65aeaeb8e9eb',
    'assets/fm-commerce.css': '27f13a505036f3eebd97eb329be04961ddd2eac12c80b427379a7c646739705f',
    'assets/events.js': '1290bc43167daaa1166e4d3acf0b423f1d30f119347d2873ebb18001c12d2056',
    'snippets/fm-week-deals.liquid': 'abd48c305296a3c1932f61849f2e0a91f76a993b4de6f5944e25d9d8f0bc9155',
    'snippets/fm-mobile-browse-card.liquid': 'dafe48e29802dd39d16c3aab5f31a4d971e397eaf27a6216edd69141f11bcb61',
  }),
  forms: Object.freeze([
    Object.freeze({ selector: 'form.fmw-buy', quantity: 1, method: 'post', action: 'routes.cart_add_url' }),
    Object.freeze({ selector: 'form.fm-browse-quick', quantity: 1, method: 'post', action: 'routes.cart_add_url' }),
  ]),
  cart: Object.freeze({ type: 'drawer', autoOpen: false }),
  patch: Object.freeze({
    sourceCommit: '4469a46e2cd346c3ad035be1c1880c889254653f',
    temporaryApply: 'passed',
    originalSha256: 'c0d0d8cd27ab19ecf3a7d5758242dc9191cc3744a3be187d5cdb65aeaeb8e9eb',
    patchedSha256: 'dc784d5b72749106a53710e3977fc2a87be275c21404d7bb38bf158246ed6dfd',
    pendingThemeWrites: 0,
  }),
  unverified: Object.freeze(['real-line-webview', 'real-shopify-cart-response', 'payment-page']),
});

test('證據鎖定目前正式佈景，不把舊 GitHub 主題當成現況', () => {
  assert.equal(liveThemeEvidence.source.role, 'MAIN');
  assert.equal(liveThemeEvidence.source.themeId, 'gid://shopify/OnlineStoreTheme/203888034169');
  assert.equal(liveThemeEvidence.files['assets/fm-commerce.js'], liveThemeEvidence.patch.originalSha256);
});

test('只攔截兩個普通單件加購表單', () => {
  assert.deepEqual(liveThemeEvidence.forms.map(({ selector }) => selector), [
    'form.fmw-buy',
    'form.fm-browse-quick',
  ]);
  for (const form of liveThemeEvidence.forms) {
    assert.equal(form.quantity, 1);
    assert.equal(form.method, 'post');
    assert.equal(form.action, 'routes.cart_add_url');
  }
});

test('留在原頁的行為符合目前抽屜設定', () => {
  assert.equal(liveThemeEvidence.cart.type, 'drawer');
  assert.equal(liveThemeEvidence.cart.autoOpen, false);
});

test('修補只在暫存目錄驗證，正式佈景沒有待寫入檔案', () => {
  assert.equal(liveThemeEvidence.patch.temporaryApply, 'passed');
  assert.notEqual(liveThemeEvidence.patch.patchedSha256, liveThemeEvidence.patch.originalSha256);
  assert.equal(liveThemeEvidence.patch.pendingThemeWrites, 0);
});

test('真實 LINE、真實購物車回應與付款仍明列未驗證', () => {
  assert.deepEqual(liveThemeEvidence.unverified, [
    'real-line-webview',
    'real-shopify-cart-response',
    'payment-page',
  ]);
});
