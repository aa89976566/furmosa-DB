import {
  defaultTaipeiMonthToTodayInputs,
  parseTaipeiDateRange,
  previousTaipeiMonthInputs,
  taipeiDateInput,
} from '@/lib/taipei-date';
import type { StoreRedemptionReportFilter } from '@/lib/coupons/service';

export type StoreRedemptionReportParams = {
  from: string;
  to: string;
  storeSlug: string | null;
  storeLabel: string | null;
  filter: StoreRedemptionReportFilter | null;
  range: { start: Date; end: Date } | null;
  error: 'store' | 'dates' | null;
};

function pickParam(
  searchParams: Record<string, string | string[] | undefined>,
  key: string,
) {
  const v = searchParams[key];
  return typeof v === 'string' ? v.trim() : undefined;
}

export function buildStoreReportHref(input: {
  from: string;
  to: string;
  store?: string | null;
}) {
  const params = new URLSearchParams({ from: input.from, to: input.to });
  if (input.store) params.set('store', input.store);
  return `/admin/store-report?${params.toString()}`;
}

export function parseStoreRedemptionReportParams(
  searchParams: Record<string, string | string[] | undefined>,
  stores: { slug: string; name: string }[],
): StoreRedemptionReportParams {
  const defaults = defaultTaipeiMonthToTodayInputs();
  const fromInput = pickParam(searchParams, 'from') ?? defaults.from;
  const toInput = pickParam(searchParams, 'to') ?? defaults.to;
  const parsed = parseTaipeiDateRange(fromInput, toInput);
  const range = parsed && taipeiDateInput(parsed.start) === fromInput && taipeiDateInput(parsed.end) === toInput &&
    !Array.isArray(searchParams.from) && !Array.isArray(searchParams.to) ? parsed : null;

  const rawStore = pickParam(searchParams, 'store');
  const matchedStore = rawStore ? stores.find((s) => s.slug === rawStore) : null;
  const storeSlug = matchedStore?.slug ?? null;
  const storeLabel = matchedStore ? `${matchedStore.name}（${matchedStore.slug}）` : null;

  // 只有未指定或表單明確選「全部店家」時能跨店查詢。
  const invalidStore = searchParams.store !== undefined && searchParams.store !== '' && !matchedStore;
  const filter: StoreRedemptionReportFilter | null = range && !invalidStore ? {
    redeemedFrom: range.start,
    redeemedTo: range.end,
    storeId: storeSlug ?? undefined,
  } : null;

  return {
    from: fromInput,
    to: toInput,
    storeSlug,
    storeLabel,
    error: invalidStore ? 'store' : !range ? 'dates' : null,
    filter,
    range,
  };
}

export function storeReportQuickPresets(storeSlug: string | null) {
  const thisMonth = defaultTaipeiMonthToTodayInputs();
  const lastMonth = previousTaipeiMonthInputs();
  return [
    { key: 'this-month', label: '本月', ...thisMonth },
    { key: 'last-month', label: '上月', ...lastMonth },
  ].map((preset) => ({
    ...preset,
    href: buildStoreReportHref({
      from: preset.from,
      to: preset.to,
      store: storeSlug,
    }),
  }));
}
