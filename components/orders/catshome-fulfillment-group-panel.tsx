'use client';

import { useActionState } from 'react';
import { readCatshomeGroupsAction, type CatshomeGroupsState } from '@/app/(main)/orders/catshome-fulfillment-actions';
import type { CatshomeGroupIssue } from '@/lib/shopify/catshome-fulfillment-read';

const ISSUE_LABEL: Record<CatshomeGroupIssue, string> = {
  SOURCE_INVALID:'來源識別不完整', SOURCE_STALE:'來源版本已不同，請重新同步核對',
  SOURCE_UNPAID:'未確認收款', SOURCE_CANCELLED:'來源訂單取消或無法核對取消狀態',
  ORDER_NOT_FOUND:'來源訂單不存在', ORDER_MISMATCH:'訂單識別不符', SOURCE_RESPONSE_INVALID:'來源回應不完整',
  GROUP_PAGINATED:'群組未讀完', GROUP_MISSING:'缺少履約群組', GROUP_DUPLICATE:'群組重複', GROUP_INVALID:'群組資料無效',
  GROUP_MIXED:'同一群組包含廠商直寄及其他品項', GROUP_REQUIRES_REVIEW:'群組已非一般待履約，需人工查核',
  GROUP_LOCATION_MISSING:'缺少來源地', GROUP_DELIVERY_UNSUPPORTED:'配送方式待核對', GROUP_DESTINATION_UNVERIFIED:'目的地非已核對的台灣國別',
  LINE_PAGINATED:'品項未讀完', LINE_INVALID:'品項資料無效', LINE_DUPLICATE:'履約品項重複',
  LINE_MISMATCH:'來源品項識別不符', LINE_QUANTITY_MISMATCH:'來源數量不符',
};
const LABELS = {vendor_direct:'貓的娘家廠商直寄', other:'其他來源群組', mixed:'混合群組（阻擋）', unresolved:'群組待核對（阻擋）'};
const INITIAL: CatshomeGroupsState = { message:'' };

export function CatshomeFulfillmentGroupPanel({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState(readCatshomeGroupsAction, INITIAL);
  return <div className="space-y-3 rounded-lg border bg-background p-3" aria-label="Shopify 履約群組唯讀核對">
    <h4 className="font-medium">Shopify 實際履約群組（隔離驗收）</h4>
    <p className="text-xs text-muted-foreground">依來源品項與規格識別分組，不以台北倉名稱判定。查詢不會建立、更新或寄出貨件。</p>
    <form action={action} className="flex flex-wrap gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <button type="submit" disabled={pending} className="rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-50">{pending ? '讀取中…' : '唯讀核對履約群組'}</button>
    </form>
    {state.message && <p role="status" className="text-sm">{state.message}</p>}
    {!pending && state.review && <div className="space-y-2">
      <p className="font-medium text-destructive">仍為待分流，不是出貨授權。</p>
      {state.review.issues.length > 0 && <ul className="list-disc space-y-1 pl-5 text-destructive">{state.review.issues.map(issue => <li key={issue}>{ISSUE_LABEL[issue]}</li>)}</ul>}
      {state.review.groups.map((group,index) => <div className="min-w-0 space-y-1 rounded-md border p-2" key={`${group.groupId ?? 'unknown'}-${index}`}>
        <p className="font-medium">{LABELS[group.kind]}</p>
        <p className="break-all text-xs text-muted-foreground">群組：{group.groupId ?? '待核'}｜來源地：{group.assignedLocationId ?? '待核'}</p>
        <p className="break-words text-xs">來源狀態：{group.status ?? '待核'} / {group.requestStatus ?? '待核'}｜配送：{group.deliveryMethod ?? '待核'}｜國別：{group.destinationCountryCode ?? '待核'}</p>
        {group.lines.map((line, i) => <p className="break-all text-xs" key={line.sourceLineId + '-' + i}>來源行：{line.sourceLineId}｜規格：{line.variantId}｜剩餘 {line.remainingQuantity}／{line.totalQuantity}</p>)}
      </div>)}
      <p className="text-xs">台灣國別不代表本島地址已核對；各貨件狀態須分開處理。不得以整張訂單的地址或狀態代替。</p>
    </div>}
  </div>;
}
