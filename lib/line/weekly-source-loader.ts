import {types} from 'node:util';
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

// Copy only the trusted loaders' plain data contract. Never execute an accessor
// or proxy trap, normalize a malformed tree, or freeze loader-owned objects.
function detachData(value:unknown,ancestors=new WeakSet<object>()):unknown {
  if(value===null || typeof value==='string' || typeof value==='boolean' ||
      (typeof value==='number' && Number.isFinite(value))) return value;
  if(typeof value!=='object' || types.isProxy(value) || ancestors.has(value))
    throw new Error('Invalid weekly source data');
  const prototype=Object.getPrototypeOf(value);
  const array=Array.isArray(value);
  if(array ? prototype!==Array.prototype : prototype!==Object.prototype && prototype!==null)
    throw new Error('Invalid weekly source prototype');
  const keys=Reflect.ownKeys(value);
  // Check cardinality first: a huge sparse array must not trigger a length-sized loop.
  if(array && keys.length!==value.length+1) throw new Error('Invalid weekly source array');
  const copy:object=array ? [] : Object.create(prototype);
  ancestors.add(value);
  try {
    const copyField=(key:string)=>{
      const descriptor=Object.getOwnPropertyDescriptor(value,key);
      if(!descriptor?.enumerable || !('value' in descriptor))
        throw new Error('Invalid weekly source descriptor');
      Object.defineProperty(copy,key,{value:detachData(descriptor.value,ancestors),enumerable:true});
    };
    if(array) {
      for(let index=0;index<value.length;index++) copyField(String(index));
    } else {
      for(const key of keys) {
        if(typeof key!=='string') throw new Error('Invalid weekly source key');
        copyField(key);
      }
    }
    return Object.freeze(copy);
  } finally {
    ancestors.delete(value);
  }
}

async function capture<T>(loader:()=>Promise<LoadedSource<T>>):Promise<LoadedSource<T>> {
  const pending=loader();
  if(!types.isPromise(pending) || types.isProxy(pending) ||
      Object.getPrototypeOf(pending)!==Promise.prototype || Object.hasOwn(pending,'constructor'))
    throw new Error('Invalid weekly source promise');
  // Capture at this individual Promise continuation, not after Promise.all.
  // The trusted loader owns the value until that continuation runs; this is
  // not proof of its provenance or of any earlier state at resolve().
  return detachData(await pending) as LoadedSource<T>;
}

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
      capture(()=>loaders.shopify()),capture(()=>loaders.hq()),capture(()=>loaders.supplier()),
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
      Object.freeze(sources),
      [shopify.receipt,hq.receipt,supplier.receipt],
      capturedExpected,
    );
  } catch {
    return null;
  }
}
