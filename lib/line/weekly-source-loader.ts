import type {WeeklySources} from './weekly-sources';
import {
  bindVerifiedWeeklySources,
  type WeeklySourceExpectation,
  type WeeklySourceReceipt,
} from './weekly-source-revision';

type ShopifyData=Pick<WeeklySources,
  'currency'|'variants'|'sales'|'salesComplete'|'previous'|'campaigns'>;
type HqData=Pick<WeeklySources,'tiers'>;
type SupplierData=Pick<WeeklySources,'terms'>;

type LoadedSource<T>={receipt:WeeklySourceReceipt;data:T};

export type WeeklySourceLoaders={
  shopify:()=>Promise<LoadedSource<ShopifyData>>;
  hq:()=>Promise<LoadedSource<HqData>>;
  supplier:()=>Promise<LoadedSource<SupplierData>>;
};

const record=(value:unknown):value is Record<string,unknown>=>
  value!==null && typeof value==='object';

const nullableRecord=(value:unknown)=>value===null || record(value);

const exactOwnKeys=(value:Record<string,unknown>,allowed:readonly string[])=>{
  const keys=Reflect.ownKeys(value);
  return keys.length===allowed.length &&
    keys.every(key=>typeof key==='string' && allowed.includes(key)) &&
    allowed.every(key=>{
      const descriptor=Object.getOwnPropertyDescriptor(value,key);
      return descriptor?.enumerable===true && 'value' in descriptor;
    });
};

const shopifyKeys=['currency','variants','sales','salesComplete','previous','campaigns'] as const;
const hqKeys=['tiers'] as const;
const supplierKeys=['terms'] as const;

export async function loadVerifiedWeeklySources(
  loaders:WeeklySourceLoaders,
  expected:WeeklySourceExpectation,
):Promise<WeeklySources|null> {
  try {
    const capturedExpected:WeeklySourceExpectation={
      startsAt:expected.startsAt,
      scope:expected.scope,
      revisions:{
        shopify:expected.revisions.shopify,
        hq:expected.revisions.hq,
        supplier:expected.revisions.supplier,
      },
    };
    const [shopify,hq,supplier]=await Promise.all([
      loaders.shopify(),loaders.hq(),loaders.supplier(),
    ]);
    if (!record(shopify) || !record(hq) || !record(supplier) ||
        !record(shopify.data) || !record(hq.data) || !record(supplier.data) ||
        !exactOwnKeys(shopify.data,shopifyKeys) || !exactOwnKeys(hq.data,hqKeys) ||
        !exactOwnKeys(supplier.data,supplierKeys) ||
        shopify.receipt?.source!=='shopify' || hq.receipt?.source!=='hq' ||
        supplier.receipt?.source!=='supplier' ||
        typeof shopify.data.currency!=='string' || !shopify.data.currency.trim() ||
        !Array.isArray(shopify.data.variants) || !Array.isArray(shopify.data.sales) ||
        typeof shopify.data.salesComplete!=='boolean' ||
        !nullableRecord(shopify.data.previous) || !nullableRecord(shopify.data.campaigns) ||
        !Array.isArray(hq.data.tiers) || !Array.isArray(supplier.data.terms)) return null;

    const sources:WeeklySources={
      ...shopify.data,
      ...hq.data,
      ...supplier.data,
    };
    return bindVerifiedWeeklySources(
      sources,
      [shopify.receipt,hq.receipt,supplier.receipt],
      capturedExpected,
    );
  } catch {
    return null;
  }
}
