import { prisma } from '@/lib/prisma';
import { canonicalPimNodeId, readProductionPim, type PimDisplay } from '@/lib/shopify/pim-read';

export async function ShopifyPimPanel({productId,tiers}:{productId:string;tiers:Array<{status:string;shopifyVariantId:string|null}>}) {
  const active=tiers.filter(t=>t.status!=='archived');
  const ids=active.map(t=>canonicalPimNodeId(t.shopifyVariantId??'','ProductVariant'));
  let pim: PimDisplay | null=null;
  let reason='規格未完整綁定，分類待核';
  if(ids.length && ids.every((id):id is string=>!!id) && new Set(ids).size===ids.length && ids.length<=500){
    const claims=await prisma.productPriceTier.findMany({where:{status:{not:'archived'},shopifyVariantId:{in:ids.flatMap(id=>[id,id.split('/').at(-1)!])}},select:{productId:true,shopifyVariantId:true}});
    if(claims.length===ids.length && claims.every(c=>c.productId===productId) && new Set(claims.map(c=>canonicalPimNodeId(c.shopifyVariantId??'','ProductVariant'))).size===ids.length){
      const entries=await readProductionPim(ids);
      const values=ids.map(id=>entries.get(id));
      if(values.every(v=>!!v) && new Set(values.map(v=>v?.productId)).size===1) pim=values[0]?.pim??null;
      reason='Shopify 分類尚未取得，或規格對應不同商品';
    }else reason='規格身分重複或有歧義，分類待核';
  }
  return <section aria-label="Shopify 商品分類" className="rounded-lg border border-border bg-card p-4 sm:p-5">
    <h2 className="text-lg font-bold">Shopify 商品分類</h2>
    <p className="mb-3 text-xs text-muted-foreground">唯讀，依已綁定規格與官網分類同步；不影響庫存、成本或售價。</p>
    {pim?<dl className="grid gap-3 text-sm sm:grid-cols-2">
      {[
        ['主要用途',pim.family],['細分類',pim.subtypes.join('、')||'待核'],['受眾',pim.audience],['物種',pim.species.join('、')||(pim.audience==='人用'?'不適用':'待核')],
        ['年齡',[pim.age,...pim.ageTags].join('｜')],['體型',[pim.body,...pim.sizeTags].join('｜')],
      ].map(([label,value])=><div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{value}</dd></div>)}
    </dl>:<p className="text-sm text-muted-foreground">{reason}</p>}
  </section>;
}
