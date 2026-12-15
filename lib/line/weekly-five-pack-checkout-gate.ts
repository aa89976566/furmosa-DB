import {
  prepareFivePackPricing,
  type CartLine,
  type PricingLine,
  type Rule,
} from './weekly-five-pack';

type ExpectedRule={id:string;revision:string};
type FrozenPricingLine=Readonly<PricingLine>;
export type FivePackCheckoutGateResult<T>=
  | {kind:'hold'}
  | {kind:'weekly-review';eligibleQuantity:number}
  | {kind:'ready';eligibleQuantity:number;quote:T};

// This is the only handoff allowed to call the existing five-pack calculator.
// A weekly-only or unverified cart never exposes partial pricing lines to it.
export function runFivePackCheckoutGate<T>(
  lines:readonly CartLine[],
  rule:Rule|null,
  expected:ExpectedRule,
  now:number,
  calculate:(items:readonly FrozenPricingLine[])=>T,
):FivePackCheckoutGateResult<T> {
  const decision=prepareFivePackPricing(lines,rule,expected,now);
  if (decision.kind!=='ready') return decision;

  const items=Object.freeze(decision.items.map((item)=>Object.freeze({...item})));
  return {
    kind:'ready',
    eligibleQuantity:decision.eligibleQuantity,
    quote:calculate(items),
  };
}

