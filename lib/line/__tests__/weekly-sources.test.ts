import assert from 'node:assert/strict';
import { it } from 'node:test';
import { auditWeeklySources, type WeeklySources } from '../weekly-sources';

const start = Date.UTC(2026, 11, 14, 1);
const week = 604800000;
const barcode = '0000000000001';
const variant = {
  legacyResourceId: '51', title: '120 g', price: '100.00', availableForSale: true, inventoryQuantity: 3,
  product: { legacyResourceId: '5', title: 'SUISA 模擬品', vendor: 'SUISA', productType: 'care',
    status: 'ACTIVE', onlineStoreUrl: 'https://example.invalid/test' },
  barcodes: { nodes: [{ value: barcode }] },
  inventoryItem: { tracked: true, unitCost: { amount: '60.000', currencyCode: 'TWD' } },
};
const tier = { variantId: '51', status: 'active', productStatus: 'active', cost: 60,
  price: 100, unit: '件', unitQty: 1, weightGrams: 120, policy: 'variant', pooled: false };
const quote = {
  productId: '5', variantId: '51', productTitle: variant.product.title, variantTitle: variant.title,
  reference: 'test', validFrom: start, validUntil: start + week, currency: 'TWD', cost: '60',
  floor: '90', floorRequired: false, barcode, unit: '件', unitQty: 1, weightGrams: 120,
  stockVerified: true, packCostVerified: true, discountApproved: true, poolVerified: false,
  expenses: { payment: '1.50', shipping: 10, packing: 2, commission: 0, other: 0 },
};
const campaigns = { startsAt: start, checked: true, excludedProducts: [], excludedVariants: [], fivePackProducts: [] };
const base: WeeklySources = {
  currency: 'TWD', variants: [variant], tiers: [tier], terms: [quote], campaigns,
  previous: { startsAt: start - week, productIds: [] }, salesComplete: true, sales: [],
};
const run = (patch: Partial<WeeklySources> = {}) => auditWeeklySources({...base, ...patch}, start, start)!;
function blocked(patch: Partial<WeeklySources>, reason: string) {
  const result = run(patch);
  assert.deepEqual(result.picks, []);
  assert.deepEqual(result.economics, []);
  assert.ok(result.excluded[0].reasons.includes(reason), result.excluded[0].reasons.join(','));
}
it('joins exact variants and separates internal contribution from the four public pick fields', () => {
  const r = run();
  assert.deepEqual(r.picks, [{productId:'5', variantId:'51', price:10000, sale:9000}]);
  assert.deepEqual(r.economics, [{variantId:'51', spread:3000, variableCost:7350, contribution:1650}]);
  for (const expenses of [null, {...quote.expenses, other:null}, {...quote.expenses, payment:'1.501'}]) {
    const e = run({terms:[{...quote, expenses}]}).economics[0];
    assert.equal(e.variableCost, null);
    assert.equal(e.contribution, null);
  }
});
it('does not trust SKU, ambiguous tiers, archived products or stale prices', () => {
  blocked({tiers:[{...tier,variantId:'52'}]}, 'HQ 缺漏');
  blocked({tiers:[tier,tier]}, 'HQ 重複');
  blocked({tiers:[{...tier,productStatus:'draft'}]}, 'HQ 未啟用');
  blocked({tiers:[{...tier,price:101}]}, '幣別或售價待核');
  blocked({variants:[variant,variant]}, '規格重複');
});
it('rejects cost conflicts, invalid decimals, missing unit costs and FX', () => {
  blocked({tiers:[{...tier,cost:60.01}]}, '成本衝突');
  blocked({terms:[{...quote,cost:61}]}, '報價成本待核');
  for (const cost of [null,0,'60.001','6e1',-1]) blocked({tiers:[{...tier,cost}]}, '單包成本缺漏');
  blocked({currency:'USD'}, '幣別或售價待核');
});
it('never waives the SUISA floor or mixes singles, pairs, trials, grams and mL', () => {
  blocked({terms:[{...quote,floor:null}]}, '品牌底價未核');
  blocked({terms:[{...quote,floor:100}]}, '低於品牌底價');
  for (const change of [{variantTitle:'120 mL'},{variantTitle:'試用'},{unitQty:2},
    {barcode:'0000000000002'},{productId:'7'},{packCostVerified:false},{weightGrams:100}])
    blocked({terms:[{...quote,...change}]}, '規格或組合待核');
  blocked({variants:[{...variant,barcodes:{nodes:[]}}]}, '條碼待核');
  blocked({variants:[variant,{...variant,legacyResourceId:'52'}]}, '條碼待核');
});
it('requires a single authorized quote covering the campaign through the exclusive end', () => {
  for (const terms of [[],[quote,quote],[{...quote,discountApproved:false}],
    [{...quote,validFrom:start+1}],[{...quote,validUntil:start+week-1}]])
    blocked({terms}, '報價或折扣授權待核');
  assert.equal(auditWeeklySources(base,start,start+week), null);
  assert.equal(auditWeeklySources(base,start,start+week-1)?.picks.length,1);
});
it('checks shared inventory, stock confirmation and sellable status', () => {
  for (const t of [{...tier,pooled:true},{...tier,policy:'shared'}]) {
    blocked({tiers:[t]}, '共庫待核');
    assert.equal(run({tiers:[t],terms:[{...quote,poolVerified:true}]}).picks.length,1);
  }
  blocked({terms:[{...quote,stockVerified:false}]}, '庫存待核');
  blocked({variants:[{...variant,inventoryQuantity:0}]}, '未上架或無庫存');
  blocked({variants:[{...variant,availableForSale:false}]}, '未上架或無庫存');
});
it('rejects unresolved campaign scope, five-pack and existing promotions', () => {
  for (const c of [null,{...campaigns,checked:false},{...campaigns,startsAt:start-week}])
    blocked({campaigns:c}, '活動範圍待核');
  for (const c of [{...campaigns,excludedProducts:['5']},{...campaigns,excludedVariants:['51']}])
    blocked({campaigns:c}, '其他活動排除');
  blocked({campaigns:{...campaigns,fivePackProducts:['5']}}, '五包九折範圍未排除');
});
it('requires complete sales and previous-week IDs, and rotates by product', () => {
  blocked({salesComplete:false}, '銷量待核');
  const sale = {product_id:'5',product_variant_id:'51',net_items_sold:'1'};
  blocked({sales:[sale,sale]}, '銷量待核');
  blocked({sales:[{...sale,product_id:'6'}]}, '銷量待核');
  for (const previous of [null,{startsAt:start,productIds:[]},{startsAt:start-week,productIds:['bad']}]) {
    assert.equal(run({previous}).missingHistory,true);
    assert.deepEqual(run({previous}).picks,[]);
  }
  assert.deepEqual(run({previous:{startsAt:start-week,productIds:['5']}}).resting,['51']);
});
