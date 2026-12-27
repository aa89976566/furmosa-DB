import { test, expect, chromium } from '@playwright/test';
import { runAuthenticatedMonitor, checkPosSearch } from '../scripts/authenticated-production-monitor.mjs';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';

// This suite must never accept a production or preview database/origin.
const allowedDatabase = 'postgresql://ci:ci@127.0.0.1:5432/ci';
if (process.env.CI !== 'true' || process.env.DATABASE_URL !== allowedDatabase || process.env.DIRECT_URL !== allowedDatabase) {
  throw new Error('POS browser acceptance requires the disposable CI database.');
}
const db = new PrismaClient();
let merchantId;
let productId;
let username;
let password;
let hqEmail;
let hqPassword;
let merchantCode;
let merchantName;
let restockProductName;

test.beforeAll(async ({}, testInfo) => {
  const suffix = `${testInfo.project.name}-${randomUUID()}`;
  username = `ci-pos-${suffix}`;
  password = randomUUID(); // Synthetic, ephemeral credential; never a real account.
  hqEmail = `ci-hq-${suffix}@example.invalid`;
  hqPassword = randomUUID();
  await db.user.create({ data: {
    email: hqEmail, name: 'CI隔離HQ管理員', role: 'admin',
    passwordHash: await bcrypt.hash(hqPassword, 10),
  }});
  merchantCode = `CI-${suffix}`;
  merchantName = `CI隔離測試店-${suffix}`;
  const merchant = await db.merchant.create({ data: {
    merchantId: merchantCode, name: merchantName, commissionRate: 0.2,
  }});
  merchantId = merchant.id;
  await db.merchantUser.create({ data: {
    merchantId, username, passwordHash: await bcrypt.hash(password, 10), isActive: true,
  }});
  const product = await db.product.create({ data: {
    productId: `CI-${suffix}`, sku: `CI-${suffix}`, name: 'CI測試雞霸',
    category: 'treats', productCategory: 'STANDARD', price: 165, unit: '包',
  }});
  productId = product.id;
  await db.merchantProductRule.create({ data: {
    merchantId, productId, suggestedPrice: 165, commissionMode: 'amount', commissionValue: 33,
  }});
  await db.merchantStock.create({ data: { merchantId, productId, tierId: '', quantity: 7 } });
  restockProductName = `CI叫貨-${suffix}`;
  await db.product.create({ data: {
    productId: `CI-RESTOCK-${suffix}`, sku: `CI-RESTOCK-${suffix}`, name: restockProductName,
    category: 'treats', productCategory: 'STANDARD', status: 'active', price: 165,
    unit: '包', consignmentEnabled: true,
    priceTiers: { create: [
      { weightGrams: 30, unit: 'g', price: 165 },
      { weightGrams: 50, unit: 'g', price: 220 },
    ] },
  }});
});
test.afterAll(async () => { await db.$disconnect(); });

test('historical receipt review closes without stock writes and a genuinely new receipt posts once', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const key = randomUUID();
  const p = await db.product.create({ data: { productId: `CI-RV-${key}`, sku: `CI-RV-${key}`, name: 'CI舊單盤點商品', price: 99, unit: '包' } });
  const stock = await db.merchantStock.create({ data: { merchantId, productId: p.id, tierId: '', quantity: 2, lastCountAt: new Date('2026-06-01') } });
  const makeShipment = shippedAt => db.shipment.create({ data: {
    shipmentNumber: `CI-RV-${randomUUID()}`, merchantId, type: 'merchant_restock', status: 'shipped',
    createdAt: shippedAt, shippedAt,
    items: { create: { productId: p.id, productName: p.name, sku: p.sku, quantity: 2, unit: '包' } },
  } });
  const old = await makeShipment(new Date('2026-05-01'));
  await page.goto('/pos/login');
  await page.getByLabel('帳號', { exact: true }).fill(username);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '店內商品', exact: true })).toBeVisible();
  await page.goto(`/pos/shipments/${old.id}`);
  await expect(page.getByRole('alert').filter({ hasText: 'HQ 核對' })).toBeVisible();
  await expect(page.getByRole('button', { name: '收到這批貨，確認入庫' })).toHaveCount(0);
  await page.goto('/pos/notifications');
  await expect(page.getByText('舊單請由 HQ 核對', { exact: true })).toBeVisible();
  const hqContext = await browser.newContext({ viewport: page.viewportSize() });
  try {
    const hq = await hqContext.newPage();
    await hq.goto('http://localhost:3000/login');
    await hq.getByLabel('Email', { exact: true }).fill(hqEmail);
    await hq.getByLabel('密碼', { exact: true }).fill(hqPassword);
    await hq.getByRole('button', { name: '登入', exact: true }).click();
    await expect(hq.getByRole('heading', { name: '今日營運', exact: true })).toBeVisible();
    await hq.goto(`http://localhost:3000/shipments/${old.id}`);
    await hq.getByRole('checkbox', { name: '已確認本批貨已包含於現有庫存或後續盤點，不再新增數量' }).check();
    await hq.getByLabel('核對說明', { exact: true }).fill('CI確認已納入現場盤點');
    await hq.getByRole('button', { name: '確認舊單已核對，結案不加庫存', exact: true }).click();
    await expect.poll(async () => (await db.shipment.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('received');
    expect((await db.merchantStock.findUniqueOrThrow({ where: { id: stock.id } })).quantity).toBe(2);
    expect(await db.merchantStockTxn.count({ where: { merchantId, productId: p.id } })).toBe(0);
    const audit = await db.statusAuditLog.findFirstOrThrow({ where: { entityId: old.id, newStatus: 'received' } });
    expect(JSON.parse(audit.metadataJson).inventoryPosted).toBe(false);
  } finally { await hqContext.close(); }
  const fresh = await makeShipment(new Date('2026-07-01'));
  await page.goto(`/pos/shipments/${fresh.id}`);
  await page.locator('label').filter({ hasText: p.name }).click();
  await expect(page.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: '收到這批貨，確認入庫', exact: true }).click();
  await expect.poll(async () => (await db.shipment.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe('received');
  await page.goto(`/pos/shipments/${fresh.id}?receipt=just_received`);
  await expect(page.getByRole('status')).toContainText('商品已加入店內庫存');
  expect((await db.merchantStock.findUniqueOrThrow({ where: { id: stock.id } })).quantity).toBe(4);
  await page.reload();
  await expect(page.getByRole('button', { name: '收到這批貨，確認入庫' })).toHaveCount(0);
  expect(await db.merchantStockTxn.count({ where: { merchantId, productId: p.id, type: 'restock' } })).toBe(1);
});

test('production monitor request boundary works against the isolated application', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'Runner already checks HQ desktop and POS mobile in separate contexts.');
  test.setTimeout(240_000);
  const beforeSales = await db.merchantStockTxn.count({ where: { merchantId, type: 'sale' } });
  const beforeRequests = await db.restockRequest.count({ where: { merchantId } });
  const report = await runAuthenticatedMonitor({ chromium, origin: 'http://localhost:3000', credentials: {
    hqUser: hqEmail, hqPassword, posUser: username, posPassword: password,
  }});
  expect(report.ok, JSON.stringify(report)).toBe(true);
  expect(await db.merchantStockTxn.count({ where: { merchantId, type: 'sale' } })).toBe(beforeSales);
  expect(await db.restockRequest.count({ where: { merchantId } })).toBe(beforeRequests);
});

test('HQ login reaches data workspaces without a rendered error or unavailable counts', async ({ page }) => {
  test.setTimeout(180_000);
  const actor = await db.user.findUniqueOrThrow({ where: { email: hqEmail }, select: { id: true } });
  // Disposable CI data only. Compare exact personal and other-role assignments.
  const key = randomUUID();
  const personalTitle = 'CI本人任務-' + key;
  const roleTitle = 'CI跨角色任務-' + key;
  await db.task.create({ data: {
    taskId: 'CI-TASK-' + key, title: personalTitle, assigneeId: actor.id, status: 'todo', priority: 'urgent',
  } });
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(hqEmail);
  await page.getByLabel('密碼', { exact: true }).fill(hqPassword);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今日營運', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '我的今日工作' })).toContainText(personalTitle);
  await page.getByRole('link', { name: '工作入口', exact: true }).click();
  const directory = page.getByRole('region', { name: '工作入口', exact: true });
  await expect(directory).toBeVisible();
  const filter = directory.getByRole('searchbox', { name: '搜尋工作入口' });
  await filter.fill('官網會員');
  await expect(directory.getByRole('link', { name: /查官網顧客名單/ })).toHaveAttribute('href', /shopify\.com\/store\/[^/]+\/customers$/);
  await filter.fill('文章');
  await expect(directory.getByRole('link', { name: /編輯文章/ })).toHaveAttribute('href', /\/content\/articles$/);
  await page.getByRole('navigation', { name: 'Dashboard 顯示模式' }).getByRole('link', { name: '今日工作' }).click();
  const team = page.getByRole('navigation', { name: '任務看板視角' });
  await expect(team.getByRole('link', { name: /^我的工作/ })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'CI隔離HQ管理員 的工作', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: personalTitle, exact: true })).toBeVisible();
  // Publish a card to CC through the real form; the personal view must not include it.
  await page.getByRole('button', { name: '發布任務', exact: true }).click();
  await page.getByLabel('任務名稱', { exact: true }).fill(roleTitle);
  await page.getByLabel('發布任務的負責人', { exact: true }).selectOption('role:cc');
  await page.getByRole('button', { name: '發布', exact: true }).click();
  await expect.poll(async () => await db.task.count({ where: { title: roleTitle, reference: 'hq:role:cc', assigneeId: null, status: 'todo' } })).toBe(1);
  await expect(page.getByRole('button', { name: '發布', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: roleTitle, exact: true })).toHaveCount(0);
  await team.getByRole('link', { name: /^全公司/ }).click();
  await expect(team.getByRole('link', { name: /^全公司/ })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: personalTitle, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: roleTitle, exact: true })).toBeVisible();
  await team.getByRole('link', { name: /^CC/ }).click();
  await expect(page.getByRole('heading', { name: 'CC｜專案／行政' })).toBeVisible();
  await expect(page.getByRole('heading', { name: personalTitle, exact: true })).toHaveCount(0);
  await expect(page.locator('#column-todo').getByRole('heading', { name: roleTitle, exact: true })).toBeVisible();
  await page.getByLabel(roleTitle + '的工作階段', { exact: true }).selectOption('in_progress');
  await expect.poll(async () => (await db.task.findFirstOrThrow({ where: { title: roleTitle } })).status).toBe('in_progress');
  await expect(page.locator('#column-in_progress').getByRole('heading', { name: roleTitle, exact: true })).toBeVisible();
  await team.getByRole('link', { name: /^佳君/ }).click();
  await expect(page.getByRole('heading', { name: '佳君｜內容與社群' })).toBeVisible();
  await expect(page.getByRole('heading', { name: roleTitle, exact: true })).toHaveCount(0);
  // A successful HTTP response alone does not prove streamed page content loaded.
  for (const [path, heading] of [
    ['/orders', '訂單'], ['/reviews', '待審核'], ['/products', '商品管理'],
    ['/inventory', '庫存總覽'], ['/restock-requests', '補貨申請'],
  ]) {
    await test.step(path, async () => {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      if (path === '/orders') {
        const stages = page.getByRole('navigation', { name: '訂單工作階段' });
        await expect(stages.getByRole('link', { name: /^全部訂單\s*\d+/ })).toBeVisible();
        await expect(stages.getByText('訂單統計暫時無法取得', { exact: false })).toHaveCount(0);
      }
      if (path === '/products') await expect(page.getByRole('link', { name: 'CI測試雞霸', exact: true }).first()).toBeVisible();
      if (path === '/restock-requests') await expect(page.getByText('目前沒有符合條件的申請', { exact: true })).toBeVisible();
      await expect(page.getByText('Application error', { exact: false })).toHaveCount(0);
    });
  }
});

test('merchant service pages expose usable controls without creating business records', async ({ page }) => {
  test.setTimeout(180_000);
  const beforeSales = await db.merchantStockTxn.count({ where: { merchantId, type: 'sale' } });
  const beforeRequests = await db.restockRequest.count({ where: { merchantId } });
  await page.goto('/pos/login');
  await page.getByLabel('帳號', { exact: true }).fill(username);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '店內商品', exact: true })).toBeVisible();
  for (const [path, heading] of [
    ['/pos/stock', '庫存'], ['/pos/refill', '換罐計畫'],
    ['/pos/coupons', '換罐計畫店家折價券核銷'], ['/pos/settle', '對帳'],
  ]) {
    await test.step(path, async () => {
      await page.goto(path);
      if (path === '/pos/coupons') {
        await expect(page.getByRole('heading', { name: '尚未開通換罐計畫店家折價券核銷', exact: true })).toBeVisible();
        // Bind only this synthetic CI merchant; never bypass store resolution.
        await db.store.create({ data: {
          slug: merchantCode.trim().toLowerCase().replace(/-/g, '_'),
          name: merchantName, secretToken: randomUUID(),
        }});
        await page.reload();
      }
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      if (path === '/pos/stock') await expect(page.getByRole('button', { name: /CI測試雞霸/ })).toBeVisible();
      if (path === '/pos/coupons') await expect(page.getByRole('button', { name: '核對折價券', exact: true })).toBeDisabled();
      if (path === '/pos/settle') {
        await page.getByRole('button', { name: '交易流水', exact: true }).click();
        await expect(page.getByText('查看流水、換罐收款與優惠券補貼明細', { exact: true })).toBeVisible();
      }
    });
  }
  await page.goto('/pos/restock');
  await expect(page.getByRole('heading', { name: '寄賣叫貨', exact: true })).toBeVisible();
  // RestockPicker uses a plain list layout; target its uniquely named controls.
  const variant = page.getByRole('combobox', { name: `${restockProductName} 規格`, exact: true });
  await variant.selectOption({ label: '30g' });
  await page.getByRole('button', { name: `${restockProductName} 增加`, exact: true }).click();
  await page.getByRole('button', { name: '確認寄賣叫貨', exact: true }).click();
  await expect(page.getByRole('button', { name: '送出寄賣叫貨單', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '← 返回修改數量', exact: true }).click();
  await expect(variant).toHaveValue(/.+/);
  await page.getByRole('button', { name: `${restockProductName} 減少`, exact: true }).click();
  await expect(page.getByRole('button', { name: '確認寄賣叫貨', exact: true })).toBeDisabled();
  expect(await db.merchantStockTxn.count({ where: { merchantId, type: 'sale' } })).toBe(beforeSales);
  expect(await db.restockRequest.count({ where: { merchantId } })).toBe(beforeRequests);
});

test('merchant can review, return, complete one sale and find/export its record', async ({ page }) => {
  await page.goto('/pos/login');
  await page.getByLabel('帳號', { exact: true }).fill(username);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '店內商品', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^加入 CI測試雞霸/ }).click();
  // Mobile uses a bottom-sheet ticket; desktop displays the ticket directly.
  const mobileTicket = page.getByRole('button', { name: /合計 1 件/ });
  if (await mobileTicket.isVisible()) await mobileTicket.click();
  await page.getByRole('button', { name: '結帳', exact: true }).click();
  await expect(page.getByRole('button', { name: '確認完成', exact: true })).toBeVisible();
  expect(await db.merchantStockTxn.count({ where: { merchantId, type: 'sale' } })).toBe(0);
  await page.getByRole('button', { name: '返回本單', exact: true }).click();
  await expect(page.getByRole('button', { name: '結帳', exact: true })).toBeEnabled();
  await expect(page.getByText('CI測試雞霸', { exact: true }).last()).toBeVisible();
  await page.getByRole('button', { name: '結帳', exact: true }).click();
  await page.getByRole('button', { name: '確認完成', exact: true }).click();
  await expect(page.getByText('已收款', { exact: true }).filter({ visible: true })).toBeVisible();
  const sales = await db.merchantStockTxn.findMany({ where: { merchantId, type: 'sale' } });
  expect(sales).toHaveLength(1);
  expect(sales[0]).toMatchObject({ productId, quantity: -1, unitPrice: 165, commissionAmount: 33, companyRevenue: 132 });
  const stock = await db.merchantStock.findUnique({ where: { merchantId_productId_tierId: { merchantId, productId, tierId: '' } } });
  expect(stock.quantity).toBe(6);
  await page.goto('/pos/records');
  await expect(page.getByRole('heading', { name: '紀錄', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '篩選紀錄', exact: true }).click();
  await page.getByRole('combobox', { name: '紀錄分類', exact: true }).selectOption('sale');
  await expect(page.getByRole('region', { name: '紀錄清單' })).toContainText('CI測試雞霸');
  await page.getByRole('textbox', { name: '搜尋紀錄', exact: true }).fill('不存在的測試品項');
  await expect(page.getByText('沒有符合的資料。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '清除篩選', exact: true }).click();
  await expect(page.getByRole('region', { name: '紀錄清單' })).toContainText('CI測試雞霸');
  const downloadWait = page.waitForEvent('download');
  await page.getByRole('button', { name: '匯出', exact: true }).click();
  const download = await downloadWait;
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const csv = Buffer.concat(chunks).toString('utf8');
  expect(csv).toContain('CI測試雞霸');
  expect(csv).toContain('銷售');
  expect(csv.trim().split('\n')).toHaveLength(2);
});


test('empty merchant catalog remains a failure with a precise code', async ({ page }) => {
  const suffix = randomUUID();
  const emptyMerchant = await db.merchant.create({ data: { merchantId: `CI-EMPTY-${suffix}`, name: 'CI空商品店', commissionRate: 0.2 } });
  const emptyUser = `ci-empty-${suffix}`;
  const emptyPassword = randomUUID();
  await db.merchantUser.create({ data: { merchantId: emptyMerchant.id, username: emptyUser, passwordHash: await bcrypt.hash(emptyPassword, 10), isActive: true } });
  await page.goto('/pos/login');
  await page.getByLabel('帳號', { exact: true }).fill(emptyUser);
  await page.getByLabel('密碼', { exact: true }).fill(emptyPassword);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '店內商品', exact: true })).toBeVisible();
  await expect(page.getByText('這間店還沒有可結帳的寄賣商品。', { exact: true })).toBeVisible();
  await expect(checkPosSearch(page)).rejects.toThrow('POS_CATALOG_EMPTY');
});


for (const orderMode of ['legacy', 'shopify-oms']) {
test(`HQ ${orderMode} dispatch updates its row and stage counts without a manual reload`, async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const suffix = randomUUID();
  const wh = await db.warehouse.upsert({ where: { code: 'WH-MAIN' }, update: {}, create: { code: 'WH-MAIN', name: 'CI HQ' } });
  const product = await db.product.create({ data: {
    productId: suffix, sku: suffix, name: 'CI dispatch count fixture', category: 'freeze_dried', unit: 'g', price: 100, defaultTemperature: 'ambient',
    priceTiers: { create: { weightGrams: 30, unit: 'g', unitQty: 1, price: 100, status: 'active', sku: suffix, shopifySku: suffix } },
    inventoryBalances: { create: { warehouseId: wh.id, quantity: 100, unit: 'g', lastCountedAt: new Date() } },
  }, include: { priceTiers: true } });
  const orderNumber = `CI-DISPATCH-${suffix}`;
  const actor = await db.user.findUniqueOrThrow({ where: { email: hqEmail } });
  const sourceDate = new Date();
  const omsEvidence = orderMode === 'shopify-oms' ? {
    source: 'shopify', externalStore: `${suffix}.myshopify.com`, externalOrderId: BigInt(`0x${suffix.replace(/-/g, '')}`).toString(),
    externalOrderName: orderNumber, omsStatus: 'FULFILLMENT_PENDING', omsIssueFlags: [],
    omsCheckedAt: sourceDate, omsCheckedSourceUpdatedAt: sourceDate, shopifySourceUpdatedAt: sourceDate,
    omsReviewedAt: sourceDate, omsReviewedById: actor.id, shippingMethod: 'home',
    shopifySnapshot: { schemaVersion: 1, order: {
      id: BigInt(`0x${suffix.replace(/-/g, '')}`).toString(), name: orderNumber, currency: 'TWD',
      created_at: sourceDate.toISOString(), updated_at: sourceDate.toISOString(), financial_status: 'paid',
      subtotal_price: '100.00', total_discounts: '0.00', total_price: '100.00',
      total_shipping_price_set: { shop_money: { amount: '0.00' } },
      line_items: [{ sku: suffix, title: product.name, quantity: 1, price: '100.00', requires_shipping: true }],
      shipping_address: { name: 'CI dispatch recipient', phone: '0900000000', address1: 'CI isolated address' },
      shipping_lines: [{ title: '宅配', code: 'HOME' }], note_attributes: [],
    } },
  } : { source: 'manual' };
  const order = await db.order.create({ data: { orderNumber, ...omsEvidence, status: 'confirmed', paymentStatus: 'paid', subtotal: 100, total: 100 } });
  const shipment = await db.shipment.create({ data: {
    shipmentNumber: `CI-SHIP-${suffix}`, type: 'customer_order', status: 'pending', orderId: order.id,
    recipientName: 'CI dispatch recipient', recipientPhone: '0900000000', recipientAddress: 'CI isolated address', carrier: '黑貓',
    items: { create: { productId: product.id, productName: product.name, sku: product.sku, quantity: 1, weightGrams: 30, unit: 'g', variantKey: product.priceTiers[0].id } },
  }});
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(hqEmail);
  await page.getByLabel('密碼', { exact: true }).fill(hqPassword);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今日營運', exact: true })).toBeVisible();
  await page.goto('/shipments?status=pending&type=customer_order');
  const stages = page.getByRole('navigation', { name: '出貨階段', exact: true });
  const pending = stages.getByRole('link', { name: /^待出貨/ }).locator('span').last();
  const shippedLink = stages.getByRole('link', { name: /^已寄出／待確認到貨/ });
  const shipped = shippedLink.locator('span').last();
  await expect(pending).toHaveText(/^\d+$/);
  const pendingBefore = Number(await pending.innerText());
  const shippedBefore = Number(await shipped.innerText());
  const row = testInfo.project.name === 'mobile'
    ? page.locator('.xl\\:hidden').locator('div.cursor-pointer').filter({ hasText: orderNumber })
    : page.getByRole('row').filter({ hasText: orderNumber });
  await expect(row).toBeVisible();
  const statusApi = `**/api/shipments/${shipment.id}/status`;
  if (orderMode === 'shopify-oms') {
    // Real deferred database gate: an actionable status alone cannot prove review.
    await db.order.update({ where: { id: order.id }, data: { omsReviewedAt: null } });
  } else {
    await page.route(statusApi, route => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'CI 審核阻擋測試' }) }));
  }
  await row.getByRole('button', { name: '已寄出', exact: true }).click();
  await expect(row.getByRole('alert')).toContainText(orderMode === 'shopify-oms' ? 'OMS 人工審核' : 'CI 審核阻擋測試');
  await expect(pending).toHaveText(String(pendingBefore));
  expect((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status).toBe('pending');
  expect(await db.inventoryTransaction.count({ where: { reference: `shipment:${shipment.id}`, type: 'sales_out' } })).toBe(0);
  if (orderMode === 'shopify-oms') {
    await page.goto(`/orders/${order.id}`);
    await page.getByRole('button', { name: '重新檢查出貨內容', exact: true }).click();
    await expect(page.getByText('檢查通過，可以確認訂單', { exact: true }).filter({ visible: true }).last()).toBeVisible();
    await page.getByRole('button', { name: '確認既有出貨單', exact: true }).click();
    await expect.poll(async () => Boolean((await db.order.findUniqueOrThrow({ where: { id: order.id } })).omsReviewedAt)).toBe(true);
    const reviewed = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(reviewed.omsReviewedAt).not.toBeNull();
    expect(reviewed.omsReviewedById).toBe(actor.id);
    expect(reviewed.omsStatus).toBe('FULFILLMENT_PENDING');
    expect(await db.shipment.count({ where: { orderId: order.id } })).toBe(1);
    expect(await db.inventoryTransaction.count({ where: { reference: `shipment:${shipment.id}`, type: 'sales_out' } })).toBe(0);
    await page.goto('/shipments?status=pending&type=customer_order');
  } else {
    await page.unroute(statusApi);
  }
  const savedResponse = page.waitForResponse(response => response.url().endsWith(`/api/shipments/${shipment.id}/status`) && response.request().method() === 'POST');
  await row.getByRole('button', { name: '已寄出', exact: true }).click();
  expect((await savedResponse).status()).toBe(200);
  // These assertions retry across the server refresh; never reload to hide a stale-count bug.
  await expect(pending).toHaveText(String(pendingBefore - 1));
  await expect(shipped).toHaveText(String(shippedBefore + 1));
  await expect(row).toHaveCount(0);
  expect((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status).toBe('shipped');
  expect(await db.inventoryTransaction.count({ where: { reference: `shipment:${shipment.id}`, type: 'sales_out' } })).toBe(1);
  await shippedLink.click();
  await expect(page.getByText(orderNumber, { exact: true }).filter({ visible: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(orderNumber, { exact: true }).filter({ visible: true })).toBeVisible();
  expect(await db.inventoryTransaction.count({ where: { reference: `shipment:${shipment.id}`, type: 'sales_out' } })).toBe(1);
});
}


test('HQ scent inventory renders separate balances and immutable reversals on desktop and mobile', async ({ page }) => {
  test.setTimeout(180_000);
  const key=randomUUID();
  const wh=await db.warehouse.upsert({ where:{code:'WH-MAIN'}, update:{}, create:{code:'WH-MAIN',name:'CI主倉'} });
  const product=await db.product.create({data:{
    productId:'CI-WAX-'+key,sku:'CI-WAX-'+key,name:'CI四款香氣 '+key,
    category:'other',productCategory:'STANDARD',status:'draft',unit:'組',price:399,cost:230,
    priceTiers:{create:['牡丹','杜桑','經典迪奧','琥珀與薰衣草'].map((variantName,i)=>({
      variantName,unit:'組',unitQty:1,price:399,cost:230,status:'active',
      inventoryPolicy:'variant',inventoryUnit:'顆',inventoryEnabledAt:new Date(Date.now()-60000),
      variantBalances:{create:{warehouseId:wh.id,quantity:20,unit:'顆'}},
      variantTransactions:{create:{id:randomUUID(),eventKey:'CI-WAX-'+key+'-'+i,
        warehouseId:wh.id,quantity:20,unit:'顆',type:'opening',reference:'CI opening '+key,sourceSnapshot:{quantity:20}}},
    }))},
  },include:{priceTiers:true}});
  await page.goto('/login');
  await page.getByLabel('Email',{exact:true}).fill(hqEmail);
  await page.getByLabel('密碼',{exact:true}).fill(hqPassword);
  await page.getByRole('button',{name:'登入',exact:true}).click();
  await expect(page.getByRole('heading',{name:'今日營運',exact:true})).toBeVisible();
  await page.goto('/products/'+product.id);
  await expect(page.getByRole('heading',{name:product.name,exact:true})).toBeVisible();
  const balanceRow=name=>page.getByRole('row').filter({has:page.getByRole('cell',{name,exact:true})}).filter({has:page.getByRole('cell',{name:'20 顆',exact:true})});
  for(const name of ['牡丹','杜桑','經典迪奧','琥珀與薰衣草']) await expect(balanceRow(name)).toHaveCount(1);
  const peony=product.priceTiers.find(t=>t.variantName==='牡丹');
  const shipment=await db.shipment.create({data:{
    shipmentNumber:'CI-WAX-S-'+key,type:'customer_order',status:'shipped',hqInventoryEligible:true,
    items:{create:{productId:product.id,productName:product.name,sku:product.sku,quantity:1,unit:'組',variantKey:peony.id}},
  }});
  await page.reload();
  await expect(page.getByRole('row').filter({has:page.getByRole('cell',{name:'牡丹',exact:true})}).filter({has:page.getByRole('cell',{name:'19 顆',exact:true})})).toHaveCount(1);
  for(const name of ['杜桑','經典迪奧','琥珀與薰衣草']) await expect(balanceRow(name)).toHaveCount(1);
  await db.shipment.update({where:{id:shipment.id},data:{status:'cancelled'}});
  await page.reload();
  await expect(balanceRow('牡丹')).toHaveCount(1);
  await page.getByText('規格庫存異動紀錄',{exact:true}).click();
  await expect(page.getByRole('cell',{name:'出貨扣帳',exact:true})).toBeVisible();
  await expect(page.getByRole('cell',{name:'取消／退貨回補',exact:true})).toBeVisible();
  expect(await db.productVariantInventoryTransaction.count({where:{tierId:peony.id,type:'return_in'}})).toBe(1);
  expect(await db.inventoryBalance.count({where:{productId:product.id}})).toBe(0);
  await page.goto('/inventory?q='+encodeURIComponent(product.name));
  const overview=page.getByRole('table',{name:'香氣庫存總覽',exact:true});
  await expect(overview).toBeVisible();
  for(const name of ['牡丹','杜桑','經典迪奧','琥珀與薰衣草']) await expect(overview.getByRole('row').filter({has:page.getByRole('cell',{name,exact:true})}).getByRole('cell',{name:'20 顆',exact:true})).toBeVisible();
  await expect(overview.getByRole('button')).toHaveCount(0);
  await page.goto('/products?q='+encodeURIComponent(product.name));
  await expect(page.getByText(/牡丹 20 顆/)).toBeVisible();
});

test('HQ 訂單與出貨直達待出貨，跨來源依下單時間由新到舊', async ({ page }, testInfo) => {
  const key = randomUUID();
  const last = await db.order.aggregate({ _max: { orderedAt: true } });
  const base = Math.max(Date.now(), last._max.orderedAt?.getTime() ?? 0);
  const fields = { status: 'confirmed', fulfillmentStatus: 'pending', subtotal: 100, total: 100 };
  // Insert the older order last so sorting by creation time would fail.
  const newest = await db.order.create({ data: {
    ...fields, orderNumber: 'LINE-' + key, source: 'line', paymentStatus: 'unpaid',
    orderedAt: new Date(base + 120000),
  } });
  const earlier = await db.order.create({ data: {
    ...fields, orderNumber: 'SHOP-' + key, source: 'shopify', paymentStatus: 'paid',
    omsStatus: 'READY', orderedAt: new Date(base + 60000),
  } });

  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(hqEmail);
  await page.getByLabel('密碼', { exact: true }).fill(hqPassword);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今日營運', exact: true })).toBeVisible();
  await page.goto('/orders?work=all&source=shopify&page=2');
  await expect(page.getByRole('heading', { name: '訂單', exact: true })).toBeVisible();
  if (testInfo.project.name === 'mobile') {
    await page.getByRole('button', { name: '開啟選單', exact: true }).click();
  }
  await page.getByRole('navigation', { name: '主要功能' }).getByRole('link', { name: /^訂單與出貨/ }).click();
  await expect(page).toHaveURL(/\/orders\?work=ready$/);
  await expect(page.getByRole('heading', { name: '待出貨訂單' })).toBeVisible();
  const stages = page.getByRole('navigation', { name: '訂單工作階段' });
  const ready = stages.getByRole('link', { name: /^待出貨/ });
  await expect(ready).toHaveAttribute('aria-current', 'page');
  await expect(ready).toBeInViewport({ ratio: 0.95 });
  const rows = page.getByRole('region', { name: '訂單列表' }).getByRole('article');
  await expect(rows.nth(0)).toContainText(newest.orderNumber);
  await expect(rows.nth(0)).toContainText('未付款');
  await expect(rows.nth(1)).toContainText(earlier.orderNumber);
  await stages.getByRole('link', { name: /^全部訂單/ }).click();
  await expect(page).toHaveURL(/\/orders\?work=all$/);
});

 
test('HQ review badges show a new restock, clear only its unread dot, and retain the pending count', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(hqEmail);
  await page.getByLabel('密碼', { exact: true }).fill(hqPassword);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今日營運', exact: true })).toBeVisible();
  const count = async () => {
    const response = await page.request.get('/api/reviews/count');
    expect(response.ok()).toBe(true);
    return (await response.json()).total;
  };
  const before = await count();
  const product = await db.product.findFirstOrThrow({ where: { name: restockProductName }, include: { priceTiers: true } });
  const merchantUser = await db.merchantUser.findUniqueOrThrow({ where: { username } });
  const tier = product.priceTiers.find(t => t.weightGrams === 30);
  expect(tier).toBeTruthy();
  // Safe, disposable CI data only; no real store application is modified.
  const request = await db.restockRequest.create({ data: {
    merchantId, requestedByMerchantUserId: merchantUser.id, requestType: 'SELF_SELECT', status: 'submitted',
    items: { create: { productId: product.id, requestedQuantity: 1, approvedQuantity: 1, weightGrams: 30, variantKey: tier.id } },
  } });
  const badge = page.locator('[data-testid="review-pending-count"]:visible').first();
  try {
    await expect(badge).toContainText(String(before + 1), { timeout: 45_000 });
    await expect(badge).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await page.goto('/reviews');
    const row = page.locator('button[aria-pressed]').filter({ hasText: merchantName });
    await expect(row).toBeVisible();
    await expect(row.getByRole('img', { name: '未讀' })).toBeVisible();
    await expect(row.getByRole('img', { name: '未讀' })).toHaveCSS('background-color', 'rgb(220, 38, 38)');
    await row.click();
    const back = page.getByRole('button', { name: '返回待審核清單' });
    if (await back.isVisible()) await back.click();
    await expect(row.getByRole('img', { name: '未讀' })).toHaveCount(0);
    await expect(row).toContainText('待審核');
    await expect(badge).toContainText(String(before + 1));
    await page.reload();
    await expect(row).toBeVisible();
    await expect(row.getByRole('img', { name: '未讀' })).toHaveCount(0);
    const unchanged = await db.restockRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(unchanged.status).toBe('submitted');
    expect(unchanged.shipmentId).toBeNull();
    expect(await count()).toBe(before + 1);
    await db.restockRequest.update({ where: { id: request.id }, data: { status: 'rejected' } });
    if (before === 0) await expect(badge).toHaveCount(0, { timeout: 45_000 });
    else await expect(badge).toContainText(String(before), { timeout: 45_000 });
  } finally {
    await db.restockRequest.delete({ where: { id: request.id } });
  }
});

test('HQ admin read-only POS preview matches the merchant POS and keeps other stores isolated', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const key = randomUUID();
  const target = await db.merchant.create({ data: {
    merchantId: 'CI-PREVIEW-' + key, name: 'CI唯讀預覽店-' + key, commissionRate: 0.2,
  } });
  const other = await db.merchant.create({ data: {
    merchantId: 'CI-OTHER-' + key, name: 'CI隔離對照店-' + key, commissionRate: 0.2,
  } });
  const targetUsername = 'ci-preview-' + key;
  const targetPassword = randomUUID();
  const targetUser = await db.merchantUser.create({ data: {
    merchantId: target.id, username: targetUsername, passwordHash: await bcrypt.hash(targetPassword, 10), isActive: true,
  } });
  const product = await db.product.create({ data: {
    productId: 'CI-PREV-' + key, sku: 'CI-PREV-' + key, name: 'CI唯讀預覽商品-' + key,
    category: 'freeze_dried', productCategory: 'STANDARD', status: 'active', price: 165, unit: '包', consignmentEnabled: true,
    priceTiers: { create: { weightGrams: 30, unit: 'g', price: 165 } },
  }, include: { priceTiers: true } });
  const tierId = product.priceTiers[0].id;
  await db.merchantStock.createMany({ data: [
    { merchantId: target.id, productId: product.id, tierId, quantity: 0 },
    { merchantId: other.id, productId: product.id, tierId, quantity: 9 },
  ] });
  const request = await db.restockRequest.create({ data: {
    merchantId: target.id, requestedByMerchantUserId: targetUser.id, requestType: 'SELF_SELECT', status: 'rejected',
    items: { create: { productId: product.id, requestedQuantity: 1, approvedQuantity: 1, weightGrams: 30, variantKey: tierId } },
  } });
  const root = 'http://localhost:3000';
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(hqEmail);
  await page.getByLabel('密碼', { exact: true }).fill(hqPassword);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今日營運', exact: true })).toBeVisible();
  await page.goto('/merchants/' + target.id);
  await page.getByRole('link', { name: 'POS 唯讀預覽', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'POS 唯讀預覽', exact: true })).toBeVisible();
  await expect(page.getByText('POS 目前庫存', { exact: true }).locator('..')).toContainText(/0\s*件/);
  await page.getByLabel('搜尋 POS 商品').fill(product.sku);
  const previewCard = page.getByRole('listitem').filter({ hasText: product.name });
  await expect(previewCard).toContainText('已售完');
  await expect(previewCard).toContainText('30g');
  await expect(previewCard).toContainText('0 件');
  await expect(page.getByRole('listitem').filter({ hasText: request.id.slice(0, 8).toUpperCase() })).toContainText('需要調整');
  await expect(page.getByRole('listitem').filter({ hasText: request.id.slice(0, 8).toUpperCase() })).toContainText('HQ：已拒絕');
  for (const name of ['加入補貨單', '確認調整', '新增補貨', '送出補貨單']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  await page.goto('/merchants/' + other.id + '/pos-preview');
  await expect(page.getByText('POS 目前庫存', { exact: true }).locator('..')).toContainText(/9\s*件/);
  await page.getByLabel('搜尋 POS 商品').fill(product.sku);
  await expect(page.getByRole('listitem').filter({ hasText: product.name })).toContainText('9 件');
  await expect(page.getByText(request.id.slice(0, 8).toUpperCase(), { exact: false })).toHaveCount(0);

  const posContext = await browser.newContext({ viewport: page.viewportSize() });
  try {
    const pos = await posContext.newPage();
    await pos.goto(root + '/pos/login');
    await pos.getByLabel('帳號', { exact: true }).fill(targetUsername);
    await pos.getByLabel('密碼', { exact: true }).fill(targetPassword);
    await pos.getByRole('button', { name: '登入', exact: true }).click();
    await expect(pos.getByRole('heading', { name: '店內商品', exact: true })).toBeVisible();
    await pos.goto(root + '/pos/stock');
    await pos.getByPlaceholder('搜尋商品、SKU 或關鍵字').fill(product.sku);
    await expect(pos.getByRole('listitem').filter({ hasText: product.name })).toContainText('庫存 0');
    await pos.goto(root + '/pos/restock/progress');
    await expect(pos.getByText('需要調整', { exact: true })).toBeVisible();
    // POS credentials alone do not authorize any HQ preview.
    await pos.goto(root + '/merchants/' + target.id + '/pos-preview');
    await expect(pos.getByRole('heading', { name: 'POS 唯讀預覽', exact: true })).toHaveCount(0);
    await expect(pos.getByText(product.name, { exact: true })).toHaveCount(0);
  } finally { await posContext.close(); }
  const nonAdminEmail = 'ci-preview-staff-' + key + '@example.invalid';
  const nonAdminPassword = randomUUID();
  await db.user.create({ data: {
    email: nonAdminEmail, name: 'CI非管理員', role: 'cc', passwordHash: await bcrypt.hash(nonAdminPassword, 10),
  } });
  const staffContext = await browser.newContext({ viewport: page.viewportSize() });
  try {
    const staff = await staffContext.newPage();
    await staff.goto(root + '/login');
    await staff.getByLabel('Email', { exact: true }).fill(nonAdminEmail);
    await staff.getByLabel('密碼', { exact: true }).fill(nonAdminPassword);
    await staff.getByRole('button', { name: '登入', exact: true }).click();
    await expect(staff).not.toHaveURL(/\/login(?:\?|$)/);
    await staff.goto(root + '/merchants/' + target.id + '/pos-preview');
    await expect(staff.getByRole('heading', { name: 'POS 唯讀預覽', exact: true })).toHaveCount(0);
    await expect(staff.getByText(product.name, { exact: true })).toHaveCount(0);
  } finally { await staffContext.close(); }
  expect((await db.merchantStock.findMany({ where: { merchantId: { in: [target.id, other.id] }, productId: product.id }, select: { quantity: true }, orderBy: { quantity: 'asc' } })).map(s => s.quantity)).toEqual([0, 9]);
  expect((await db.restockRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe('rejected');
  expect(await db.merchantStockTxn.count({ where: { merchantId: { in: [target.id, other.id] } } })).toBe(0);
});
