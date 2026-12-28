import assert from 'node:assert/strict';
import test from 'node:test';
import { merchantTierSaleQuotes } from '@/lib/merchant-tier-sale-quote';
import { unitPriceForTierSale } from '@/lib/merchant-product-tier';

const tiers = [
  { id: 't30', weightGrams: 30, unit: 'g', unitQty: 30, price: 90, notes: null },
  { id: 't50', weightGrams: 50, unit: 'g', unitQty: 50, price: 150, notes: null },
];
const stocks = [
  {tierId:'t30',label:'30g',quantity:0},
  {tierId:'t50',label:'50g',quantity:1},
];
const rule = {suggestedPrice:90,commissionMode:'percent',commissionValue:20};
test('HQ quotes match POS per weight and do not multiply a single legacy merchant price across tiers',()=>{
  const q = merchantTierSaleQuotes(tiers,stocks,rule);
  assert.deepEqual(q.map(x=>[x.unitPrice,x.commissionPerUnit,x.companyRevenuePerUnit]),[[90,18,72],[150,30,120]]);
  for (const x of q) assert.equal(x.unitPrice,unitPriceForTierSale(tiers,x.tierId,{suggestedPrice:90,hasMerchantRule:true}));
});
test('single-tier uses negotiated merchant amount and fixed commission',()=>{
  const [q]=merchantTierSaleQuotes([tiers[1]!],[stocks[1]!],{suggestedPrice:140,commissionMode:'amount',commissionValue:25});
  assert.deepEqual([q!.unitPrice,q!.commissionPerUnit,q!.companyRevenuePerUnit],[140,25,115]);
});
test('fractional commission is not rounded before settlement',()=>{
  const [q]=merchantTierSaleQuotes([{...tiers[0]!,price:216}], [stocks[0]!],{suggestedPrice:216,commissionMode:'percent',commissionValue:30});
  assert.equal(q!.commissionPerUnit,64.8);
  assert.equal(q!.companyRevenuePerUnit,151.2);
});
test('legacy stock is priced as default and explicitly labelled, unknown stock tier is not guessed',()=>{
  const q=merchantTierSaleQuotes(tiers,[{tierId:'',label:'未分規格',quantity:2},{tierId:'missing',label:'規格',quantity:1}],rule);
  assert.equal(q[0]!.unitPrice,90);
  assert.match(q[0]!.label,/預設 30g/);
  assert.equal(q[1]!.unitPrice,null);
});
test('missing rules do not imply zero commission or a confirmed sale price',()=>{
  assert.deepEqual(merchantTierSaleQuotes(tiers,stocks,null).map(x=>[x.unitPrice,x.commissionPerUnit,x.companyRevenuePerUnit]),[[null,null,null],[null,null,null]]);
});
test('rule with no price tiers retains the negotiated legacy price',()=>{
  const [q]=merchantTierSaleQuotes([],[{tierId:'',label:'預設',quantity:1}],rule);
  assert.deepEqual([q!.unitPrice,q!.commissionPerUnit,q!.companyRevenuePerUnit],[90,18,72]);
});
