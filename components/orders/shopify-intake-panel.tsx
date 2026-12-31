import React from 'react';
import { catshomeManualReviewSummary } from '@/lib/orders/catshome-direct';
import { snapshotView } from '@/lib/shopify/snapshot-view';
import { parseOmsIssues, type OmsIssueCode, type OmsStatus } from '@/lib/orders/oms';

const ISSUE_LABEL: Record<OmsIssueCode, string> = {
  PAYMENT_PENDING: '待付款', PAYMENT_REFUNDED: '退款確認', ORDER_CANCELLED: '訂單取消',
  SKU_MISSING: '缺少 SKU', PRODUCT_UNMAPPED: '商品未對應', STOCK_UNKNOWN: '庫存待確認',
  STOCK_INSUFFICIENT: '庫存不足', SHIPPING_METHOD_UNKNOWN: '配送待確認', PICKUP_STORE_MISSING: '缺門市資料',
  TEMPERATURE_UNKNOWN: '溫層待確認', TEMPERATURE_CONFLICT: '溫層衝突', GIFT_REVIEW_REQUIRED: '贈品待確認',
  RECIPIENT_MISSING: '缺收件人', PHONE_MISSING: '缺電話', ADDRESS_MISSING: '缺地址',
  POSSIBLE_DUPLICATE: '疑似重複', SOURCE_VERSION_UNKNOWN: '同步異常', ORDER_CHANGED: '內容待檢查',
  VENDOR_DIRECT_REVIEW_REQUIRED: '廠商直寄待分流',
};

export function ShopifyIntakePanel({ snapshot, status, issues, directHold = false }: { snapshot: unknown; status: OmsStatus | null; issues: unknown; directHold?: boolean }) {
  const issueList = parseOmsIssues(issues) ?? [];
  const manual = catshomeManualReviewSummary(snapshot, directHold || issueList.some(issue => issue.code === 'VENDOR_DIRECT_REVIEW_REQUIRED'));
  if (!snapshotView(snapshot) && !manual) return null;
  // Source lines may be newer than a saved issue flag. Never render green for
  // a direct-shipment order before the review flag is persisted.
  const visibleIssues = manual && !issueList.some(issue => issue.code === 'VENDOR_DIRECT_REVIEW_REQUIRED')
    ? [...issueList, { code: 'VENDOR_DIRECT_REVIEW_REQUIRED' as const, severity: 'blocking' as const, message: '廠商直寄待分流，需核對 Shopify 各配送分組' }]
    : issueList;
  const blocking = visibleIssues.filter(issue => issue.severity === 'blocking');
  const unique = visibleIssues.filter((issue, index) => visibleIssues.findIndex(item => item.code === issue.code) === index);
  return <><section className={`flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 ${(manual || blocking.length) ? 'border-destructive/30 bg-destructive/5' : visibleIssues.length ? 'border-warning/30 bg-warning/5' : 'border-success/30 bg-success/5'}`} aria-label="訂單處理狀態">
    <p className="shrink-0 text-sm font-semibold">{(manual || blocking.length) ? '需要處理' : status === 'READY' ? '可以建立出貨單' : '來源資料檢查結果'}</p>
    <div className="flex flex-wrap gap-1.5">
      {unique.length ? unique.map(issue => <span title={issue.message} className={`rounded-full border bg-background px-2.5 py-1 text-xs font-medium ${issue.severity === 'blocking' ? 'border-destructive/25 text-destructive' : 'border-warning/25 text-warning'}`} key={issue.code}>{ISSUE_LABEL[issue.code]}</span>) : <span className="rounded-full border border-success/25 bg-background px-2.5 py-1 text-xs font-medium text-success">來源資料無阻擋項目</span>}
    </div>
  </section>
  {manual && <section className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm" aria-label="廠商直寄來源品項核對">
    <h3 className="font-semibold">廠商直寄待分流｜來源品項核對</h3>
    <p className="font-medium text-destructive">非揀貨單、不得據此寄出或結案。</p>
    <p>{manual.sourceCancelled ? '來源訂單已取消，停止處理。' : manual.sourcePaid ? '來源付款狀態：已付款；仍須確認最新收款及配送分組。' : '來源付款狀態非已付款，不得出貨。'}</p>
    {!manual.hasDirect && <p>來源缺少可識別的貓砂規格，請重新核對 Shopify，不得猜測。</p>}
    <div className="grid gap-3 sm:grid-cols-2">
      {([
        ['貓的娘家｜廠商直寄', manual.direct],
        ['其他來源品項｜配送另行核對', manual.other],
        ['資料待核對｜不可出貨', manual.unresolved],
      ] as const).map(([title, lines]) => <div className="min-w-0 rounded-lg border bg-background p-3" key={title}>
        <h4 className="font-medium">{title}</h4>
        {lines.length ? <ul className="mt-2 space-y-2">{lines.map((line, index) => <li className="break-words" key={`${line.sourceLineId ?? 'missing'}-${index}`}>
          {line.label} × {line.quantity ?? '數量待核'}
          <span className="block break-all text-xs text-muted-foreground">來源行：{line.sourceLineId ?? '待核'}｜Variant：{line.variantId ?? '待核'}</span>
        </li>)}</ul> : <p className="mt-2 text-muted-foreground">無已識別品項</p>}
      </div>)}
    </div>
    <p>請在 Shopify 逐組核對剩餘數量、配送方式及目的地。貓砂只由廠商本島宅配，不進主倉揀貨；其他貨件保留原配送。不得使用訂單共用地址或標記整單已寄出。</p>
  </section>}
  </>;
}
