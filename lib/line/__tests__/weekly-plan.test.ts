import assert from 'node:assert/strict';
import { it } from 'node:test';
import { planWeeklyOffers, type OfferInput } from '../weekly-plan';

const start = Date.UTC(2026,11,14,1);
const base: OfferInput = {
  productId: '1', variantId: '11', category: 'care', price: 10000, cost: 6000,
  stock: 5, netSales: 0, active: true, costVerified: true, hqMatches: 1,
  termsVerified: true, blocked: false, fivePack: false, floorRequired: false, floor: null,
};
const plan = (patch: Partial<OfferInput>) => planWeeklyOffers([{...base,...patch}],[],start,start)!;
it('includes exactly $30 and no cost fields in picks', () => {
  assert.deepEqual(plan({}).picks,[{productId:'1',variantId:'11',price:10000,sale:9000}]);
  assert.equal(plan({cost:6001}).picks.length,0);
});
it('excludes SUISA at the retail floor even when gross spread passes', () => {
  for (const [price,cost] of [[300,195],[280,182],[350,228],[290,189]]) {
    assert.equal(plan({price:price*100,cost:cost*100,floor:price*100,floorRequired:true}).picks.length,0);
  }
  assert.equal(plan({floorRequired:true}).picks.length,0);
  assert.equal(plan({floor:9000,floorRequired:true}).picks.length,1);
});
it('blocks missing or conflicting data, unavailable items and existing campaigns', () => {
  for (const x of [{cost:null},{stock:0},{costVerified:false},{hqMatches:2},{hqMatches:0},
    {active:false},{termsVerified:false},{blocked:true},{fivePack:true},{price:NaN}]) {
    assert.equal(plan(x).eligibleVariantIds.length,0);
  }
  assert.equal(planWeeklyOffers([base,base],[],start,start)!.picks.length,0);
});
it('rotates products but preserves eligible variants, prioritizes category breadth and caps at four', () => {
  const rows = ['1','1','2','3','4','5','6'].map((productId,i)=>({...base,productId,
    variantId:String(i+10),category:i===6?'toy':'care',netSales:i}));
  const r = planWeeklyOffers(rows,['2'],start,start)!;
  assert.equal(r.eligibleVariantIds.length,7);
  assert.deepEqual(r.picks.map(x=>x.productId),['1','6','3','4']);
  assert.equal(planWeeklyOffers(rows,null,start,start)!.picks.length,0);
});
it('rejects early, expired and misaligned campaigns', () => {
  for (const now of [start-1,start+604800000]) assert.equal(planWeeklyOffers([base],[],start,now),null);
  assert.equal(planWeeklyOffers([base],[],start+1,start+1),null);
  assert.equal(plan({}).status,'draft');
});

it('records all internal rejection reasons without leaking them into picks', () => {
  const r = plan({floorRequired:true, floor:10000, hqMatches:0, fivePack:true});
  assert.deepEqual(r.excluded[0].reasons, ['HQ 對應不唯一','五包九折範圍未排除','低於品牌底價']);
  assert.deepEqual(r.picks, []);
  assert.deepEqual(planWeeklyOffers([base],['1'],start,start)!.resting,['11']);
});
it('keeps the same revision on retry, changing it when price or week changes', () => {
  const r = plan({});
  assert.equal(plan({cost:5000}).revision, r.revision);
  assert.notEqual(plan({price:11000}).revision,r.revision);
  const next = start + 604800000;
  assert.notEqual(planWeeklyOffers([base],[],next,next)!.revision,r.revision);
});
