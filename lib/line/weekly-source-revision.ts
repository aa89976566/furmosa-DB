import type {WeeklySources} from './weekly-sources';

export type WeeklySourceName='shopify'|'hq'|'supplier';

export type WeeklySourceReceipt={
  source:WeeklySourceName;
  revision:string;
  startsAt:number;
  scope:string;
  readOnly:boolean;
  verified:boolean;
};

export type WeeklySourceExpectation={
  startsAt:number;
  scope:string;
  revisions:Record<WeeklySourceName,string>;
};

const sourceNames:readonly WeeklySourceName[]=['shopify','hq','supplier'];
const text=(value:unknown):value is string=>
  typeof value==='string' && value.length>0 && value.trim()===value;

// Both the receipts and expectation must come from trusted server loaders.
// This boundary only prevents a caller from combining individually valid but
// differently-versioned Shopify, HQ and supplier snapshots for one campaign.
export function bindVerifiedWeeklySources(
  sources:WeeklySources,
  receipts:readonly WeeklySourceReceipt[],
  expected:WeeklySourceExpectation,
):WeeklySources|null {
  if (!sources || typeof sources!=='object' || !Array.isArray(receipts) ||
      !expected || typeof expected!=='object' ||
      !Number.isSafeInteger(expected.startsAt) || !text(expected.scope) ||
      !expected.revisions || typeof expected.revisions!=='object' ||
      !sourceNames.every(source=>text(expected.revisions[source])) ||
      receipts.length!==sourceNames.length) return null;

  const bySource=new Map<WeeklySourceName,WeeklySourceReceipt>();
  for (const receipt of receipts) {
    if (!receipt || typeof receipt!=='object' || !sourceNames.includes(receipt.source) ||
        bySource.has(receipt.source) || !text(receipt.revision) || !text(receipt.scope) ||
        !Number.isSafeInteger(receipt.startsAt) || receipt.readOnly!==true ||
        receipt.verified!==true) return null;
    bySource.set(receipt.source,receipt);
  }

  if (!sourceNames.every(source=>{
    const receipt=bySource.get(source);
    return receipt?.revision===expected.revisions[source] &&
      receipt.startsAt===expected.startsAt && receipt.scope===expected.scope;
  })) return null;

  return sources;
}
