import { test, expect } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';

const ciDatabase = 'postgresql://ci:ci@127.0.0.1:5432/ci';
if (process.env.CI !== 'true' || process.env.DATABASE_URL !== ciDatabase || process.env.DIRECT_URL !== ciDatabase) {
  throw new Error('HQ browser acceptance requires the disposable CI database.');
}
const db = new PrismaClient();
test.afterAll(async () => { await db.$disconnect(); });

test('HQ-only adjustment, re-review, audit history, deletion and restoration', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const suffix = `${testInfo.project.name}-${randomUUID()}`;
  const password = randomUUID();
  const email = `hq640-${suffix}@example.invalid`;
  const actor = await db.user.create({ data: { email, name: 'HQ640隔離驗收人員', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const createProduct = (letter, price) => db.product.create({ data: {
    productId: `HQ640-${letter}-${suffix}`, sku: `HQ640-${letter}-${suffix}`, name: `HQ640測試商品${letter}-${suffix}`,
    category: 'toys', productCategory: 'STANDARD', status: 'active', price, unit: '件', defaultTemperature: 'ambient',
    priceTiers: { create: { weightGrams: null, unit: '件', unitQty: 1, price, sku: `HQ640-${letter}-${suffix}`, shopifySku: `HQ640-${letter}-${suffix}`, status: 'active' } },
  }, include: { priceTiers: true } });
  const first = await createProduct('A', 100);
  const second = await createProduct('B', 50);
  const timestamp = new Date().toISOString();
  // Exercise an ordinary order in the disposable CI database. The review inbox excludes test-prefixed names and IDs.
  const source = { schemaVersion: 1, promotionCaptureVersion: 1, order: {
    id: '64020261111', name: `HQ640-${suffix}`, currency: 'TWD', created_at: timestamp, updated_at: timestamp,
    financial_status: 'pending', fulfillment_status: null, subtotal_price: '100.00', total_price: '100.00', total_discounts: '0.00',
    total_shipping_price_set: { shop_money: { amount: '0.00', currency_code: 'TWD' } },
    shipping_address: { name: 'HQ640測試收件人', phone: '0900000000', address1: '隔離測試地址 禁止寄送' },
    shipping_lines: [{ title: '黑貓宅配', code: 'HOME', price: '0.00' }], note_attributes: [],
    line_items: [{ title: first.name, sku: first.sku, quantity: 1, price: '100.00', total_discount: '0.00', requires_shipping: true, properties: [] }],
  } };
  const order = await db.order.create({ data: {
    orderNumber: source.order.name, source: 'shopify', status: 'pending_review',
    paymentStatus: 'unpaid', fulfillmentStatus: 'pending', subtotal: 100, total: 100,
    externalStore: `hq640-${suffix}.myshopify.com`, externalOrderId: suffix, externalOrderName: source.order.name,
    omsStatus: 'NEW', shopifySnapshot: source, shopifySourceUpdatedAt: new Date(timestamp),
    omsIssueFlags: [{ code: 'PHONE_MISSING', severity: 'blocking', message: '請核對收件電話' }],
  } });
  await page.goto(`/login?next=${encodeURIComponent(`/orders/${order.id}`)}`);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await expect(page.locator('#oms-review')).toBeVisible();
  const attention = page.getByRole('region', { name: '待處理提示', exact: true });
  await expect(attention).toBeVisible();
  await attention.getByRole('button', { name: /請核對收件電話/ }).click();
  await expect(page.getByRole('textbox', { name: '收件電話', exact: true })).toBeFocused();
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).omsCheckedAt).toBeNull();
  // The mobile inbox opens one item at a time and can return to its filtered list.
  await page.goto('/reviews');
  await page.getByRole('textbox', { name: '搜尋待審核項目', exact: true }).fill(source.order.name);
  const queue = page.getByRole('complementary', { name: '待審核清單', exact: true });
  const detail = page.getByRole('region', { name: new RegExp(source.order.name) });
  const mobileLayout = page.viewportSize().width <= 1100;
  await expect(queue).toBeVisible();
  if (mobileLayout) await expect(detail).toBeHidden();
  await queue.getByRole('button').filter({ hasText: source.order.name }).click();
  await expect(detail).toBeVisible();
  if (mobileLayout) {
    await expect(queue).toBeHidden();
    await page.getByRole('button', { name: '返回待審核清單', exact: true }).click();
    await expect(queue).toBeVisible();
    await expect(detail).toBeHidden();
    await expect(page.getByRole('textbox', { name: '搜尋待審核項目', exact: true })).toHaveValue(source.order.name);
    await queue.getByRole('button').filter({ hasText: source.order.name }).click();
  }
  await expect(detail.getByRole('button', { name: '通過並移至待出貨', exact: true })).toBeDisabled();
  await expect(detail).toContainText('請先確認付款');
  expect(await db.shipment.count({ where: { orderId: order.id } })).toBe(0);
  await detail.getByRole('button', { name: '不通過', exact: true }).click();
  const rejection = page.getByRole('dialog', { name: '不通過原因', exact: true });
  await rejection.getByLabel('不通過原因', { exact: true }).selectOption('缺貨');
  await rejection.getByRole('button', { name: '確認不通過', exact: true }).click();
  await expect(rejection).toBeHidden();
  await expect(detail).toContainText('不通過原因：缺貨');
  expect(await db.statusAuditLog.count({ where: { entityType: 'oms_review_decision', entityId: order.id } })).toBe(1);
  await detail.getByRole('button', { name: '修改', exact: true }).click();
  await expect(page.getByRole('dialog', { name: new RegExp(source.order.name) })).toBeVisible();
  await expect(page).toHaveURL(/\/reviews$/);
  await page.getByRole('dialog').getByRole('button', { name: '關閉', exact: true }).click();
  await page.goto(`/orders/${order.id}`);
  await expect(page.locator('#oms-review')).toBeVisible();
  const editor = page.getByRole('dialog');
  await page.getByRole('button', { name: '修改商品', exact: true }).first().click();
  await expect(editor).toBeVisible();
  await expect(page.getByRole('link', { name: '新增 HQ 訂單', exact: true })).toHaveCount(0);
  await editor.getByLabel('數量', { exact: true }).fill('2');
  await editor.getByLabel('單價', { exact: true }).fill('80');
  await editor.getByRole('button', { name: '新增商品', exact: true }).click();
  await editor.getByRole('textbox', { name: '搜尋商品名稱或 SKU', exact: true }).fill(second.sku);
  await editor.getByRole('radio').check();
  await editor.getByRole('button', { name: '加入這張訂單', exact: true }).click();
  await editor.getByLabel('HQ 運費', { exact: true }).fill('10');
  await expect(page).toHaveURL(new RegExp(`/orders/${order.id}$`));
  expect(await db.statusAuditLog.count({ where: { entityType: 'hq_order_adjustment', entityId: order.id } })).toBe(0);
  await editor.getByRole('button', { name: '查看修改並送審', exact: true }).click();
  await expect(editor).toContainText('新總額');
  await expect(editor).toContainText('220.00');
  await editor.getByLabel('修改原因', { exact: true }).fill('CI新增商品與調整數量單價');
  await editor.getByRole('button', { name: '儲存並重新送審', exact: true }).click();
  const adjustmentAudit = () => db.statusAuditLog.findFirst({ where: { entityType: 'hq_order_adjustment', entityId: order.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  await expect.poll(async () => JSON.parse((await adjustmentAudit())?.metadataJson ?? '{}').after?.total).toBe('220.00');
  await page.reload();
  await page.getByRole('button', { name: '修改商品', exact: true }).first().click();
  await expect(editor.getByLabel('數量', { exact: true }).first()).toHaveValue('2');
  await expect(editor.getByLabel('數量', { exact: true }).nth(1)).toHaveValue('1');
  const addedRow = editor.locator('div.space-y-2.rounded-lg.border').filter({ hasText: second.name });
  await addedRow.getByRole('button', { name: '移除商品', exact: true }).click();
  await editor.getByLabel('數量', { exact: true }).fill('3');
  await editor.getByRole('button', { name: '查看修改並送審', exact: true }).click();
  await editor.getByLabel('修改原因', { exact: true }).fill('CI移除新增商品並重新送審');
  await editor.getByRole('button', { name: '儲存並重新送審', exact: true }).click();
  await expect.poll(async () => JSON.parse((await adjustmentAudit())?.metadataJson ?? '{}').after?.total).toBe('250.00');
  const audit = await adjustmentAudit();
  const change = JSON.parse(audit.metadataJson);
  expect(audit.actorId).toBe(actor.id);
  expect(change.before.lines).toHaveLength(2);
  expect(change.after.lines).toHaveLength(1);
  expect(change.after.lines[0].quantity).toBe(3);
  await page.goto('/reviews');
  await page.getByRole('textbox', { name: '搜尋待審核項目', exact: true }).fill(source.order.name);
  await expect(queue).toContainText('NT$250');
  await queue.getByRole('button').filter({ hasText: source.order.name }).click();
  await expect(detail).toContainText('HQ 調整後');
  await expect(detail).toContainText('NT$250');
  await expect(detail.getByText('× 3', { exact: true })).toBeVisible();
  await expect(detail).not.toContainText(second.name);
  await page.goto(`/orders/${order.id}`);
  await expect(page.locator('#oms-review')).toBeVisible();
  if (!(await page.getByRole('combobox', { name: '配送方式', exact: true }).isVisible())) {
    await page.locator('#oms-review summary').filter({ hasText: /^收件與配送/ }).click();
  }
  await expect(page.getByRole('combobox', { name: '配送方式', exact: true })).toHaveValue('home');
  await page.getByRole('button', { name: '儲存並檢查', exact: true }).click();
  await expect.poll(async () => Boolean((await db.order.findUniqueOrThrow({ where: { id: order.id } })).omsCheckedAt)).toBe(true);
  await expect(page.getByRole('button', { name: '儲存並檢查', exact: true })).toBeEnabled();
  if (!(await page.getByRole('combobox', { name: '配送方式', exact: true }).isVisible())) {
    await page.locator('#oms-review summary').filter({ hasText: /^收件與配送/ }).click();
  }
  await expect(page.getByRole('combobox', { name: '配送方式', exact: true })).toHaveValue('home');
  await expect(page.getByRole('button', { name: '等待付款', exact: true })).toBeDisabled();
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).omsStatus).toBe('REVIEW');
  expect(await db.shipment.count({ where: { orderId: order.id } })).toBe(0);
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).shopifySnapshot).toEqual(source);
  await page.getByRole('button', { name: '新增商品', exact: true }).first().click();
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('heading', { name: new RegExp('新增商品到') })).toBeVisible();
  await editor.getByRole('button', { name: '關閉', exact: true }).click();
  const history = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^操作紀錄/ }) });
  await history.locator('summary').first().click();
  await expect(history.getByText('原因：CI移除新增商品並重新送審', { exact: true })).toBeVisible();
  await page.locator('#oms-review summary').filter({ hasText: /^更多訂單操作$/ }).click();
  const deletion = page.locator('#oms-review details').filter({ has: page.locator(':scope > summary').filter({ hasText: /^刪除訂單$/ }) });
  await deletion.locator('summary').click();
  await deletion.locator('select[name="reason"]').selectOption('測試訂單');
  await deletion.getByRole('button', { name: '刪除訂單', exact: true }).click();
  await expect.poll(async () => Boolean((await db.order.findUniqueOrThrow({ where: { id: order.id } })).deletedAt)).toBe(true);
  await page.reload();
  await page.locator('summary').filter({ hasText: /^還原訂單$/ }).click();
  await page.getByRole('button', { name: '確認還原', exact: true }).click();
  await expect.poll(async () => (await db.order.findUniqueOrThrow({ where: { id: order.id } })).deletedAt).toBeNull();
  const restored = await db.order.findUniqueOrThrow({ where: { id: order.id } });
  expect(restored.omsStatus).toBe('NEW');
  expect(restored.shopifySnapshot).toEqual(source);
  expect(await db.statusAuditLog.count({ where: { entityType: 'order_deletion', entityId: order.id, actorId: actor.id } })).toBe(2);
  expect(await db.shipment.count({ where: { orderId: order.id } })).toBe(0);
});


for (const entry of ['paid-inbox', 'manual-inbox', 'manual-detail', 'reviewer-paid-inbox']) {
const manualPayment = entry.startsWith('manual-');
const reviewer = entry === 'reviewer-paid-inbox';
const detailPayment = entry === 'manual-detail';
test(`${entry} approval adds one pending shipment`, async ({ page }, testInfo) => {
  const suffix = `quick-${testInfo.project.name}-${randomUUID()}`;
  const password = randomUUID();
  const email = `${suffix}@example.invalid`;
  await db.user.create({ data: { email, name: '一鍵審核驗收', role: reviewer ? 'inventory_reviewer' : 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const product = await db.product.create({ data: { productId: suffix, sku: suffix, name: suffix, category: 'toys', productCategory: 'STANDARD', status: 'active', price: 100, unit: '件', defaultTemperature: 'ambient',
    notes: reviewer ? '[HQ進貨] 箱 2 2 - 件 12' : null,
    priceTiers: { create: { unit: '件', unitQty: 1, price: 100, sku: suffix, shopifySku: suffix, status: 'active' } } } });
  const timestamp = new Date();
  const order = await db.order.create({ data: { orderNumber: suffix, source: 'shopify', status: 'pending_review', paymentStatus: manualPayment ? 'unpaid' : 'paid', fulfillmentStatus: 'pending', subtotal: 100, total: 100, externalStore: `${suffix}.myshopify.com`, externalOrderId: suffix, omsStatus: 'NEW', shopifySourceUpdatedAt: timestamp,
    shopifySnapshot: { schemaVersion: 1, promotionCaptureVersion: 1, order: { id: suffix, name: suffix, currency: 'TWD', updated_at: timestamp.toISOString(), financial_status: manualPayment ? 'pending' : 'paid', subtotal_price: '100.00', total_price: '100.00', total_discounts: '0.00', total_shipping_price_set: { shop_money: { amount: '0.00' } }, shipping_address: { name: '測試', phone: '0900000000', address1: '隔離測試禁止寄送' }, shipping_lines: [{ title: '黑貓宅配' }], line_items: [{ title: product.name, sku: product.sku, quantity: 1, price: '100.00', requires_shipping: true }] } },
  } });
  await page.goto('/login?next=%2Freviews');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await page.getByRole('textbox', { name: '搜尋待審核項目', exact: true }).fill(suffix);
  await page.getByRole('complementary', { name: '待審核清單', exact: true }).getByRole('button').filter({ hasText: suffix }).click();
  if (detailPayment) {
    await page.goto(`/orders/${order.id}`);
    await expect(page.getByRole('button', { name: '確認已收款', exact: true })).toBeVisible();
  }
  if (reviewer) {
    await expect(page.getByRole('group', { name: '確認 HQ 付款狀態', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '通過並移至待出貨', exact: true })).toBeEnabled();
  }
  if (manualPayment) {
    if (!detailPayment) await expect(page.getByRole('button', { name: '通過並移至待出貨', exact: true })).toBeDisabled();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '確認已收款', exact: true }).click();
    if (!detailPayment) await expect(page.getByRole('button', { name: '已付清', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '通過並移至待出貨', exact: true })).toBeEnabled();
    const updated = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(updated.paymentStatus).toBe('paid');
    expect(updated.shopifySnapshot.order.financial_status).toBe('pending');
    const audit = await db.statusAuditLog.findFirst({ where: { entityType: 'hq_order_adjustment', entityId: order.id } });
    expect(JSON.parse(audit.metadataJson).after.financialStatus).toBe('paid');
    expect(audit.actorId).toBeTruthy();
  }
  await page.getByRole('button', { name: '通過並移至待出貨', exact: true }).click();
  await expect.poll(async () => (await db.order.findUniqueOrThrow({ where: { id: order.id } })).omsStatus).toBe('FULFILLMENT_PENDING');
  const shipments = await db.shipment.findMany({ where: { orderId: order.id } });
  expect(shipments).toHaveLength(1);
  expect(shipments[0].status).toBe('pending');
  await page.goto('/reviews');
  const search = page.getByRole('textbox', { name: '搜尋待審核項目', exact: true });
  const emptyInbox = page.getByText('目前沒有待審核訂單', { exact: true });
  await expect(search.or(emptyInbox)).toBeVisible();
  if (await search.isVisible()) {
    await search.fill(suffix);
    await expect(search).toHaveValue(suffix);
    await expect(page.getByText('沒有符合條件的待審核項目。', { exact: true })).toBeVisible();
  } else {
    await expect(emptyInbox).toBeVisible();
    await expect(search).toHaveCount(0);
  }
  await expect(page.getByRole('complementary', { name: '待審核清單', exact: true }).getByRole('button').filter({ hasText: suffix })).toHaveCount(0);
  expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('confirmed');
  await page.goto(`/shipments?status=pending&q=${encodeURIComponent(suffix)}`);
  await expect(page.getByRole('main')).toContainText(suffix);
  const panel = page.locator('summary').filter({ hasText: '採購追蹤' }).locator('..');
  if (reviewer) {
    await expect(panel).toHaveCount(0);
    await page.goto('/inventory/supply?tab=orders');
    const line = page.getByRole('main').locator('li').filter({ hasText: suffix });
    await expect(line.getByRole('link', { name: '查訂貨方式', exact: true })).toBeVisible();
    await expect(line).not.toContainText('成本');
    await line.getByRole('button', { name: '標記待採購', exact: true }).click();
    await expect(line.getByRole('button', { name: '標記已採購', exact: true })).toBeVisible();
    await line.getByRole('link', { name: '查訂貨方式', exact: true }).click();
    await expect(page).toHaveURL(`/inventory/supply?product=${product.id}`);
    const card = page.getByRole('region', { name: '商品貨源' });
    await expect(card).toContainText(suffix);
    await expect(card.getByRole('button', { name: '設定貨源' })).toHaveCount(0);
    await card.getByText('試算叫貨量', { exact: true }).click();
    await card.getByLabel('試算缺口（件）', { exact: true }).fill('25');
    await expect(card).toContainText('最低可訂 4 箱（共 48 件），預計剩餘 23 件');
    expect((await db.product.findUniqueOrThrow({ where: { id: product.id } })).notes).toBe(product.notes);
    expect((await db.shipment.findUniqueOrThrow({ where: { id: shipments[0].id } })).status).toBe('pending');
  }
  if (entry === 'manual-inbox') {
    await page.goto('/inventory/supply?focus=pending');
    const card = page.getByRole('region', { name: '商品貨源' });
    await card.getByRole('searchbox', { name: '搜尋商品貨源' }).fill(suffix);
    await expect(card.locator('li')).toHaveCount(1);
    await expect(card.getByRole('checkbox', { name: /只看待備貨商品/ })).toBeChecked();
    await expect(card.getByText('1 單待備貨', {exact:true})).toBeVisible();
    await card.getByRole('button', { name: '設定貨源' }).click();
    await card.getByLabel('叫貨管道', { exact: true }).selectOption('line');
    await card.getByLabel('供貨方式', { exact: true }).selectOption('direct');
    await card.getByLabel('商品訂購網址或 LINE 連結').fill('https://lin.ee/test');
    await card.getByLabel('訂貨提醒').fill('先確認可寄日期');
    await card.getByRole('button', { name: '儲存設定' }).click();
    await expect(card).toContainText('已儲存');
    await expect(card.getByRole('link', { name: /LINE 聯絡廠商/ })).toHaveAttribute('href', 'https://lin.ee/test');
    await expect(card.getByRole('button', { name: /^LINE 叫貨/ })).toContainText('1');
    await page.reload();
    await card.getByRole('searchbox', { name: '搜尋商品貨源' }).fill(suffix);
    await expect(card.getByRole('link', { name: /LINE 聯絡廠商/ })).toHaveAttribute('href', 'https://lin.ee/test');
    await card.getByRole('button', { name: /^LINE 叫貨/ }).click();
    await card.getByRole('link', { name: '查看待備貨訂單' }).click();
    await expect(page).toHaveURL(`/inventory/supply?tab=orders&product=${product.id}`);
    await expect(page.getByRole('link', { name: '查看全部備貨訂單' })).toBeVisible();
    const line = page.getByRole('main').locator('li').filter({ hasText: suffix });
    await expect(line).toContainText('先確認可寄日期');
    await expect(line).not.toContainText('缺商品直連');
    await expect(line.getByRole('button', { name: '複製叫貨內容' })).toBeEnabled();
    await expect(line).toContainText('廠商直寄');
    await expect(line.getByRole('button', { name: '標記待採購' })).toHaveCount(0);
    await line.getByRole('button', { name: '標記已通知廠商' }).click();
    await expect(line.getByRole('button', { name: '複製叫貨內容' })).toHaveCount(0);
    const dispatched = line.getByRole('button', { name: '標記廠商已寄出' });
    await expect(dispatched).toBeEnabled();
    await expect(line.getByText('儲存中…')).toHaveCount(0);
    await dispatched.click();
    await expect.poll(async () => (await db.statusAuditLog.findMany({
      where: { entityType: 'hq_purchase_progress', metadataJson: { contains: order.id } }, orderBy: { createdAt: 'asc' },
    })).map(row => row.newStatus)).toEqual(['notified', 'dispatched']);
    expect((await db.shipment.findUniqueOrThrow({ where: { id: shipments[0].id } })).status).toBe('pending');
    expect(await db.inventoryBalance.count({ where: { productId: product.id } })).toBe(0);
    await page.goto('/inventory/supply?focus=pending&q=' + encodeURIComponent(suffix));
    await expect(card.getByRole('searchbox', { name: '搜尋商品貨源' })).toHaveValue(suffix);
    await expect(card.locator('li')).toHaveCount(0);
    await card.getByRole('checkbox', { name: /只看待備貨商品/ }).uncheck();
    await expect(card.locator('li')).toHaveCount(1);

    // Purchasing units are independent of this item's sales unit and dispatch route.
    await page.goto(`/products/${product.id}`);
    const settingsTab = page.getByRole('button', { name: '進貨設定', exact: true });
    const settings = page.getByRole('region', { name: '商品進貨設定', exact: true });
    await settingsTab.click();
    await settings.getByLabel('進貨單位', { exact: true }).selectOption('g');
    await settings.getByLabel('最低叫貨量', { exact: true }).fill('1000');
    await settings.getByLabel('每次加訂量', { exact: true }).fill('100');
    await settings.getByLabel('試算缺口（克）', { exact: true }).fill('40');
    await expect(settings).toContainText('960');
    await settings.getByRole('button', { name: '儲存設定', exact: true }).click();
    await expect(settings).toContainText('已儲存');
    await page.reload();
    await settingsTab.click();
    await expect(settings.getByLabel('進貨單位', { exact: true })).toHaveValue('g');
    await expect(settings.getByLabel('最低叫貨量', { exact: true })).toHaveValue('1000');
    await expect(settings.getByLabel('每次加訂量', { exact: true })).toHaveValue('100');
    await expect(settings.getByLabel('供貨方式', { exact: true })).toHaveValue('direct');
    await expect(settings.getByLabel('叫貨管道', { exact: true })).toHaveValue('line');
    await page.goto(`/inventory/supply?product=${product.id}`);
    await expect(card).toContainText(/1,?000\s*克/);
    await expect(card.getByRole('link', { name: /LINE 聯絡廠商/ })).toHaveAttribute('href', 'https://lin.ee/test');

    // Count shortages can be filled in supplier units or converted to whole cases.
    await page.goto(`/products/${product.id}`);
    await settingsTab.click();
    const field = name => settings.getByLabel(name, { exact: true });
    await field('進貨單位').selectOption('瓶');
    await field('最低叫貨量').fill('6');
    await field('每次加訂量').fill('6');
    await field('試算缺口（瓶）').fill('2');
    await expect(settings).toContainText('最低可訂 6 瓶');
    await expect(settings).toContainText('剩餘 4 瓶');
    await field('試算缺口（瓶）').press('Enter');
    await expect(settings.getByRole('button', { name: '儲存設定', exact: true })).toBeEnabled();
    await expect(settings).not.toContainText('已儲存');
    await field('供貨方式').selectOption('stock');
    await expect(field('試算缺口（瓶）')).toHaveValue('');
    await field('供貨方式').selectOption('direct');

    await field('進貨單位').selectOption('箱');
    await field('最低叫貨量').fill('1');
    await field('每次加訂量').fill('1');
    await field('換算單位').selectOption('瓶');
    await field('每箱數量').fill('12');
    await field('試算缺口（瓶）').fill('13');
    await expect(settings).toContainText('最低可訂 2 箱');
    await expect(settings).toContainText('剩餘 11 瓶');
    await settings.getByRole('button', { name: '儲存設定', exact: true }).click();
    await expect(settings).toContainText('已儲存');
    await page.reload();
    await settingsTab.click();
    await expect(field('進貨單位')).toHaveValue('箱');
    await expect(field('換算單位')).toHaveValue('瓶');
    await expect(field('每箱數量')).toHaveValue('12');
    await expect(field('試算缺口（瓶）')).toHaveValue('');

    await page.goto(`/inventory/supply?product=${product.id}`);
    await card.getByText('試算叫貨量', { exact: true }).click();
    await card.getByLabel('試算缺口（瓶）', { exact: true }).fill('13');
    await expect(card).toContainText('最低可訂 2 箱');
    await expect(card).toContainText('剩餘 11 瓶');
    await expect(card.getByRole('link', { name: /LINE 聯絡廠商/ })).toHaveAttribute('href', 'https://lin.ee/test');
    expect(await db.inventoryBalance.count({ where: { productId: product.id } })).toBe(0);
    expect((await db.product.findUniqueOrThrow({ where: { id: product.id } })).unit).toBe('件');
  }
  if (entry === 'paid-inbox') {
    test.setTimeout(150_000);
    const line = panel.locator('li').filter({ hasText: suffix });
    async function reveal() {
      const summary = panel.locator(':scope > summary');
      await expect(summary).toBeVisible();
      if (await panel.getAttribute('open') === null) await summary.click();
      await expect(line).toBeVisible();
    }
    // Procurement is now in the intentional company-wide work view, not the personal Kanban.
    async function visitCompanyProcurement() {
      await page.goto('/dashboard?view=operations');
      const views = page.getByRole('navigation', { name: '任務看板視角' });
      await expect(views.getByRole('link', { name: /^我的工作/ })).toHaveAttribute('aria-current', 'page');
      await views.getByRole('link', { name: /^全公司/ }).click();
      await expect(views.getByRole('link', { name: /^全公司/ })).toHaveAttribute('aria-current', 'page');
      const details = page.locator('#operations-details');
      const summary = details.locator(':scope > summary');
      await expect(summary).toBeVisible();
      if (await details.getAttribute('open') === null) await summary.click();
    }
    await reveal();
    await expect(line).toContainText('缺商品直連');
    await line.getByRole('button', { name: '標記待採購', exact: true }).click();
    await expect(line.getByRole('button', { name: '標記已採購', exact: true })).toBeVisible();
    await visitCompanyProcurement();
    await reveal();
    await line.getByRole('button', { name: '標記已採購', exact: true }).click();
    await expect(line.getByRole('button', { name: '標記已到貨', exact: true })).toBeVisible();
    await page.goto(`/orders/${order.id}`);
    await reveal();
    await line.getByRole('button', { name: '標記已到貨', exact: true }).click();
    await expect.poll(async () => ({
      text: (await line.allTextContents()).join(' '),
      stages: (await db.statusAuditLog.findMany({where: {entityType:'hq_purchase_progress', metadataJson:{contains:order.id}},orderBy:{createdAt:'asc'}})).map(row=>row.newStatus),
    })).toEqual({ text: expect.stringContaining('已到貨'), stages: ['needed','bought','received'] });
    await expect(line.getByText('已到貨', { exact: true })).toBeVisible();
    await visitCompanyProcurement();
    await expect(page.getByRole('heading', { name: '今日工作', exact: true })).toBeVisible();
    await expect(line).toHaveCount(0);
    await page.goto(`/shipments?status=pending&q=${encodeURIComponent(suffix)}`);
    await reveal();
    await expect(line.getByText('已到貨', { exact: true })).toBeVisible();
    expect((await db.shipment.findUniqueOrThrow({ where: { id: shipments[0].id } })).status).toBe('pending');
  }
});

}

test('standalone scent displays the same stock pool as its chicken bundle', async ({ page }, testInfo) => {
  const suffix = `wax-${testInfo.project.name}-${randomUUID()}`;
  const password = randomUUID();
  const email = `${suffix}@example.invalid`;
  const actor = await db.user.create({ data: { email, name: '共用香氣庫存隔離驗收', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const make = (kind, price, cost) => db.product.create({ data: {
    productId: `${suffix}-${kind}`, sku: `${suffix}-${kind}`, name: `${suffix}-${kind}`,
    category: 'other', productCategory: 'STANDARD', status: 'active', price, cost, unit: '顆',
  } });
  const combo = await make('combo',399,230);
  const solo = await make('solo',250,190);
  const source = await db.productPriceTier.create({ data: { productId: combo.id, unit: '組', unitQty: 1, price:399, cost:230,
    variantName:'牡丹', variantKey:'peony', inventoryPolicy:'variant', inventoryUnit:'顆', inventoryEnabledAt:new Date(), } });
  const alias = await db.productPriceTier.create({ data: { productId: solo.id, unit: '顆', unitQty: 1, price:250, cost:190,
    variantName:'牡丹', variantKey:'peony', inventoryPolicy:'variant', inventoryUnit:'顆', inventoryEnabledAt:new Date(), inventorySourceTierId:source.id, } });
  const warehouse = await db.warehouse.upsert({ where: { code:'WH-MAIN' }, update:{}, create:{code:'WH-MAIN',name:'隔離主倉'} });
  await db.productVariantInventoryBalance.create({ data: { tierId:source.id,warehouseId:warehouse.id,quantity:20,unit:'顆' } });
  await page.goto(`/login?next=${encodeURIComponent(`/products/${solo.id}`)}`);
  await page.getByLabel('Email', { exact:true }).fill(email);
  await page.getByLabel('密碼', { exact:true }).fill(password);
  await page.getByRole('button', {name:'登入',exact:true}).click();
  const stock = page.getByRole('row').filter({hasText:'牡丹'}).filter({hasText:'20 顆'});
  await expect(stock).toContainText(`共用 ${combo.name}`);
  await db.productVariantInventoryBalance.update({where:{tierId_warehouseId:{tierId:source.id,warehouseId:warehouse.id}},data:{quantity:19}});
  await page.reload();
  await expect(page.getByRole('row').filter({hasText:'牡丹'}).filter({hasText:'19 顆'})).toBeVisible();
  expect(await db.productVariantInventoryBalance.count({where:{tierId:alias.id}})).toBe(0);
  await page.goto(`/products/${combo.id}`);
  await expect(page.getByRole('row').filter({hasText:'牡丹'}).filter({hasText:'19 顆'})).toBeVisible();
  // Disposable CI fixtures only; the shared pool is intentionally not duplicated.
  expect(actor.role).toBe('admin');
});

test('vendor sheets, combined ordering and partial deliveries stay separate from inventory', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const suffix = `batch-${testInfo.project.name}-${randomUUID()}`;
  const email = `${suffix}@example.invalid`;
  const password = randomUUID();
  await db.user.create({ data: { email, name: '叫貨批次隔離驗收', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const vendor = await db.vendor.create({ data: {
    vendorId: suffix, name: `隔離廠商-${suffix}`, status: 'active', notes: '保留原廠商備註',
  } });
  const product = (name, unit, notes) => db.product.create({ data: {
    vendorId: vendor.id, productId: `${suffix}-${unit}`, sku: `${suffix}-${unit}`, name, unit, notes,
    productCategory: 'STANDARD', category: 'other', status: 'active', price: 100,
  } });
  const jerky = await product('隔離肉乾', 'g', '[HQ供貨] order\n[HQ叫貨] line\n[HQ進貨] g 1000 100 -');
  const rinse = await product('隔離潔牙水', '瓶', '[HQ供貨] stock\n[HQ叫貨] web\n貨源連結：https://example.invalid/rinse\n[HQ進貨] 箱 1 1 - 瓶 12');
  await product('隔離未設定進貨規格', '包', '[HQ供貨] order');

  // Inspect hrefs only. No worksheet is contacted by this test.
  const sheet = gid => `https://docs.google.com/spreadsheets/d/FakeVendorSpreadsheetOnlyForIsolatedTesting/edit#gid=${gid}`;
  await page.goto(`/login?next=${encodeURIComponent('/vendors/' + vendor.id + '#vendor-sheets')}`);
  const field = name => page.getByLabel(name, { exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  await field('Email').fill(email);
  await field('密碼').fill(password);
  await button('登入').click();
  await field('訂貨表連結').fill(sheet(11));
  await field('寄貨明細表連結').fill(sheet(22));
  await button('儲存變更').click();
  await expect.poll(async () => (await db.vendor.findUniqueOrThrow({ where: { id: vendor.id } })).notes)
    .toContain(sheet(22));

  await page.goto('/inventory/supply?tab=vendors');
  await field('搜尋廠商').fill(vendor.name);
  const vendorLink = page.getByRole('link').filter({ hasText: vendor.name });
  for (const text of ['可登記 2 項', '待設定 1 項', 'LINE', '網頁', '訂貨表']) {
    await expect(vendorLink).toContainText(text);
  }
  await vendorLink.click();
  await expect(page).toHaveURL(`/inventory/supply?tab=vendors&vendor=${vendor.id}`);
  await expect(page.getByRole('link', { name: '開啟訂貨表', exact: true })).toHaveAttribute('href', sheet(11));
  await expect(page.getByRole('link', { name: '開啟寄貨明細表', exact: true })).toHaveAttribute('href', sheet(22));
  await expect(page.getByRole('link', { name: '商品訂購頁' })).toHaveAttribute('href', 'https://example.invalid/rinse');
  await expect(page.getByText('在 LINE 搜尋')).toContainText(vendor.name);

  await button('核對進貨規格').click();
  await field('詢問隔離未設定進貨規格').check();
  const inquiry = field('規格詢問內容');
  await expect(inquiry).toHaveJSProperty('readOnly', true);
  await expect(inquiry).not.toHaveValue(/最低|混品/);
  await field('一併詢問最低叫貨量').check();
  for (const phrase of ['隔離未設定進貨規格', '最低叫貨量', '每次加訂量', '不下單']) {
    await expect(inquiry).toHaveValue(new RegExp(phrase));
  }
  await expect(inquiry).not.toHaveValue(/隔離肉乾|隔離潔牙水/);
  await field('一併詢問最低叫貨量').uncheck();
  await expect(inquiry).not.toHaveValue(/最低|混品/);
  await button('設定隔離未設定進貨規格').click();
  await field('進貨單位').selectOption('包');
  await expect(field('最低叫貨量')).toHaveValue('');
  await field('每次加訂 1 包').check();
  await expect(field('每次加訂量')).toHaveValue('1');
  await field('每次加訂 1 包').uncheck();
  await expect(field('每次加訂量')).toHaveValue('');
  await field('最低叫貨量').fill('10');
  await field('每次加訂量').fill('2');
  await button('儲存設定').click();
  await expect(field('隔離未設定進貨規格叫貨量')).toBeVisible();
  await expect(page.getByRole('region', { name: '進貨規格核對' })).toContainText('0 項待核對');
  await expect(field('隔離未設定進貨規格叫貨量')).toHaveValue('');

  await field(jerky.name + '叫貨量').fill('1000');
  await field(rinse.name + '叫貨量').fill('2');
  await expect(page.getByText('不同叫貨管道')).toBeVisible();
  await field('叫貨批號').fill(suffix);
  await expect(button('複製叫貨內容')).toBeEnabled();
  await button('登記已叫貨').click();

  const batch = page.getByRole('region', { name: '叫貨批次 ' + suffix, exact: true });
  const batchField = name => batch.getByLabel(name, { exact: true });
  const batchButton = name => batch.getByRole('button', { name, exact: true });
  await batchButton('登記寄出／實收').click();
  await batchButton('貼上或讀取寄貨單').click();
  const paste = batchField('寄貨單明細');
  const apply = batchButton('帶入本次寄出');
  await paste.fill('品名\t寄出數量\t單位\n隔離肉乾\t1\tkg\n隔離潔牙水\t3\t箱');
  await expect(batch.getByRole('alert')).toContainText('第 3 列');
  await expect(apply).toBeDisabled();
  await expect(batchButton('儲存本次紀錄')).toBeDisabled();
  await paste.fill('品名\t寄出數量\t單位\t寄貨單號\n隔離肉乾\t0.5\tkg\tCI-TRY-01');
  await expect(batch).toContainText('仍待寄 500 克');
  await apply.click();
  await expect(batchField('單據編號')).toHaveValue('CI-TRY-01');
  await expect(batchField(jerky.name + '本次寄出')).toHaveValue('500');
  await expect(batchField(rinse.name + '本次寄出')).toHaveValue('0');
  await expect(batchField(jerky.name + '本次實收')).toHaveValue('');
  await batchButton('移除帶入的明細').click();
  await expect(batchField('單據編號')).toHaveValue('');
  await expect(batchField(jerky.name + '本次寄出')).toHaveValue('');
  // Keep the manual entry path usable, and never replace manually entered counts.
  await batchField('單據編號').fill('CI-SHIP-01');
  await batchField('本次寄貨單連結').fill(sheet(33));
  await batchField(jerky.name + '本次寄出').fill('1000');
  await batchField(rinse.name + '本次寄出').fill('24');
  await expect(batchButton('貼上或讀取寄貨單')).toBeDisabled();
  await batchField(jerky.name + '本次寄出').clear();
  await batchField(rinse.name + '本次寄出').clear();
  await batchButton('貼上或讀取寄貨單').click();
  const csv = 'SKU,數量,單位,寄貨單號,實收,備註\n' + rinse.sku + ',2,箱,CI-SHIP-01,24,IGNORE-ME\n' + jerky.sku + ',1,公斤,CI-SHIP-01,1000,IGNORE-ME';
  await batchField('選擇寄貨單檔案').setInputFiles({ name: 'slip.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(batch).toContainText('2 箱 → 24 瓶');
  await apply.click();
  await expect(batchField(jerky.name + '本次寄出')).toHaveValue('1000');
  await expect(batchField(rinse.name + '本次寄出')).toHaveValue('24');
  await expect(batchField(rinse.name + '本次實收')).toHaveValue('');
  await expect(batchField(jerky.name + '本次寄出')).toHaveJSProperty('readOnly', true);
  expect(await db.statusAuditLog.count({ where: { entityType: 'hq_vendor_batch', entityId: vendor.id } })).toBe(1);
  await batchField(jerky.name + '本次實收').fill('800');
  await batchField(rinse.name + '本次實收').fill('25');
  await expect(batch).toContainText('實收超過已寄出量 1 瓶');
  await batchField(rinse.name + '本次實收').fill('20');
  await expect(batch).toContainText('仍有 4 瓶');
  await batchButton('儲存本次紀錄').click();
  await expect(batch).toContainText('未收 200 克');
  await expect(batch).toContainText('未收 4 瓶');
  await page.reload();
  await expect(batch).toContainText('未收 200 克');
  await expect(batch).toContainText('未收 4 瓶');
  await batch.locator('summary').filter({ hasText: '單據紀錄' }).click();
  await expect(batch.getByText('CI-SHIP-01', { exact: false })).toBeVisible();
  await expect(batch.getByRole('link', { name: '開啟本次寄貨單', exact: true })).toHaveAttribute('href', sheet(33));

  // Receive the balance, without counting the same supplier dispatch twice.
  await batchButton('登記寄出／實收').click();
  await batchField('單據編號').fill('ci-ship-01');
  await batchField(jerky.name + '本次實收').fill('200');
  await batchField(rinse.name + '本次實收').fill('4');
  await batchButton('儲存本次紀錄').click();
  await expect(batch.getByRole('alert')).toContainText('本批已登記這個單號');
  await batchField('單據編號').fill('CI-RECEIVE-02');
  await batchButton('儲存本次紀錄').click();
  const journal = { entityType: 'hq_vendor_batch', entityId: vendor.id };
  await expect.poll(() => db.statusAuditLog.count({ where: journal })).toBe(3);
  expect(await db.statusAuditLog.count({ where: { ...journal, metadataJson: { contains: 'IGNORE-ME' } } })).toBe(0);
  const second = await db.statusAuditLog.findFirstOrThrow({ where: { ...journal, metadataJson: { contains: 'CI-RECEIVE-02' } } });
  expect(second.newStatus).toBe('received');
  expect(JSON.parse(second.metadataJson).lines).toEqual(expect.arrayContaining([
    { productId: jerky.id, shipped: 0, received: 200 }, { productId: rinse.id, shipped: 0, received: 4 },
  ]));
  const savedVendor = await db.vendor.findUniqueOrThrow({ where: { id: vendor.id } });
  expect(savedVendor.notes).toContain('保留原廠商備註');
  expect(savedVendor.notes).toContain(sheet(22));
  expect(savedVendor.notes).not.toContain(sheet(33));
  expect(await db.inventoryBalance.count({ where: { productId: { in: [jerky.id, rinse.id] } } })).toBe(0);
  expect(await db.purchaseOrder.count({ where: { vendorId: vendor.id } })).toBe(0);
});

test('vendor batch receipt confirms only newly counted stock in two deliveries', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const number = `receive-${testInfo.project.name}-${randomUUID()}`;
  const email = `${number}@example.invalid`;
  const password = randomUUID();
  await db.user.create({ data: { email, name: '實收入庫驗收', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const vendor = await db.vendor.create({ data: { vendorId: number, name: `隔離廠商-${number}`, status: 'active' } });
  const warehouse = await db.warehouse.create({ data: { code: number, name: '隔離收貨倉' } });
  const product = await db.product.create({ data: {
    productId: number, sku: number, name: '隔離分批肉乾', unit: 'g', vendorId: vendor.id,
    notes: '[HQ供貨] order\n[HQ叫貨] line\n[HQ進貨] g 1000 100 -',
    category: 'other', productCategory: 'STANDARD', status: 'active', price: 180, cost: 100,
  } });
  const vendorPath = `/inventory/supply?tab=vendors&vendor=${vendor.id}`;
  const button = name => page.getByRole('button', { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const batch = page.getByRole('region', { name: '叫貨批次 ' + number, exact: true });
  const openOrder = batch.getByRole('link', { name: '核對採購入庫', exact: true });
  const ccPath = '/dashboard?view=operations&role=cc';
  const receiving = page.getByRole('region', { name: '叫貨批次收貨進度', exact: true });
  const reminder = receiving.getByRole('link', { includeHidden: true }).filter({ hasText: number });
  const visitWork = async () => {
    await page.goto(ccPath);
    await expect(receiving).toBeVisible();
    const more = receiving.locator('details:not([open]) > summary');
    if (await more.count()) await more.click();
  };
  const confirm = button('確認本次實收並入庫');
  const grams = page.locator('input[name="receivedGrams"][type="number"]');
  const checkStock = async (quantity, entries) => {
    const balance = await db.inventoryBalance.findMany({ where: { productId: product.id },
      select: { quantity: true, warehouseId: true, unit: true } });
    expect(balance).toEqual(quantity ? [{ quantity, warehouseId: warehouse.id, unit: 'g' }] : []);
    expect(await db.inventoryTransaction.count({ where: { productId: product.id } })).toBe(entries);
    expect(await db.purchaseReceipt.count({ where: { vendorId: vendor.id } })).toBe(entries);
  };

  await page.goto('/login?next=' + encodeURIComponent(vendorPath));
  await field('Email').fill(email);
  await field('密碼').fill(password);
  await button('登入').click();
  await expect(page).toHaveURL(vendorPath);
  await expect(field('叫貨批號')).toHaveValue(/^BH-/);
  await field('叫貨批號').fill(number);
  await field(product.name + '叫貨量').fill('1000');
  await button('登記已叫貨').click();

  await button('登記寄出／實收').click();
  await field('單據編號').fill('SHIP-01');
  await field(product.name + '本次寄出').fill('1000');
  await field(product.name + '本次實收').fill('800');
  await button('儲存本次紀錄').click();
  await expect(batch).toContainText('未收 200 克');
  await expect(batch).toContainText('請先核對採購單，確認後才會入庫。');
  await expect(batch).not.toContainText('已入庫 0 克');
  await checkStock(0, 0);
  await visitWork();
  await expect(reminder).toContainText('已點收，核對原批次');
  await expect(reminder).toContainText('待點收');
  await reminder.click();
  await expect(batch).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#' + await batch.getAttribute('id'));

  // The order always covers the full cost and quantity. Confirmation only covers the counted portion.
  await openOrder.click();
  await expect(page).toHaveURL(/\/inventory\/purchase-orders\/new\?/);
  await expect(page.locator('input[name="quantityGrams"]')).toHaveValue('1000');
  await page.locator('select[name="warehouseId"]').selectOption(warehouse.id);
  await page.locator('input[name="rawAmount"]').fill('100.01');
  await button('確認建立採購單').click();
  await expect(page).toHaveURL(/\/inventory\/purchase-orders\/[\w-]+\?created=1$/);
  await expect(grams).toHaveValue('800');
  await expect(grams).toHaveJSProperty('readOnly', true);
  const order = await db.purchaseOrder.findUniqueOrThrow({
    where: { vendorId_supplierDocumentNumber: { vendorId: vendor.id, supplierDocumentNumber: number } },
  });
  const orderPath = '/inventory/purchase-orders/' + order.id;
  expect(new URL(page.url()).pathname).toBe(orderPath);
  expect(order.warehouseId).toBe(warehouse.id);
  expect(await db.purchaseOrder.count({ where: { vendorId: vendor.id } })).toBe(1);
  await checkStock(0, 0);
  await confirm.click();
  await expect(page).toHaveURL(/\/inventory\/purchases\/[\w-]+\?received=1/);
  await checkStock(800, 1);

  await page.goto(orderPath);
  await expect(page.getByRole('heading', { name: '採購單 ' + order.orderNumber, exact: true })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect((await db.purchaseOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('pending_receipt');

  await page.goto(vendorPath);
  await expect(batch).toContainText('已入庫 800 克');
  await expect(openOrder).toHaveCount(0);
  await button('登記寄出／實收').click();
  await field('單據編號').fill('RECEIVE-02');
  await expect(field(product.name + '本次寄出')).toBeDisabled();
  await field(product.name + '本次實收').fill('200');
  await button('儲存本次紀錄').click();
  await expect(batch).toContainText('已收齊');
  await expect(batch).toContainText('待入庫 200 克');
  await visitWork();
  await expect(reminder).toContainText('待入庫');
  await expect(reminder).not.toContainText('待點收');
  await reminder.click();
  await expect(openOrder).toBeVisible();
  expect(await openOrder.evaluate(link => link.getBoundingClientRect().top <
    link.closest('section').querySelector('h4').getBoundingClientRect().top)).toBe(true);
  await openOrder.click();
  await expect(grams).toHaveValue('200');
  await expect(grams).toHaveJSProperty('readOnly', true);
  expect(new URL(page.url()).pathname).toBe(orderPath);
  await checkStock(800, 1);
  await confirm.click();
  await expect(page).toHaveURL(/\/inventory\/purchases\/[\w-]+\?received=1/);
  await checkStock(1000, 2);
  await page.getByRole('link', { name: '回叫貨批次查看入庫進度', exact: true }).click();
  await expect(batch).toContainText('已入庫 1,000 克');
  await expect(openOrder).toHaveCount(0);
  await expect(batch.getByRole('link', { name: '查看採購單', exact: true })).toBeVisible();
  await visitWork();
  await expect(reminder).toHaveCount(0);

  const completed = await db.purchaseOrder.findUniqueOrThrow({ where: { id: order.id },
    include: { receipts: { orderBy: { createdAt: 'asc' }, include: { items: true } } } });
  expect(completed.status).toBe('received');
  expect(await db.purchaseOrder.count({ where: { vendorId: vendor.id } })).toBe(1);
  expect(completed.receipts.map(r => [r.items.map(i => i.quantityGrams), r.totalAmount.toFixed(2)]))
    .toEqual([[[800], '80.00'], [[200], '20.01']]);
});


test('HQ 揀貨明細和實際列印 DOM：限量雙片裝按包、不改動待出貨狀態', async ({ page }, testInfo) => {
  const suffix = `pick-${testInfo.project.name}-${randomUUID()}`;
  const email = `${suffix}@example.invalid`;
  const password = randomUUID();
  await db.user.create({ data: { email, name: '揀貨隔離驗收', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const product = await db.product.create({ data: {
    productId: suffix, sku: suffix, name: '揀貨隔離商品', category: 'toys', productCategory: 'STANDARD', status: 'active', price: 165, unit: 'g', defaultTemperature: 'ambient',
  } });
  const order = await db.order.create({ data: { orderNumber: suffix, source: 'manual', status: 'confirmed', paymentStatus: 'paid', fulfillmentStatus: 'pending', subtotal: 1460, total: 1460, shippingFee: 0, shippingFeeType: 'free' } });
  const items = [
    { productId: product.id, productName: '嚎大大雞霸｜雞肉原味 雙片裝 50g・限量', sku: 'FUR-0562', quantity: 4, weightGrams: 50, unit: 'g' },
    { productId: product.id, productName: '嚎大大雞霸｜牛肉紫薯 雙片裝 50g・限量', sku: 'FUR-0563', quantity: 4, weightGrams: 50, unit: 'g' },
  ];
  const shipment = await db.shipment.create({ data: { shipmentNumber: suffix, type: 'customer_order', status: 'pending', orderId: order.id, carrier: '黑貓', recipientName: suffix, items: { create: items } } });
  const href = `/shipments?status=pending&q=${encodeURIComponent(suffix)}&s=${shipment.id}`;
  await page.goto(`/login?next=${encodeURIComponent(href)}`);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '訂單內容' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText('4 包', { exact: true })).toHaveCount(2);
  await expect(panel.getByText('限量雙片裝', { exact: true })).toHaveCount(2);
  await expect(panel).toContainText('共 8 包');
  await expect(panel).not.toContainText(/共\s*\d+\s*片|\d+\s*片／包|包／\s*\d+\s*片/);
  await panel.getByText('查看列印揀貨單預覽', { exact: true }).click();
  const preview = panel.getByRole('region', { name: '揀貨單內容' });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('備貨合計：8 包');
  await expect(preview).toContainText('FUR-0562');
  await expect(preview).toContainText('FUR-0563');
  await expect(preview).toContainText('買家運費：免運（NT$0）');
  await expect(preview).not.toContainText(/共\s*\d+\s*片|\d+\s*片／包|包／\s*\d+\s*片/);
  const fits = await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 2);
  expect(fits).toBe(true);
  // Preserve the actual rendered workspace and sheet from both browser projects.
  await page.screenshot({ path: testInfo.outputPath('hq-picking-workbench.png'), fullPage: true });
  await preview.screenshot({ path: testInfo.outputPath('hq-picking-preview.png') });
  // Capture the exact PrintRecord portal while its real button invokes window.print.
  // The dialog is intercepted only in disposable CI; Chromium then renders that same
  // captured portal and existing @media print CSS to a PDF, not a second template.
  await page.evaluate(() => { window.print = () => {
    const paper = document.querySelector('#hq-paper');
    window.__hqPrintedText = paper?.textContent;
    window.__hqPrintedHTML = paper?.outerHTML;
  }; });
  await panel.getByRole('button', { name: '列印揀貨單', exact: true }).click();
  const printed = await page.evaluate(() => window.__hqPrintedText);
  for (const value of ['FUR-0562', 'FUR-0563', '限量雙片裝 · 4 包', '備貨合計：8 包', '買家運費：免運（NT$0）']) expect(printed).toContain(value);
  expect(printed).not.toContain('4 g');
  expect(printed).not.toMatch(/共\s*\d+\s*片|\d+\s*片／包|包／\s*\d+\s*片/);
  await page.evaluate(() => {
    if (!window.__hqPrintedHTML || document.querySelector('#hq-paper')) throw new Error('Expected captured and unmounted print portal');
    document.body.insertAdjacentHTML('beforeend', window.__hqPrintedHTML);
  });
  await page.emulateMedia({ media: 'print' });
  try {
    await expect(page.locator('#hq-paper')).toBeVisible();
    const pdf = await page.pdf({ path: testInfo.outputPath('hq-picking-print.pdf'), format: 'A4', printBackground: true });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(1000);
  } finally {
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => document.querySelector('#hq-paper')?.remove());
  }
  const after = await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
  expect(after.status).toBe('pending');
  expect(after.shippedAt).toBeNull();
  expect(await db.shipment.count({ where: { orderId: order.id } })).toBe(1);
});

test('HQ 手動開單保存已選規格 SKU 至訂單與唯一待出貨單，舊規格仍相容', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const suffix = `sku-pick-${testInfo.project.name}-${randomUUID()}`;
  const email = `${suffix}@example.invalid`;
  const password = randomUUID();
  await db.user.create({ data: { email, name: 'SKU 隔離驗收', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const customer = await db.customer.create({ data: {
    customerId: suffix, name: suffix, phone: '0900000000', address: '隔離測試地址 禁止寄送',
  } });
  const createProduct = (letter, price, tierSku) => db.product.create({ data: {
    productId: `${suffix}-${letter}`, sku: `${suffix}-master-${letter}`,
    name: `${suffix}-商品-${letter}`, category: 'toys', productCategory: 'STANDARD',
    status: 'active', price, unit: 'g', defaultTemperature: 'ambient',
    priceTiers: { create: { weightGrams: 50, unit: 'g', price, sku: tierSku, status: 'active' } },
  }, include: { priceTiers: true } });
  const variant = await createProduct('A', 165, `${suffix}-variant-A`);
  const legacy = await createProduct('B', 200, null);
  await page.goto('/login?next=%2Forders%2Fnew');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await page.getByRole('button', { name: '客戶訂單 一般消費者下單' }).click();
  await page.getByRole('button', { name: '社群', exact: true }).click();
  await page.getByRole('combobox', { name: '搜尋姓名、編號或電話…' }).fill(suffix);
  await page.getByRole('option', { name: new RegExp(suffix) }).click();
  for (const product of [variant, legacy]) {
    const search = page.getByRole('textbox', { name: '搜尋商品名稱或 SKU' });
    await search.fill(product.name);
    await page.locator('article').filter({ has: page.getByRole('heading', { name: product.name, exact: true }) })
      .getByRole('button', { name: '加入', exact: true }).click();
    await page.locator('tr').filter({ hasText: product.name }).getByRole('spinbutton', { name: '數量' }).fill('4');
  }
  // Mobile uses its fixed bottom review CTA; the desktop summary is CSS-hidden.
  // Exercise the real responsive action and keep every persistence assertion below.
  const reviewButton = page.getByRole('button', {
    name: testInfo.project.name === 'mobile' ? '查看訂單' : '確認訂單內容',
    exact: true,
  });
  await expect(reviewButton).toBeVisible();
  await expect(reviewButton).toBeEnabled();
  await reviewButton.click();
  await expect(page.locator('#order-review')).toBeVisible();
  await page.getByRole('button', { name: '包郵', exact: true }).click();
  await page.getByRole('button', { name: '已付款', exact: true }).click();
  await page.getByRole('button', { name: /宅配 · 黑貓/ }).click();
  await page.locator('input[name="recipientName"]').fill(suffix);
  await page.locator('input[name="recipientPhone"]').fill('0900000000');
  await page.locator('textarea[name="shippingAddress"]').fill('隔離測試地址 禁止寄送');
  await page.locator('textarea[name="note"]').fill(suffix);
  await page.getByRole('button', { name: '建立訂單', exact: true }).click();
  await expect.poll(async () => db.order.count({ where: { customerId: customer.id, note: suffix } })).toBe(1);
  const order = await db.order.findFirstOrThrow({ where: { customerId: customer.id, note: suffix }, include: { items: true } });
  const shipment = await db.shipment.findFirstOrThrow({ where: { orderId: order.id }, include: { items: true } });
  const expected = [
    { productId: variant.id, sku: variant.priceTiers[0].sku, variantKey: variant.priceTiers[0].id, quantity: 4, weightGrams: 50 },
    { productId: legacy.id, sku: legacy.sku, variantKey: legacy.priceTiers[0].id, quantity: 4, weightGrams: 50 },
  ];
  const pickingFields = (items) => items.map(({ productId, sku, variantKey, quantity, weightGrams }) =>
    ({ productId, sku, variantKey, quantity, weightGrams })).sort((a, b) => a.productId.localeCompare(b.productId));
  const sortedExpected = expected.sort((a, b) => a.productId.localeCompare(b.productId));
  expect(pickingFields(order.items)).toEqual(sortedExpected);
  expect(pickingFields(shipment.items)).toEqual(sortedExpected);
  expect(order.shippingFee).toBe(0);
  expect(order.paymentStatus).toBe('paid');
  expect(shipment.status).toBe('pending');
  expect(shipment.shippedAt).toBeNull();
  expect(await db.shipment.count({ where: { orderId: order.id } })).toBe(1);
});

test('HQ LINE 贈品在出貨側欄、預覽與列印依實際克數備貨，保留原始資料', async ({ page }, testInfo) => {
  const suffix = `gift-pick-${testInfo.project.name}-${randomUUID()}`;
  const email = `${suffix}@example.invalid`;
  const password = randomUUID();
  await db.user.create({ data: { email, name: '贈品隔離驗收', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const product = await db.product.create({ data: {
    productId: suffix, sku: suffix, name: '贈品隔離商品', category: 'toys', productCategory: 'STANDARD',
    status: 'active', price: 165, unit: 'g', defaultTemperature: 'ambient',
    priceTiers: { create: { weightGrams: 50, unit: 'g', price: 165, sku: suffix + '-tier', status: 'active' } },
  }, include: { priceTiers: true } });
  const original = { productId: product.id, variantKey: product.priceTiers[0].id, sku: 'CK-05',
    productName: '原味雞霸', weightGrams: 50, quantity: 1, unit: 'g' };
  const lines = [
    original,
    { ...original, sku: 'SAMPLE-15', productName: '分裝試吃', weightGrams: 15 },
    { ...original, unit: '包' },
  ];
  const order = await db.order.create({ data: {
    orderNumber: suffix, source: 'line', status: 'confirmed', paymentStatus: 'unpaid',
    fulfillmentStatus: 'pending', subtotal: 165, total: 165, shippingFee: 0, shippingFeeType: 'prepaid',
    items: { create: lines.map(line => ({
      ...line, isGift: line.unit === 'g', unitPrice: line.unit === 'g' ? 0 : 165, subtotal: line.unit === 'g' ? 0 : 165,
    })) },
  } });
  const shipment = await db.shipment.create({ data: {
    shipmentNumber: suffix, type: 'customer_order', status: 'pending', orderId: order.id,
    carrier: '7-11', recipientName: suffix, items: { create: lines },
  }, include: { items: { orderBy: { id: 'asc' } } } });
  const href = `/shipments?status=pending&q=${encodeURIComponent(suffix)}&s=${shipment.id}`;
  await page.goto(`/login?next=${encodeURIComponent(href)}`);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '訂單內容' });
  const rows = panel.getByRole('listitem');
  const chicken = rows.filter({ hasText: '50g × 1 包' });
  await expect(chicken).toHaveCount(1);
  await expect(chicken).toContainText('CK-05');
  await expect(chicken).toContainText('贈品');
  await expect(rows.filter({ hasText: 'SAMPLE-15' })).toContainText('15g × 1 包');
  await expect(rows.filter({ hasText: 'CK-05' }).filter({ hasNotText: '贈品' })).toHaveCount(1);
  await expect(panel).not.toContainText(/\b1\s+g\b/);
  expect(await chicken.evaluate(el => el.scrollWidth <= el.clientWidth + 2)).toBe(true);
  await chicken.screenshot({ path: testInfo.outputPath('hq-picking-gift.png') });
  await panel.getByText('查看列印揀貨單預覽', { exact: true }).click();
  const preview = panel.getByRole('region', { name: '揀貨單內容' });
  for (const value of ['50g × 1 包', '15g × 1 包', '贈品']) await expect(preview).toContainText(value);
  await page.evaluate(() => { window.print = () => {
    window.__hqPrintedText = document.querySelector('#hq-paper')?.textContent;
  }; });
  await panel.getByRole('button', { name: '列印揀貨單', exact: true }).click();
  const printed = await page.evaluate(() => window.__hqPrintedText);
  for (const value of ['50g × 1 包', '15g × 1 包', '贈品']) expect(printed).toContain(value);
  expect(printed).not.toMatch(/\b1\s+g\b/);
  const after = await db.shipment.findUniqueOrThrow({ where: { id: shipment.id }, include: { items: { orderBy: { id: 'asc' } } } });
  expect(after.items).toEqual(shipment.items);
  expect(after.status).toBe('pending');
  expect(after.shippedAt).toBeNull();
  expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
    paymentStatus: 'unpaid', shippingFeeType: 'prepaid', shippingFee: 0, total: 165,
  });
  await page.goto(`/shipments/${shipment.id}`);
  await expect(page.getByText('下一步', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: '廠商直寄待分流' })).toHaveCount(0);
  await page.goto(`/orders/${order.id}`);
  await expect(page.getByRole('link', { name: '複製訂單', exact: true })).toBeVisible();
  await page.getByRole('link', { name: '複製訂單', exact: true }).click();
  await expect(page.getByRole('heading', { name: '複製訂單', exact: true })).toBeVisible();
});

test('HQ 廠商直寄既有混單停止揀貨預覽、列印與全單出貨操作', async ({ page }, testInfo) => {
  const suffix = `catshome-hold-${testInfo.project.name}-${randomUUID()}`;
  const email = `${suffix}@example.invalid`, password = randomUUID();
  await db.user.create({ data: { email, name: '直寄隔離驗收', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const product = await db.product.create({ data: {
    productId: suffix, sku: suffix, name: '直寄隔離商品', category: 'toys', productCategory: 'STANDARD',
    status: 'active', price: 599, unit: '組', defaultTemperature: 'ambient',
  } });
  const stamp = new Date();
  const shopifySnapshot = { schemaVersion: 1, order: {
    id: '68622234321273', name: suffix, financial_status: 'paid', updated_at: stamp.toISOString(),
    shipping_address: { name: suffix, phone: '0900000000', address1: '隔離測試地址 禁止寄送' },
    shipping_lines: [{ title: '廠商直寄宅配' }, { title: '黑貓冷凍宅配' }],
    line_items: [{ id: '101', variant_id: '68622234321273', title: '直寄隔離商品', quantity: 1, requires_shipping: true },
      { id: '102', variant_id: '123456789', title: '一般隔離商品', quantity: 1, requires_shipping: true }],
  } };
  const order = await db.order.create({ data: {
    orderNumber: suffix, source: 'shopify', status: 'confirmed', paymentStatus: 'paid',
    fulfillmentStatus: 'pending', subtotal: 599, total: 599, shippingFee: 0, shippingFeeType: 'free',
    externalStore: `${suffix}.myshopify.com`, externalOrderId: suffix, externalOrderName: suffix,
    omsStatus: 'FULFILLMENT_PENDING', shopifySnapshot, shopifySourceUpdatedAt: stamp,
  } });
  const shipment = await db.shipment.create({ data: {
    shipmentNumber: suffix, type: 'customer_order', status: 'pending', orderId: order.id,
    carrier: '黑貓', recipientName: suffix,
    items: { create: [{ productId: product.id, productName: product.name, sku: product.sku, quantity: 1, unit: '組' }] },
  } });
  const href = `/shipments?status=pending&q=${encodeURIComponent(suffix)}&s=${shipment.id}`;
  await page.goto(`/login?next=${encodeURIComponent(href)}`);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '訂單內容' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('alert').filter({ hasText: '廠商直寄待分流' })).toContainText('不得列印揀貨單或變更狀態');
  await expect(panel.getByRole('button', { name: '列印揀貨單', exact: true })).toHaveCount(0);
  await expect(panel.getByText('查看列印揀貨單預覽', { exact: true })).toHaveCount(0);
  await expect(page.getByText('廠商直寄待分流：停止揀貨及全單出貨操作', { exact: true }).first()).toBeAttached();
  await page.goto(`/shipments/${shipment.id}`);
  await expect(page.getByRole('alert').filter({ hasText: '廠商直寄待分流' })).toContainText('不得列印揀貨單或變更狀態');
  await expect(page.getByText('下一步', { exact: true })).toHaveCount(0);
  await page.goto(`/orders/${order.id}`);
  const review = page.getByRole('region', { name: '廠商直寄來源品項核對' });
  await expect(review).toBeVisible();
  await expect(review.locator('li').filter({ hasText: '貓的娘家｜3包（6L×3） × 1' })).toBeVisible();
  await expect(review.locator('li').filter({ hasText: '一般隔離商品 × 1' })).toBeVisible();
  await expect(review).not.toContainText('隔離測試地址');
  await expect(review.getByRole('button')).toHaveCount(0);
  // Default CI/production-like startup must not expose the isolated runtime probe.
  await expect(page.getByRole('button', { name: '唯讀核對履約群組', exact: true })).toHaveCount(0);
  expect(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 2)).toBeTruthy();
  await expect(page.getByRole('button', { name: '核對並補齊漏掉的出貨品項' })).toHaveCount(0);
  await expect(page.locator('#oms-shipping')).toContainText('既有出貨單僅供歷程核對');
  await expect(page.locator('#system-history')).not.toHaveAttribute('open', '');
  const persisted = await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
  expect(persisted.status).toBe('pending');
  expect(persisted.shippedAt).toBeNull();
  const persistedOrder = await db.order.findUniqueOrThrow({ where: { id: order.id } });
  expect(persistedOrder.omsStatus).toBe('FULFILLMENT_PENDING');
  expect(persistedOrder.fulfillmentStatus).toBe('pending');

  // Older Shopify imports may not yet have OMS enrollment. They must neither
  // present valid-looking local order controls nor allow a direct copy URL.
  const legacyExternalId = `${Date.now()}${testInfo.project.name === 'mobile' ? '2' : '1'}`;
  const legacy = await db.order.create({ data: {
    orderNumber: `${suffix}-legacy`, source: 'shopify', status: 'pending_review', paymentStatus: 'paid',
    fulfillmentStatus: 'pending', subtotal: 599, total: 599, shippingFee: 0, shippingFeeType: 'free',
    externalStore: `${suffix}.myshopify.com`, externalOrderId: legacyExternalId,
    shopifySnapshot: { ...shopifySnapshot, order: { ...shopifySnapshot.order, id: legacyExternalId } },
    shopifySourceUpdatedAt: stamp,
    items: { create: [{ productId: product.id, productName: product.name, sku: product.sku, quantity: 1, unit: '組', unitPrice: 599, subtotal: 599 }] },
  } });
  await page.goto(`/orders/${legacy.id}`);
  const legacyReview = page.getByRole('region', { name: '廠商直寄來源品項核對' });
  await expect(legacyReview).toBeVisible();
  await expect(legacyReview).toContainText('非揀貨單');
  await expect(page.getByRole('button', { name: '唯讀核對履約群組', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '複製訂單', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '修改訂單', exact: true })).toHaveCount(0);
  await expect(page.getByText('審核通過並建立出貨單', { exact: true })).toHaveCount(0);
  const copyUrl = `/orders/new?copyFrom=${encodeURIComponent(legacy.id)}`;
  const copyResponse = await page.goto(copyUrl);
  // Next may stream the notFound view with HTTP 200; require its visible
  // not-found message in that case, never accept a 500 or a copy form.
  if (copyResponse?.status() !== 404) {
    expect(copyResponse?.status()).toBe(200);
    await expect(page.getByText('This page could not be found.', { exact: true })).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: '複製訂單', exact: true })).toHaveCount(0);
  expect(await db.order.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({ status: 'pending_review', fulfillmentStatus: 'pending', paymentStatus: 'paid' });
  expect(await db.shipment.count({ where: { orderId: legacy.id } })).toBe(0);
});

test('HQ 手動混單含貓的娘家時不得建立一般訂單或主倉出貨單', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const suffix = `catshome-manual-${testInfo.project.name}-${randomUUID()}`;
  const email = `${suffix}@example.invalid`, password = randomUUID();
  await db.user.create({ data: { email, name: '直寄手動開單隔離驗收', role: 'admin', passwordHash: await bcrypt.hash(password, 10) } });
  const customer = await db.customer.create({ data: {
    customerId: suffix, name: suffix, phone: '0900000000', address: '隔離測試地址 禁止寄送',
  } });
  // Fixed identity is deliberately the exact mapped HQ product. The shared CI
  // record is safe to upsert without changing a pre-existing fixture.
  const direct = await db.product.upsert({
    where: { id: '3dfdef78-57e2-4753-9fb4-645393800c2d' }, update: {},
    create: { id: '3dfdef78-57e2-4753-9fb4-645393800c2d', productId: 'CI-CATSHOME-DIRECT', sku: 'CI-CATSHOME-DIRECT',
      name: '貓的娘家隔離直寄商品', category: 'accessories', productCategory: 'STANDARD', status: 'active', price: 599, unit: '組', defaultTemperature: 'ambient',
      priceTiers: { create: [
        { price: 599, sku: 'CI-CATSHOME-3', unit: '組', variantKey: 'CI-CATSHOME-3', variantName: '3包', shopifyVariantId: '68622234321273', status: 'active' },
        { price: 999, sku: 'CI-CATSHOME-6', unit: '組', variantKey: 'CI-CATSHOME-6', variantName: '6包', shopifyVariantId: '68622234354041', status: 'active' },
      ] } },
    include: { priceTiers: true },
  });
  expect(direct.priceTiers.map(tier => tier.shopifyVariantId).sort()).toEqual(['68622234321273', '68622234354041']);
  const local = await db.product.create({ data: {
    productId: suffix, sku: suffix, name: `${suffix}-一般商品`, category: 'toys', productCategory: 'STANDARD',
    status: 'active', price: 200, unit: '件', defaultTemperature: 'ambient',
  } });
  await page.goto('/login?next=%2Forders%2Fnew');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '登入', exact: true }).click();
  await page.getByRole('button', { name: '客戶訂單 一般消費者下單' }).click();
  await page.getByRole('button', { name: '社群', exact: true }).click();
  await page.getByRole('combobox', { name: '搜尋姓名、編號或電話…' }).fill(suffix);
  await page.getByRole('option', { name: new RegExp(suffix) }).click();
  const search = page.getByRole('textbox', { name: '搜尋商品名稱或 SKU' });
  await search.fill(local.name);
  await page.locator('article').filter({ has: page.getByRole('heading', { name: local.name, exact: true }) })
    .getByRole('button', { name: '加入', exact: true }).click();
  for (const price of ['599', '999']) {
    await search.fill(direct.name);
    const card = page.locator('article').filter({ has: page.getByRole('heading', { name: direct.name, exact: true }) });
    await card.getByRole('button', { name: '選規格', exact: true }).click();
    await card.getByRole('button', { name: new RegExp(price) }).click();
  }
  await expect(page.locator('tr').filter({ hasText: direct.name })).toHaveCount(2);
  const reviewButton = page.getByRole('button', {
    name: testInfo.project.name === 'mobile' ? '查看訂單' : '確認訂單內容', exact: true,
  });
  await reviewButton.click();
  await expect(page.locator('#order-review')).toBeVisible();
  await page.getByRole('button', { name: '包郵', exact: true }).click();
  await page.getByRole('button', { name: '已付款', exact: true }).click();
  await page.getByRole('button', { name: /宅配 · 黑貓/ }).click();
  await page.locator('input[name="recipientName"]').fill(suffix);
  await page.locator('input[name="recipientPhone"]').fill('0900000000');
  await page.locator('textarea[name="shippingAddress"]').fill('隔離測試地址 禁止寄送');
  await page.locator('textarea[name="note"]').fill(suffix);
  await page.getByRole('button', { name: '建立訂單', exact: true }).click();
  await expect(page.getByText('此商品由貓的娘家廠商直寄，請引導顧客至官網結帳；不可建立 HQ 一般出貨單。', { exact: true })).toBeVisible();
  expect(await db.order.count({ where: { customerId: customer.id } })).toBe(0);
  expect(await db.shipment.count({ where: { customerId: customer.id } })).toBe(0);
});

test('Catshome CI-only synthetic shipment journal persists each group, rejects replay and leaves ordinary order unchanged', async ({page},testInfo)=>{
  const suffix=`${testInfo.project.name}-${randomUUID()}`;
  const password=randomUUID(), email=`catshome-fixture-${suffix}@example.invalid`;
  const actor=await db.user.create({data:{email,name:'貓砂合成驗收管理員',role:'admin',passwordHash:await bcrypt.hash(password,10)}});
  const ordinary=await db.order.create({data:{orderNumber:`CI-CATSHOME-SENTINEL-${suffix}`,source:'manual',subtotal:100,total:100,status:'confirmed',paymentStatus:'paid',fulfillmentStatus:'pending'}});
  const path='/orders/catshome-fixture';
  const entityType='catshome_ci_group_status';
  const entityId=group=>`synthetic-v1:${actor.id}:${group}`;
  const vendor='vendor-direct', local='local-warehouse';
  const count=group=>db.statusAuditLog.count({where:{entityType,entityId:entityId(group)}});
  await page.goto(`/login?next=${encodeURIComponent(path)}`);
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('密碼',{exact:true}).fill(password);
  await page.getByRole('button',{name:'登入',exact:true}).click();
  await expect(page.getByRole('heading',{name:'貓砂混單｜CI 合成貨件狀態驗收',exact:true})).toBeVisible();
  await expect(page.getByTestId(vendor+'-status')).toHaveText('待處理');
  await expect(page.getByTestId(local+'-status')).toHaveText('待處理');
  const older=await page.context().newPage();
  try {
    await older.goto(path);
    await expect(older.getByTestId(local+'-status')).toHaveText('待處理');
    // Both tabs carry revision 0. Simultaneous submissions may race in the
    // database, but exactly one is permitted to append.
    await Promise.all([page,older].map(tab=>tab.getByRole('button',{name:'記錄：已記錄本地備貨',exact:true}).click()));
    const outcome=/^(合成貨件狀態已個別記錄。|版本已變更或狀態無法前進，未新增記錄。)$/;
    await Promise.all([page,older].map(tab=>expect(tab.getByText(outcome)).toBeVisible()));
    const outcomes=await Promise.all([page,older].map(tab=>tab.getByText(outcome).innerText()));
    expect(outcomes.sort()).toEqual(['合成貨件狀態已個別記錄。','版本已變更或狀態無法前進，未新增記錄。'].sort());
    expect(await count(local)).toBe(1);
  } finally { await older.close(); }
  await page.goto(path);
  await expect(page.getByTestId(local+'-status')).toHaveText('已記錄本地備貨');
  await expect(page.getByTestId(vendor+'-status')).toHaveText('待處理');
  await page.getByRole('region',{name:'合成本地貨件',exact:true}).getByRole('button',{name:'記錄：已記錄模擬寄出',exact:true}).click();
  await expect(page.getByTestId(local+'-status')).toHaveText('已記錄模擬寄出');
  await expect(page.getByTestId(vendor+'-status')).toHaveText('待處理');
  await page.reload();
  await expect(page.getByTestId(local+'-status')).toHaveText('已記錄模擬寄出');
  await page.getByRole('button',{name:'記錄：已記錄廠商確認',exact:true}).click();
  await expect(page.getByTestId(vendor+'-status')).toHaveText('已記錄廠商確認');
  await expect(page.getByTestId(local+'-status')).toHaveText('已記錄模擬寄出');
  await page.reload();
  await expect(page.getByTestId(vendor+'-status')).toHaveText('已記錄廠商確認');
  expect(await count(vendor)).toBe(1);
  expect(await count(local)).toBe(2);
  const persisted=await db.statusAuditLog.findMany({where:{entityType,entityId:{in:[entityId(vendor),entityId(local)]}}});
  expect(persisted.every(row=>row.actorId===actor.id)).toBeTruthy();
  expect(persisted.filter(row=>row.entityId===entityId(local)).map(row=>row.newStatus).sort()).toEqual(['DISPATCH_RECORDED','LOCAL_READY']);
  const after=await db.order.findUnique({where:{id:ordinary.id}});
  expect(after.status).toBe(ordinary.status);
  expect(after.fulfillmentStatus).toBe(ordinary.fulfillmentStatus);
  expect(after.updatedAt.toISOString()).toBe(ordinary.updatedAt.toISOString());
  expect(await db.shipment.count({where:{orderId:ordinary.id}})).toBe(0);
  const evidence=page.getByRole('region',{name:'貓砂混單隔離操作驗收',exact:true});
  await expect(evidence.getByRole('heading',{name:'貓砂混單｜CI 合成貨件狀態驗收',exact:true})).toBeVisible();
  await expect(evidence.getByTestId(vendor+'-status')).toHaveText('已記錄廠商確認');
  await expect(evidence.getByTestId(local+'-status')).toHaveText('已記錄模擬寄出');
  expect(await evidence.evaluate(el=>el.scrollWidth<=el.clientWidth+2)).toBeTruthy();
  // Capture the verified state region, not the global loading skeleton that
  // can briefly replace the full page during a Next.js route transition.
  await evidence.screenshot({path:testInfo.outputPath('hq-catshome-synthetic-status.png'),animations:'disabled',scale:'css'});
  await expect(evidence.getByTestId(vendor+'-status')).toHaveText('已記錄廠商確認');
  await expect(evidence.getByTestId(local+'-status')).toHaveText('已記錄模擬寄出');
});
