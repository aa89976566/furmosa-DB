import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

describe('出貨工作區介面', () => {
  it('點擊出貨時預設先開啟待出貨', () => {
    const page = readFileSync('app/(main)/shipments/page.tsx', 'utf8');
    const nav = readFileSync('lib/nav.ts', 'utf8');

    assert.match(page, /new URLSearchParams\(\{ status: 'pending' \}\)/);
    assert.match(page, /redirect\(`\/shipments\?\$\{params\.toString\(\)\}`\)/);
    assert.match(nav, /href: '\/shipments\?status=pending'/);
  });

  it('使用精簡工作列，不再顯示大標題與統計卡', () => {
    const page = readFileSync('app/(main)/shipments/page.tsx', 'utf8');
    const body = readFileSync('app/(main)/shipments/shipments-queue-body.tsx', 'utf8');

    assert.doesNotMatch(page, /PageHeader/);
    assert.doesNotMatch(body, /FilterChip/);
    assert.doesNotMatch(body, /xl:grid-cols-4/);
    assert.match(page, /訂單種類：\{activeType\.label\}/);
    assert.match(page, /aria-label="更多出貨工具"/);
  });

  it('出貨階段是主分類，訂單種類不再混入運輸階段', () => {
    const source = readFileSync('app/(main)/shipments/shipments-queue-body.tsx', 'utf8');

    assert.match(source, /const STAGE_TABS =/);
    assert.match(source, /label: '待出貨'/);
    assert.match(source, /label: '已寄出／待確認到貨'/);
    assert.match(source, /label: '待驗收'/);
    assert.match(source, /label: '已完成'/);
    assert.match(source, /aria-label="出貨階段"/);
    assert.match(source, /bg-black text-white shadow-sm/);
    assert.doesNotMatch(source, /訂閱近期安排/);
  });

  it('桌面表格使用營運優先層級，電話不逐字換行', () => {
    const source = readFileSync('components/shipments/shipment-queue-table.tsx', 'utf8');

    assert.match(source, /<Table className="min-w-\[60rem\] table-fixed">/);
    assert.match(source, /className="xl:hidden"/);
    assert.match(source, /className="hidden max-h-\[36rem\] overflow-auto rounded-xl border border-border\/70 xl:block"/);
    assert.match(source, /<span className="whitespace-nowrap">\{logistics\.phone\}<\/span>/);
    assert.doesNotMatch(source, /<span className="break-all">\{logistics\.phone\}<\/span>/);
    assert.match(source, />訂單<\/TableHead>/);
    assert.match(source, />商品<\/TableHead>/);
    assert.match(source, />配送<\/TableHead>/);
    assert.match(source, />操作<\/TableHead>/);
    assert.doesNotMatch(source, />姓名／店家<\/TableHead>/);
    assert.doesNotMatch(source, />電話<\/TableHead>/);
  });

  it('商品欄顯示一般商品克數及限量雙片裝包數、組合內容，SKU 只用於辨識不顯示於清單', () => {
    const table = readFileSync('components/shipments/shipment-queue-table.tsx', 'utf8');
    const body = readFileSync('app/(main)/shipments/shipments-queue-body.tsx', 'utf8');

    assert.match(
      table,
      /s\.items\.map\(\(item\) => \(\{[\s\S]*label: limitedDoublePack\(item\) \? `\$\{item\.productName\} ×\$\{item\.quantity\} 包` : shipmentItemSummary\(item\),[\s\S]*contentsLabel: item\.contentsLabel,[\s\S]*\}\)\)/,
    );
    assert.match(table, /內含：\{line\.contentsLabel\}/);
    assert.doesNotMatch(table, /核對 Shopify 原始規格/);
    assert.doesNotMatch(table, /揀貨內容/);
    assert.doesNotMatch(table, /SKU：/);
    assert.doesNotMatch(body, /sourceItems:/);
    assert.match(body, /resolveShopifyBundleDisplay\([\s\S]*item\.notes,/);
    // SKU 必須傳給揀貨明細與列印核對，但清單不直接渲染 SKU。
    assert.match(body, /sku: item\.sku,/);
    assert.doesNotMatch(table, /(?:item|line|shipment|view)\.sku\b/);
    assert.doesNotMatch(body, /unit: item\.unit/);
  });

  it('選取提示放在第一個儲存格內，不會讓內容比標題多出一欄', () => {
    const source = readFileSync('components/shipments/shipment-queue-table.tsx', 'utf8');

    assert.doesNotMatch(source, /before:absolute before:inset-y-0 before:left-0/);
    assert.match(source, /after:absolute after:inset-y-0 after:left-0/);
  });

  it('只有目前選取的運輸狀態顯示黑底白字', () => {
    const source = readFileSync(
      'components/shipments/shipment-queue-status-select.tsx',
      'utf8',
    );

    assert.match(source, /border-black bg-black text-white/);
    assert.match(source, /border-transparent bg-transparent text-muted-foreground/);
    assert.doesNotMatch(source, /bg-amber-/);
    assert.doesNotMatch(source, /bg-sky-/);
  });

  it('不同出貨階段共用同一工作區頁籤，不再同時堆疊多張表格', () => {
    const source = readFileSync('components/shipments/shipment-queue-workspace.tsx', 'utf8');

    assert.match(source, /aria-label="出貨階段"/);
    assert.match(source, /const activeSection =/);
    assert.match(source, /shipments=\{activeSection\.shipments\}/);
    assert.doesNotMatch(source, /sections\.map\(\(section\) => \(\s*<SectionBlock/);
  });

  it('取消出貨前需要再次確認', () => {
    const source = readFileSync('components/shipments/shipment-status-actions.tsx', 'utf8');

    assert.match(source, /isDanger\s*&&\s*!window\.confirm/);
    assert.match(source, /確定要取消這張出貨單嗎/);
  });

  it('列表訂單內容只供查看，不重複顯示物流狀態操作', () => {
    const actions = readFileSync(
      'components/shipments/shipment-status-actions.tsx',
      'utf8',
    );
    const panel = readFileSync('components/shipments/shipment-order-panel.tsx', 'utf8');

    assert.match(actions, /const primaryNext =/);
    assert.match(actions, /需要修正狀態？/);
    assert.match(actions, /<details/);
    assert.doesNotMatch(panel, /ShipmentStatusActions/);
    assert.doesNotMatch(panel, />下一步<\/h3>/);
  });

  it('待出貨訂單可直接確認寄出，不再額外要求完成備貨', () => {
    const source = readFileSync('lib/shipment.ts', 'utf8');
    const control = readFileSync(
      'components/shipments/shipment-queue-status-select.tsx',
      'utf8',
    );

    assert.match(source, /case 'pending':\s*return \['shipped', 'cancelled'\]/);
    assert.doesNotMatch(source, /case 'pending':\s*return \['packed'/);
    assert.match(control, /確認已完成交寄/);
    assert.match(control, /確認貨物已到達/);
    assert.match(control, /確認後會標記為「貨物到達」，並移到待驗收/);
    assert.match(control, /value: 'received', label: '已完成'/);
    assert.match(control, /店家庫存仍要等 POS 驗收後才增加/);
    assert.match(control, /role="dialog"/);
    assert.match(control, /createPortal/);
    assert.doesNotMatch(control, /window\.confirm\(`確定已完成交寄/);
    assert.doesNotMatch(
      control.match(/if \(input\.next === 'shipped'\) \{([\s\S]*?)\n  \}/)?.[1] ?? '',
      /params\.set\('s'/,
    );
  });

  it('待出貨標記已寄出成功後原地移除，不開確認視窗也不自動切頁', () => {
    const control = readFileSync(
      'components/shipments/shipment-queue-status-select.tsx',
      'utf8',
    );
    const table = readFileSync(
      'components/shipments/shipment-queue-table.tsx',
      'utf8',
    );
    const action = readFileSync('app/(main)/shipments/actions.ts', 'utf8');

    assert.match(control, /function dispatchNow\(\)/);
    assert.match(control, /runStatusChange\(formData, true\)/);
    assert.match(control, /option\.value === 'shipped'[\s\S]*status === 'pending'/);
    assert.match(control, /onOptimisticChange\?\.\('start'\)/);
    assert.match(control, /onOptimisticChange\?\.\('success'\)/);
    assert.match(control, /onOptimisticChange\?\.\('error', result\.error\)/);
    assert.doesNotMatch(
      control.match(/option\.value === 'shipped'[\s\S]*?\? dispatchNow/)?.[0] ?? '',
      /setConfirmNext/,
    );

    const startBranch = table.match(/if \(phase === 'start'\) \{([\s\S]*?)return;/)?.[1] ?? '';
    assert.doesNotMatch(startBranch, /setOptimisticHidden/);
    assert.doesNotMatch(table, /optimisticHidden|setOptimisticHidden/);
    assert.match(table, /shipments\.map\(buildQueueRowView\)/);
    assert.match(control, /if \(requestInFlight.current \|\| dispatchConfirmed \|\| resultUncertain\) return/);
    assert.match(control, /setDispatchConfirmed\(true\)/);
    assert.match(control, /window\.location\.assign\(window\.location\.href\)/);
    assert.match(control, /requestShipmentQueueStatus\(formData\)/);
    assert.doesNotMatch(control, /startTransition|responseDeadline/);
    assert.match(control, /disabled=\{active \|\| pending \|\| busy \|\| locked\}/);
    assert.match(control, /actionError && !confirmNext/);
    assert.match(control, /catch \{[\s\S]*onOptimisticChange\?\.\('error', message\)/);
    assert.match(table, /已儲存寄出狀態，正在更新列表與數量/);

    assert.match(action, /if \(result\.next === 'shipped'\) \{/);
    assert.match(action, /if \(queueStatus\) params\.set\('status', queueStatus\)/);
    assert.doesNotMatch(
      action.match(/if \(result\.next === 'shipped'\) \{([\s\S]*?)\n      \}/)?.[1] ?? '',
      /params\.set\('status', 'shipped'\)/,
    );
  });

  it('狀態更新後保留訂單種類，到達後留在待驗收', () => {
    const actions = readFileSync('app/(main)/shipments/actions.ts', 'utf8');
    const panel = readFileSync('components/shipments/shipment-status-actions.tsx', 'utf8');
    const inlineControl = readFileSync(
      'components/shipments/shipment-queue-status-select.tsx',
      'utf8',
    );

    assert.match(panel, /name="queueType" value=\{queueType\}/);
    assert.match(actions, /params\.set\('status', 'delivered'\)/);
    assert.match(actions, /params\.set\('type', queueType\)/);
    assert.match(inlineControl, /name="queueType" value=\{queueType\}/);
    assert.match(inlineControl, /name="inline" value="1"/);
  });

  it('OMS 尚未建立出貨單時顯示審核入口，不顯示舊流程按鈕', () => {
    const source = readFileSync('components/shipments/shipment-queue-table.tsx', 'utf8');

    assert.match(source, /!isOmsShipmentActionable\(omsStatus\)/);
    assert.match(source, /前往訂單審核/);
    assert.match(source, /omsStatus: OmsStatus \| null/);
  });

  it('待出貨卡片統一顯示未寄出與已寄出，未備貨也能直接完成交寄', () => {
    const control = readFileSync(
      'components/shipments/shipment-queue-status-select.tsx',
      'utf8',
    );
    const action = readFileSync('app/(main)/shipments/actions.ts', 'utf8');

    assert.doesNotMatch(control, /label: '完成備貨'/);
    assert.doesNotMatch(control, /label: '已備妥'/);
    assert.match(control, /value: 'pending', label: '未寄出'/);
    assert.match(control, /value: 'packed', label: '未寄出'/);
    assert.equal((control.match(/value: 'shipped', label: '已寄出'/g) ?? []).length >= 2, true);
    assert.match(action, /pending: \['packed', 'shipped', 'cancelled'\]/);
    assert.match(action, /data\.packedAt = shipment\.packedAt \?\? now/);
  });

  it('運送中可從左側改回未寄出，且修正前需要確認', () => {
    const control = readFileSync(
      'components/shipments/shipment-queue-status-select.tsx',
      'utf8',
    );
    const inTransitOptions =
      control.match(/const QUEUE_IN_TRANSIT_OPTIONS = \[([\s\S]*?)\] as const;/)?.[1] ?? '';

    assert.match(
      inTransitOptions,
      /value: 'pending', label: '未寄出'[\s\S]*value: 'shipped', label: '已寄出'[\s\S]*value: 'delivered'/,
    );
    assert.match(control, /確認改回未寄出/);
    assert.match(control, /這是物流狀態修正/);
    assert.match(control, /移回待出貨/);
    assert.match(control, /name="correctionConfirmed" value="1"/);
    assert.match(control, /name="note"/);
    assert.match(control, /required/);
  });

  it('已寄出撤回必須由伺服器再次驗證並留下原因', () => {
    const panel = readFileSync('components/shipments/shipment-status-actions.tsx', 'utf8');
    const action = readFileSync('app/(main)/shipments/actions.ts', 'utf8');

    assert.match(panel, /確認撤回為待出貨/);
    assert.match(panel, /name="correctionConfirmed" value="1"/);
    assert.match(panel, /required=\{isShippingCorrection\}/);
    assert.match(action, /formData\.get\('correctionConfirmed'\) !== '1'/);
    assert.match(action, /請填寫撤回原因/);
  });

  it('資料庫交易提交衝突會短暫退避並自動重試', () => {
    const action = readFileSync('app/(main)/shipments/actions.ts', 'utf8');

    assert.match(action, /SHIPMENT_TRANSACTION_MAX_ATTEMPTS = 4/);
    assert.match(action, /SHIPMENT_TRANSACTION_RETRY_BASE_MS \* 2 \*\* attempt/);
    assert.match(action, /transaction failed to commit\|write conflict\|deadlock/);
  });

  it('一般訂單使用單次短交易同步出貨與訂單狀態', () => {
    const action = readFileSync('app/(main)/shipments/actions.ts', 'utf8');

    assert.match(action, /const useShortAtomicCommit = Boolean/);
    assert.match(action, /!shipment\.order\?\.omsStatus/);
    assert.match(action, /!shipment\.subscriptionShipmentId/);
    assert.match(action, /prisma\.\$transaction\(\[\s*prisma\.shipment\.update/);
    assert.match(action, /prisma\.order\.update/);
    assert.match(action, /assertShipmentStatusPersisted\(updatedShipment\.status, next\)/);
  });

  it('舊單缺少單件規格時，先在同一交易補回唯一規格再寄出', () => {
    const action = readFileSync('app/(main)/shipments/actions.ts', 'utf8');

    assert.match(action, /resolveLegacyPieceVariantRepairs/);
    assert.match(action, /shipmentItem\.updateMany/);
    assert.match(action, /where: \{ id: repair\.itemId, variantKey: null \}/);
    assert.match(action, /if \(legacyPieceRepairs\.length > 0\)/);
    assert.match(action, /commitShipmentStatus\(async \(tx\)/);
  });

  it('確認視窗直接回報佇列更新結果，不把伺服器錯誤藏在重新導向', () => {
    const control = readFileSync(
      'components/shipments/shipment-queue-status-select.tsx',
      'utf8',
    );
    const action = readFileSync('app/(main)/shipments/actions.ts', 'utf8');

    assert.match(control, /requestShipmentQueueStatus/);
    assert.equal((control.match(/action=\{markShipmentStatus\}/g) ?? []).length, 1);
    assert.match(control, /name="shipmentId" value=\{shipmentId\}/);
    assert.match(control, /name="next" value=\{confirmNext\}/);
    assert.match(control, /type="submit"/);
    assert.doesNotMatch(control, /form=\{formId\}/);
    assert.match(control, /確認貨物到達/);
    assert.match(control, /確認已寄出/);
    assert.match(control, /await requestShipmentQueueStatus\(formData\)/);
    assert.match(control, /無法更新出貨狀態：\{actionError\}/);
    assert.match(control, /router\.refresh\(\)/);
    assert.match(action, /params\.set\('error', message\.slice\(0, 120\)\)/);
  });
});
