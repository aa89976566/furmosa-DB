"use client";

import { formatFlavourLabel, formatRefillSize } from "@/lib/jar-exchange/refill-plan-content";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Box, ChevronRight, CircleCheck, History, Loader2, PackageOpen, ShoppingBag } from "lucide-react";
import { InventoryBottomNav, InventorySideNav } from "@/components/pos/inventory-nav";
import { RestockCartProvider } from "@/components/pos/restock-cart-provider";
import { PosPageTools } from "@/components/pos/page-tools";
import { refillStaffView } from "@/lib/pos/refill-view";
import type { PosAccount } from "@/lib/pos/account";
import type { MerchantRefillDashboard, MerchantRefillTransaction } from "@/lib/refill/merchant-dashboard";

function SummaryCard({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="rounded-2xl border border-[#dce8e1] bg-white px-4 py-4"><p className="text-xs text-zinc-500">{label}</p><p className="mt-2 text-2xl font-semibold text-[#174733]">{value}</p>{note ? <p className="mt-1 text-xs text-zinc-500">{note}</p> : null}</div>;
}

function transactionProduct(item: MerchantRefillTransaction) {
  return item.productName === "換罐序號" ? "" : item.productName;
}

function TransactionDetail({ item }: { item: MerchantRefillTransaction }) {
  return (
    <section className="rounded-[24px] border border-[#dce8e1] bg-white p-5 md:sticky md:top-5">
      <div className="flex items-start justify-between gap-4"><div><p className="text-xs font-medium text-[#2e7d4f]">LINE 已入點</p><h2 className="mt-1 text-xl font-semibold">{item.customerName}</h2>{item.petName ? <p className="mt-1 text-sm text-zinc-500">毛孩：{item.petName}</p> : null}</div><CircleCheck className="h-7 w-7 text-[#2e7d4f]" /></div>
      <dl className="mt-5 divide-y divide-neutral-100 text-sm">
        <div className="flex justify-between gap-4 py-3"><dt className="text-zinc-500">完成時間</dt><dd>{item.occurredAtLabel}</dd></div>
        {item.refillOrderId ? (
          <div className="py-3">
            <dt className="text-zinc-500">預購編號</dt>
            <dd className="mt-1 select-all break-all font-mono text-sm">{item.refillOrderId}</dd>
          </div>
        ) : null}
        {transactionProduct(item) ? <div className="flex justify-between gap-4 py-3"><dt className="text-zinc-500">商品</dt><dd className="text-right">{item.productName}</dd></div> : null}
        <div className="flex justify-between gap-4 py-3"><dt className="text-zinc-500">序號</dt><dd>{item.codeMasked}</dd></div>
        <div className="flex justify-between gap-4 py-3"><dt className="text-zinc-500">本次點數</dt><dd className="font-semibold text-[#174733]">+{item.points} 點</dd></div>
      </dl>
      <p className="mt-4 rounded-xl bg-[#f2f7f4] px-4 py-3 text-xs leading-5 text-zinc-600">會員已在 LINE 輸入新罐序號並完成集點。</p>
    </section>
  );
}

type PendingOrder = MerchantRefillDashboard["pendingOrders"][number];

function deliveryPriceLabel(order: PendingOrder) {
  const view = refillStaffView(order);
  const label = view.extraPaid ? "已補差額，合計" : view.skipOldJar ? "首罐" : "續罐";
  return `${label} NT$${order.totalAmount}`;
}

function collectionLabel(order: PendingOrder) {
  if (order.collectionNotice === "review") return "付款待核對";
  if (order.collectionNotice === "confirming") return "補款確認中";
  if (order.status === "awaiting_extra_payment") return order.collectionNotice === "restricted" ? "未開放補款" : "等待補差額";
  return order.paid ? "已付款，待交付" : "等待付款";
}

function DeliveryWorkspace({ dashboard }: { dashboard: MerchantRefillDashboard }) {
  const router = useRouter();
  // A refresh can briefly return the old list. Never offer a completed order again.
  const [deliveries, setDeliveries] = useState<{ id: string; product: string }[]>([]);
  const orders = dashboard.pendingOrders.filter((order) => !deliveries.some((item) => item.id === order.id));
  const [selectedId, setSelectedId] = useState<string | null>(orders.length === 1 ? orders[0].id : null);
  const selected = orders.find((order) => order.id === selectedId) ?? null;
  const available = dashboard.inventory.filter((item) => item.isAvailable && item.quantity > 0);
  const requested = available.find((item) => item.flavourId === selected?.requestedFlavourId);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const flavourId = chosenId ?? requested?.flavourId ?? "";
  const stock = available.find((item) => item.flavourId === flavourId);
  const product = stock && stock.weightGrams > 0 ? formatFlavourLabel(stock.name, stock.weightGrams) : stock?.name;
  const substituted = selected?.requestedFlavourId != null && !!stock && stock.flavourId !== selected.requestedFlavourId;
  const inFlight = useRef(false);
  const [substitutionConfirmed, setSubstitutionConfirmed] = useState(false);
  const [emptyJarConfirmed, setEmptyJarConfirmed] = useState(false);
  const [newSerial, setNewSerial] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    setChosenId(null);
    setEmptyJarConfirmed(false);
  }, [selectedId, selected?.status, selected?.requestedFlavourId]);

  useEffect(() => {
    setSubstitutionConfirmed(false);
    setNewSerial("");
    setMessage(null);
  }, [selectedId, selected?.status, selected?.requestedFlavourId, stock?.flavourId]);

  async function completeDelivery() {
    if (!selected || !product || !canSubmit || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/merchant/refill-orders/${selected.id}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          flavourId, quantity: 1, emptyJarConfirmed, newSerial,
          ...(substituted ? { substitutionConfirmed } : {}),
        }),
      });
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error || "交付失敗，請重新整理後再試。");
      setDeliveries((items) => [...items, { id: selected.id, product }]);
      setSelectedId(null);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "交付失敗，請稍後再試。");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  async function handleMissingJar(choice: "keep" | "topup") {
    if (!selected || !canHandleMissingJar || (choice === "topup" && selected.collectionNotice) || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/merchant/refill-orders/${selected.id}/mark-missing-container`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ choice }),
      });
      const result = await response.json() as { ok?: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error || "處理失敗，請重新整理後再試。");
      setMessage(choice === "keep" ? "已保留訂單，客人下次帶空罐再領取。" : "已標記待補款，請客人回官方 LINE 補付 NT$30。");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "處理失敗，請稍後再試。");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  const lastDelivered = deliveries.at(-1);
  const receipt = lastDelivered && !selected ? (
    <div role="status" className="rounded-xl bg-[#f2f7f4] px-4 py-3 text-sm text-[#174733]">
      <p className="break-all font-semibold">交付完成 · 預購編號 {lastDelivered.id}</p>
      <p className="mt-1">實際交付 {lastDelivered.product} × 1 罐</p>
      <p className="mt-1">請提醒會員在 LINE 輸入新罐的 8 位序號，驗證成功才會累積 1 點。</p>
    </div>
  ) : null;

  if (!orders.length) {
    return <section className="rounded-[24px] border border-[#dce8e1] bg-white px-5 py-6"><div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#eaf3ed] text-[#2e7d4f]"><ShoppingBag className="h-5 w-5" /></span><div><h2 className="font-semibold">到店交付確認</h2><p className="text-sm text-zinc-500">目前沒有需要店員確認交付的訂單。</p></div></div>{receipt}</section>;
  }

  const selectedView = selected ? refillStaffView(selected) : null;
  const awaitingTopup = selected?.status === "awaiting_extra_payment";
  const needsEmptyJar = !awaitingTopup && !selectedView?.skipOldJar;
  const showForm = selectedView?.canFulfill && available.length > 0;
  const canHandleMissingJar = showForm && !!stock && needsEmptyJar && !emptyJarConfirmed && selected?.status === "paid_waiting_return";
  const notice = selected?.collectionNotice;
  let missing = "";
  if (!stock) missing = "請選擇實際交付品項。";
  else if (substituted && !substitutionConfirmed) missing = "請確認會員同意更換口味。";
  else if (!/^\d{8}$/.test(newSerial)) missing = "請輸入新罐的 8 位序號。";
  else if (needsEmptyJar && !emptyJarConfirmed) missing = "請確認已收到空罐，或選擇未帶空罐的處理方式。";
  const canSubmit = showForm && !missing;

  return (
    <section className="overflow-hidden rounded-[24px] border border-[#cfe0d6] bg-white">
      <div className="border-b border-neutral-100 px-5 py-4"><div className="flex items-center justify-between gap-4"><div><h2 className="text-lg font-semibold text-[#174733]">到店交付確認 <span className="ml-1 rounded-full bg-[#eaf3ed] px-2.5 py-1 text-sm">{orders.length}</span></h2><p className="mt-1 text-sm text-zinc-500">{selected ? "請核對預購編號、會員與口味。" : "請先選擇要交付的訂單。"}</p></div></div></div>
      {receipt}
      <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(340px,.8fr)]">
        <ul className="divide-y divide-neutral-100 border-b border-neutral-100 lg:border-b-0 lg:border-r">
          {orders.map((order) => (
            <li key={order.id}><button type="button" disabled={submitting} onClick={() => setSelectedId(order.id)} className={`grid w-full grid-cols-[minmax(0,1fr)_auto] gap-4 px-5 py-4 text-left transition ${selectedId === order.id ? "bg-[#f2f7f4]" : "hover:bg-neutral-50"}`}><span className="min-w-0"><span className="flex flex-wrap items-center gap-2"><strong className="truncate">{order.customerName}</strong><span className="rounded-full bg-white px-2 py-0.5 text-xs text-[#2e7d4f]">{deliveryPriceLabel(order)}</span></span><span className="mt-1 block text-sm text-zinc-500">{order.time === "待通知" ? "到店取貨" : `${order.date} ${order.time}`}{order.petName ? ` · ${order.petName}` : ""}</span><span className="mt-1 block text-xs text-zinc-500">{order.productLabel}</span><span className="mt-1 block break-all font-mono text-xs text-neutral-500">預購編號 {order.id}</span></span><span className="self-center text-sm font-medium text-[#174733]">{collectionLabel(order)}</span></button></li>
          ))}
        </ul>
        {selected ? <div className="space-y-4 p-5"><ol aria-label="到店交付確認步驟" className="grid grid-cols-2 gap-2 text-xs text-zinc-600 sm:grid-cols-4"><li className="rounded-lg bg-[#f2f7f4] px-3 py-2"><strong className="block text-[#174733]">1 核對會員</strong>姓名與毛孩</li><li className="rounded-lg bg-[#f2f7f4] px-3 py-2"><strong className="block text-[#174733]">2 核對方式</strong>首罐或續罐</li><li className="rounded-lg bg-[#f2f7f4] px-3 py-2"><strong className="block text-[#174733]">3 核對商品</strong>品項與新罐序號</li><li className="rounded-lg bg-[#f2f7f4] px-3 py-2"><strong className="block text-[#174733]">4 完成交付</strong>扣庫存留紀錄</li></ol><div><p className="text-xs font-medium text-[#2e7d4f]">本次領取人</p><h3 className="mt-1 text-lg font-semibold">{selected.customerName}{selected.petName ? ` · ${selected.petName}` : ""}</h3>
            <p className="mt-1 break-all font-mono text-xs text-zinc-600">預購編號 {selected.id}</p>
            <p className="mt-1 text-sm font-medium">預購品項 {selected.productLabel} × 1 罐</p>
            <p className="mt-1 text-sm text-zinc-500">{deliveryPriceLabel(selected)}{awaitingTopup ? (notice ? "" : "，尚待補款") : needsEmptyJar ? "，需確認收到實體空罐" : "，不需繳回空罐"}</p></div>
          {!available.length ? <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">暫無可交付庫存，請先補貨。</p> : null}
          {notice === "review" ? (
            <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              付款待核對，請勿再收款。{awaitingTopup ? "請先聯絡匠寵確認，暫緩交付。" : "原預購仍可依取貨方式交付。"}
            </p>
          ) : notice === "confirming" ? (
            <p role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              補款確認中，請勿再收款。顯示已補差額後再交付。
            </p>
          ) : notice === "restricted" ? (
            <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              測試環境未開放補款。{awaitingTopup ? "請暫緩交付。" : "請帶空罐領取。"}
            </p>
          ) : awaitingTopup ? <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {available.length ? "請客人回官方 LINE 補付 NT$30，付款完成後才能交付。" : "尚待補付 NT$30。補貨後再通知會員補款。"}
          </p> : null}
          {showForm ? <>
            {selected.requestedFlavourId && !requested && !stock ? (
              <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
                預購品項目前無法交付。請先與會員確認是否同意更換口味，再選擇實際交付品項。
              </p>
            ) : null}
            <label className="block text-sm font-medium">實際交付品項<select disabled={submitting} value={stock?.flavourId ?? ""} onChange={(event) => setChosenId(event.target.value)} className="mt-2 w-full rounded-xl border border-neutral-200 bg-white px-3 py-3 font-normal"><option value="">請選擇品項</option>{available.map((item) => <option key={item.flavourId} value={item.flavourId}>{formatFlavourLabel(item.name, item.weightGrams)}（庫存 {item.quantity}）</option>)}</select></label>
            {substituted ? (
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <input type="checkbox" disabled={submitting} checked={substitutionConfirmed} onChange={(event) => setSubstitutionConfirmed(event.target.checked)} className="mt-1 h-4 w-4 accent-[#2e7d4f]" />
                <span>會員已同意將「{selected.productLabel}」更換為「{product}」1 罐</span>
              </label>
            ) : null}
            <label className="block text-sm font-medium">新罐 8 位序號<input disabled={submitting || !stock} inputMode="numeric" maxLength={8} value={newSerial} onChange={(event) => setNewSerial(event.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="例如 12345678" className="mt-2 w-full rounded-xl border border-neutral-200 px-3 py-3 font-mono font-normal tracking-[0.18em]" /><span className="mt-1 block text-xs font-normal leading-5 text-zinc-500">登記後，這組序號會綁定此會員與本店。</span></label>
          </> : null}
          {needsEmptyJar ? <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#cfe0d6] bg-[#f2f7f4] px-4 py-3"><input disabled={submitting || !showForm || !stock} type="checkbox" checked={emptyJarConfirmed} onChange={(event) => setEmptyJarConfirmed(event.target.checked)} className="mt-1 h-4 w-4 accent-[#2e7d4f]" /><span><strong className="block text-sm">已收到客人的實體空罐</strong><span className="mt-1 block text-xs leading-5 text-zinc-500">只核對實物，不輸入或掃描舊罐序號。</span></span></label> : null}
          {showForm ? <>
            {canHandleMissingJar ? <div className="rounded-xl border border-amber-200 bg-amber-50 p-4"><p className="text-sm font-medium text-amber-950">客人沒有帶空罐？</p><p className="mt-1 text-xs leading-5 text-amber-800">{notice ? "可以保留訂單，下次帶空罐領取。" : "可保留訂單稍後領取，或補 NT$30 改為首罐價 NT$129。"}</p><div className="mt-3 flex gap-2"><button type="button" disabled={submitting} onClick={() => handleMissingJar("keep")} className="flex-1 rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-medium text-amber-950 disabled:opacity-50">保留下次領取</button>{!notice && <button type="button" disabled={submitting} onClick={() => handleMissingJar("topup")} className="flex-1 rounded-lg bg-amber-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">補付 NT$30</button>}</div></div> : null}
            {message ? <p aria-live="polite" className="rounded-xl bg-neutral-50 px-4 py-3 text-sm text-zinc-700">{message}</p> : null}
            {missing && !submitting ? <p id="delivery-hint" aria-live="polite" className="text-sm text-zinc-600">{missing}</p> : null}
            <button type="button" disabled={!canSubmit || submitting} aria-describedby={missing && !submitting ? "delivery-hint" : undefined} onClick={completeDelivery} className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#17613f] px-4 py-3 font-semibold text-white transition hover:bg-[#124e33] disabled:cursor-not-allowed disabled:bg-zinc-300">{submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CircleCheck className="h-4 w-4" />}{submitting ? "處理中…" : "確認交付並扣除庫存"}</button>
            <p className="text-xs leading-5 text-zinc-500">確認後會扣除本店庫存並留下交付紀錄。只有店家代收的款項才會進入店家對帳。</p>
          </> : null}
        </div> : null}
      </div>
    </section>
  );
}

function RefillWorkspaceInner({ account, dashboard, memberList }: RefillWorkspaceProps) {
  const router = useRouter();
  const [selectedId, setSelectedId] = useState(dashboard.transactions[0]?.id ?? null);
  const selected = dashboard.transactions.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    const refresh = () => router.refresh();
    const timer = window.setInterval(refresh, 30_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  return (
    <div className="min-h-screen bg-[#f7f8f7] text-zinc-900">
      <div className="md:flex md:min-h-screen">
        <InventorySideNav account={account} />
        <main className="min-w-0 flex-1 pb-24 md:pb-10">
          <header className="flex items-center justify-between border-b border-neutral-200 bg-white px-5 py-5 md:px-8"><div><p className="text-sm text-zinc-500">店家服務</p><h1 className="mt-1 text-2xl font-semibold text-[#173f2b]">換罐計畫</h1></div><PosPageTools account={account} /></header>
          <div className="mx-auto max-w-[1280px] space-y-5 px-4 py-5 md:px-8 md:py-7">
            <section className="rounded-[24px] border border-[#cfe0d6] bg-[#f2f7f4] p-5 md:flex md:items-center md:justify-between md:gap-6"><div><p className="text-lg font-semibold text-[#174733]">店員確認交付，會員自己在 LINE 完成序號登錄</p><p className="mt-2 text-sm leading-6 text-zinc-600">{dashboard.storeName || "本店"} 交付時先登記新罐的 8 位序號。會員領取後在 LINE 輸入同一組序號，驗證成功才會累積 1 點。</p></div></section>
            {!dashboard.storeReady ? <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5 text-sm leading-6 text-amber-900">本店尚未完成換罐計畫店家綁定，為避免顯示其他店家資料，交易紀錄已暫時隱藏。請聯絡匠寵客服完成設定。</section> : null}
            <DeliveryWorkspace dashboard={dashboard} />
            {memberList}
            <section aria-live="polite" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <SummaryCard label={`今日 LINE 入點（${dashboard.summary.todayLabel}）`} value={`${dashboard.summary.today} 筆`} note={`同步於 ${dashboard.summary.updatedAtLabel}`} />
              <SummaryCard label="近 30 日 LINE 入點" value={`${dashboard.summary.last30Days} 筆`} note={`${dashboard.summary.monthLabel}本月共 ${dashboard.summary.thisMonth} 筆`} />
              <SummaryCard label="本店可換庫存" value={`${dashboard.summary.availableStock} 份`} note={dashboard.inventory.length ? "每 30 秒自動同步" : "本店尚未設定可換內容"} />
            </section>
            <section className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,.65fr)]">
              <div className="space-y-5">
                <section className="rounded-[24px] border border-neutral-200 bg-white p-5">
                  <div className="flex items-center gap-3"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#eaf3ed] text-[#2e7d4f]"><PackageOpen className="h-5 w-5" /></span><div><h2 className="font-semibold">本店換罐內容</h2><p className="text-xs text-zinc-500">{dashboard.plan.flavourUpdateNote}</p></div></div>
                  <div className="mt-4 grid gap-2 sm:grid-cols-2">{dashboard.inventory.length ? dashboard.inventory.map((stock) => <div key={stock.id} className="flex items-center justify-between rounded-xl bg-neutral-50 px-4 py-3"><div><p className="font-medium">{stock.name}</p><p className="text-xs text-zinc-500">{formatRefillSize(stock.weightGrams)}</p></div><span className={stock.isAvailable && stock.quantity > 0 ? "text-sm font-semibold text-[#2e7d4f]" : "text-sm text-zinc-400"}>{stock.isAvailable && stock.quantity > 0 ? `${stock.quantity} 份` : "暫無庫存"}</span></div>) : <p className="text-sm text-zinc-500">目前尚未設定本店可換內容。</p>}</div>
                  <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 border-t border-neutral-100 pt-4 text-sm text-zinc-600"><span>每罐 +{dashboard.plan.pointsPerJar} 點</span><span>{dashboard.plan.pointsForDiscount} 點折 NT${dashboard.plan.discountAmount}</span><span>換罐價 NT${dashboard.plan.exchangePrice}</span></div>
                </section>
                <section className="overflow-hidden rounded-[24px] border border-neutral-200 bg-white">
                  <div className="flex items-center gap-3 border-b border-neutral-100 px-5 py-4"><History className="h-5 w-5 text-[#2e7d4f]" /><div><h2 className="font-semibold">本店 LINE 交易紀錄</h2><p className="text-xs text-zinc-500">會員在 LINE 輸入序號並成功集點後才會顯示，最多列出最新 100 筆。</p></div></div>
                  {dashboard.transactions.length ? <ul className="divide-y divide-neutral-100">{dashboard.transactions.map((item) => <li key={item.id}><button type="button" onClick={() => setSelectedId(item.id)} className={`grid w-full grid-cols-[74px_minmax(0,1fr)_auto] items-center gap-3 px-5 py-4 text-left transition ${selectedId === item.id ? "bg-[#f2f7f4]" : "hover:bg-neutral-50"}`}><span className="text-sm text-zinc-500">{item.occurredAtLabel}</span><span className="min-w-0"><strong className="block truncate font-medium">{item.customerName}</strong><span className="block truncate text-xs text-zinc-500">{[transactionProduct(item), item.codeMasked].filter(Boolean).join(" · ")}</span></span><span className="flex items-center gap-2 font-semibold text-[#2e7d4f]">+{item.points} 點<ChevronRight className="h-4 w-4" /></span></button></li>)}</ul> : <div className="px-5 py-12 text-center"><Box className="mx-auto h-8 w-8 text-zinc-300" /><p className="mt-3 text-sm text-zinc-500">本店目前還沒有 LINE 換罐交易。</p></div>}
                </section>
              </div>
              <div>{selected ? <TransactionDetail item={selected} /> : null}</div>
            </section>
          </div>
        </main>
      </div>
      <InventoryBottomNav />
    </div>
  );
}

type RefillWorkspaceProps = {
  account: PosAccount;
  dashboard: MerchantRefillDashboard;
  memberList: ReactNode;
};

export function RefillWorkspace(props: RefillWorkspaceProps) {
  return <RestockCartProvider><RefillWorkspaceInner {...props} /></RestockCartProvider>;
}
