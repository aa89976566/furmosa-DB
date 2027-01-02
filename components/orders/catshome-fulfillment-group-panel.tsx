'use client';

import { useActionState } from 'react';
import { readCatshomeGroupsAction, type CatshomeGroupsState } from '@/app/(main)/orders/catshome-fulfillment-actions';
import type { CatshomeGroupIssue } from '@/lib/shopify/catshome-fulfillment-read';
import type { SourceProgress, SourceProgressIssue } from '@/lib/shopify/catshome-fulfillment-progress';
import { planCatshomeSplit } from '@/lib/shopify/catshome-split-plan';

const ISSUE_LABEL: Record<CatshomeGroupIssue, string> = {
  SOURCE_INVALID:'來源識別不完整', SOURCE_STALE:'來源版本已不同，請重新同步核對',
  SOURCE_UNPAID:'未確認收款', SOURCE_CANCELLED:'來源訂單取消或無法核對取消狀態',
  ORDER_NOT_FOUND:'來源訂單不存在', ORDER_MISMATCH:'訂單識別不符', SOURCE_RESPONSE_INVALID:'來源回應不完整',
  GROUP_PAGINATED:'群組未讀完', GROUP_MISSING:'缺少履約群組', GROUP_DUPLICATE:'群組重複', GROUP_INVALID:'群組資料無效',
  GROUP_MIXED:'同一群組包含廠商直寄及其他品項', GROUP_REQUIRES_REVIEW:'群組已非一般待履約，需人工查核',
  GROUP_LOCATION_MISSING:'缺少來源地', GROUP_DELIVERY_UNSUPPORTED:'配送方式待核對', GROUP_DESTINATION_UNVERIFIED:'目的地非已核對的台灣國別',
  GROUP_ACTIONS_UNVERIFIED:'Shopify 可用履約動作無法核對',
  LINE_PAGINATED:'品項未讀完', LINE_INVALID:'品項資料無效', LINE_DUPLICATE:'履約品項重複',
  LINE_MISMATCH:'來源品項識別不符', LINE_QUANTITY_MISMATCH:'來源數量不符',
};
const LABELS = {vendor_direct:'貓的娘家廠商直寄', other:'其他來源群組', mixed:'混合群組（阻擋）', unresolved:'群組待核對（阻擋）'};
const PROGRESS_LABEL: Record<SourceProgress,string> = {
  SOURCE_PENDING:'來源待履約', SOURCE_PARTIAL:'來源部分履約',
  SOURCE_FULFILLED_RECORDED:'Shopify 已記錄履約（不代表已寄出）',
  SOURCE_IN_TRANSIT_RECORDED:'Shopify 顯示運送中',
  SOURCE_DELIVERED_RECORDED:'Shopify 顯示已送達（來源記錄）',
  SOURCE_REVIEW:'貨件狀態待核對',
};
const PROGRESS_ISSUE: Record<SourceProgressIssue,string> = {
  PROGRESS_SOURCE_UNVERIFIED:'來源群組尚未完整確認', PROGRESS_PAGINATED:'履約紀錄未全部讀取',
  PROGRESS_INVALID:'履約紀錄內容不完整', PROGRESS_CROSS_GROUP:'履約紀錄涉及不同配送群組',
  PROGRESS_DUPLICATE:'履約紀錄重複', PROGRESS_LINE_MISMATCH:'履約紀錄品項不符',
  PROGRESS_QUANTITY_MISMATCH:'履約數量與群組剩餘數量不符',
  PROGRESS_NOT_CONFIRMED:'履約狀態需人工核對',
};
const INITIAL: CatshomeGroupsState = { message:'' };

export function CatshomeFulfillmentGroupPanel({ orderId, expectedReviewKey }: { orderId: string; expectedReviewKey: string }) {
  const [state, action, pending] = useActionState(readCatshomeGroupsAction, INITIAL);
  const currentReview = state.reviewKey === expectedReviewKey ? state.review : undefined;
  const plan = currentReview ? planCatshomeSplit(currentReview) : undefined;
  return <div className="space-y-3 rounded-lg border bg-background p-3" aria-label="Shopify 履約群組唯讀核對">
    <h4 className="font-medium">Shopify 實際履約群組（隔離驗收）</h4>
    <p className="text-xs text-muted-foreground">依來源品項與規格識別分組，不以台北倉名稱判定。查詢不會建立、更新或寄出貨件。</p>
    <form action={action} className="flex flex-wrap gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="reviewKey" value={expectedReviewKey} />
      <button type="submit" disabled={pending} className="rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-50">{pending ? '讀取中…' : '唯讀核對履約群組'}</button>
    </form>
    {!pending && state.message && <p role="status" className="text-sm">{state.review && !currentReview ? '來源版本已變更，請重新核對。' : state.message}</p>}
    {!pending && currentReview && <div className="space-y-2">
      <p className="font-medium text-destructive">仍為待分流，不是出貨授權。</p>
      {plan && <div className="space-y-2 rounded-md border bg-muted/30 p-2" aria-label="直寄混單分流候選">
        <p className="font-medium">{plan.state === 'ALREADY_SEPARATE' ? 'Shopify 來源已分組' : plan.state === 'SPLIT_REVIEW_REQUIRED' ? '需拆分來源群組（僅候選）' : '分流條件待核對，禁止拆分'}</p>
        {plan.groups.map(group => <div key={group.sourceGroupId} className="space-y-1 break-words rounded-md border p-2 text-xs">
          <p>來源群組 {group.sourceGroupId}</p>
          {group.vendorDirect.length > 0 && <div>
            <p>貓的娘家：剩餘 {group.vendorDirect.reduce((n, line)=>n+line.remainingQuantity,0)} 組｜廠商直寄｜不扣主倉庫存</p>
            {group.vendorShippingPolicyTwd === 0 && <p>台灣本島免運政策｜實際運費尚未核對</p>}
            {group.vendorDestinationReviewRequired && <p>本島地址待核對，禁止直接出貨</p>}
          </div>}
          {group.originalRoute.length > 0 && <p>其他品項：剩餘 {group.originalRoute.reduce((n, line)=>n+line.remainingQuantity,0)} 件｜保留來源配送與運費，待核對供貨及庫存</p>}
        </div>)}
        <p className="text-xs text-muted-foreground">僅依來源行與剩餘數量規劃；本島目的地、拆分後新群組、實際運費與履約仍須核對，未建立貨件或變更整單。</p>
      </div>}
      {currentReview.issues.length > 0 && <ul className="list-disc space-y-1 pl-5 text-destructive">{currentReview.issues.map(issue => <li key={issue}>{ISSUE_LABEL[issue]}</li>)}</ul>}
      {currentReview.groups.map((group,index) => <div className="min-w-0 space-y-1 rounded-md border p-2" key={`${group.groupId ?? 'unknown'}-${index}`}>
        <p className="font-medium">{LABELS[group.kind]}</p>
        <p className="break-all text-xs text-muted-foreground">群組：{group.groupId ?? '待核'}｜來源地：{group.assignedLocationId ?? '待核'}</p>
        <p className="break-all text-xs text-muted-foreground">來源群組更新：{group.updatedAt ?? '待核'}</p>
        <p className="break-words text-xs">來源狀態：{group.status ?? '待核'} / {group.requestStatus ?? '待核'}｜配送：{group.deliveryMethod ?? '待核'}｜國別：{group.destinationCountryCode ?? '待核'}</p>
        <div className="mt-1 rounded-md bg-muted/30 px-2 py-1.5">
          <p className="text-xs font-medium">{PROGRESS_LABEL[group.sourceProgress.state]}</p>
          {group.sourceProgress.state !== 'SOURCE_REVIEW' && <p className="text-xs">來源記錄數量 {group.sourceProgress.fulfilledQuantity}／{group.sourceProgress.expectedQuantity}</p>}
          {group.sourceProgress.issues.length > 0 && <ul className="list-disc pl-4 text-xs text-destructive">{group.sourceProgress.issues.map(issue=><li key={issue}>{PROGRESS_ISSUE[issue]}</li>)}</ul>}
          <p className="text-xs text-muted-foreground">僅此貨件來源狀態；不變更 HQ 訂單、出貨單或庫存。</p>
        </div>
        {group.lines.map((line) => <p className="break-all text-xs" key={line.fulfillmentOrderLineId}>履約行：{line.fulfillmentOrderLineId}｜來源行：{line.sourceLineId}｜規格：{line.variantId}｜剩餘 {line.remainingQuantity}／{line.totalQuantity}</p>)}
      </div>)}
      <p className="text-xs">台灣國別不代表本島地址已核對；各貨件狀態須分開處理。不得以整張訂單的地址或狀態代替。</p>
    </div>}
  </div>;
}
