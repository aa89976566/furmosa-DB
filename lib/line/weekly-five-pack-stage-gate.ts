import {
  runFivePackCheckoutGate,
  type FivePackCheckoutGateResult,
} from './weekly-five-pack-checkout-gate';
import type {CartLine, PricingLine, Rule} from './weekly-five-pack';

export type FivePackStage='add'|'quantity'|'checkout'|'order';

type ExpectedRule={id:string;revision:string};
export type TrustedFivePackSnapshot={
  stage:FivePackStage;
  lines:readonly CartLine[];
  rule:Rule|null;
  expected:ExpectedRule;
  now:number;
};
type FrozenPricingLine=Readonly<PricingLine>;
type TrustedLoader=(stage:FivePackStage)=>Promise<TrustedFivePackSnapshot|null>;

const stages=new Set<FivePackStage>(['add','quantity','checkout','order']);

// Every action must load its own current server snapshot. Callers must not pass
// a Decision or quote from an earlier action into this boundary.
export async function recheckFivePackStage<T>(
  stage:FivePackStage,
  load:TrustedLoader,
  calculate:(items:readonly FrozenPricingLine[])=>T,
):Promise<FivePackCheckoutGateResult<T>> {
  if (!stages.has(stage)) return {kind:'hold'};

  let snapshot:TrustedFivePackSnapshot|null;
  try {
    snapshot=await load(stage);
  } catch {
    return {kind:'hold'};
  }
  if (!snapshot || snapshot.stage!==stage) return {kind:'hold'};

  return runFivePackCheckoutGate(
    snapshot.lines,
    snapshot.rule,
    snapshot.expected,
    snapshot.now,
    calculate,
  );
}
