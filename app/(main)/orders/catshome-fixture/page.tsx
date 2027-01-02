import { CATSHOME_FIXTURE_ENTITY, CATSHOME_FIXTURE_GROUPS, fixtureEntityId, fixtureProgress, type FixtureGroup, type FixtureStatus } from '@/lib/shopify/catshome-fixture-ledger';
import { withCatshomeFixtureDb } from './fixture-data';
import { recordCatshomeFixtureStatus } from './actions';

export const dynamic = 'force-dynamic';
const GROUP: Record<FixtureGroup,string> = { 'vendor-direct':'合成廠商直寄貨件', 'local-warehouse':'合成本地貨件' };
const STATUS: Record<FixtureStatus,string> = {
  PENDING:'待處理', VENDOR_ACKNOWLEDGED:'已記錄廠商確認', LOCAL_READY:'已記錄本地備貨',
  DISPATCH_RECORDED:'已記錄模擬寄出', DELIVERY_RECORDED:'已記錄模擬送達',
};
const RESULT: Record<string,string> = {saved:'合成貨件狀態已個別記錄。',stale:'版本已變更或狀態無法前進，未新增記錄。',blocked:'未新增記錄，請重新核對。'};

export default async function CatshomeFixturePage({ searchParams }: {searchParams: Promise<{result?:string}>}) {
  const groups=await withCatshomeFixtureDb(async (db,actorId)=>Promise.all(CATSHOME_FIXTURE_GROUPS.map(async group=>{
    const events=await db.statusAuditLog.findMany({where:{entityType:CATSHOME_FIXTURE_ENTITY,entityId:fixtureEntityId(actorId,group)},take:4});
    return {group,progress:fixtureProgress(group,actorId,events)};
  })));
  const result=(await searchParams)?.result;
  return <section className="mx-auto max-w-3xl space-y-4 p-4" aria-label="貓砂混單隔離操作驗收">
    <h1 className="text-xl font-semibold">貓砂混單｜CI 合成貨件狀態驗收</h1>
    <p className="rounded-md border p-3 text-sm text-destructive">僅拋棄式 CI 資料庫的合成記錄。沒有真實訂單、付款、庫存、寄送或 Shopify 履約寫入。</p>
    {result && Object.prototype.hasOwnProperty.call(RESULT,result) && <p role="status">{RESULT[result]}</p>}
    {groups.map(({group,progress})=><section key={group} aria-label={GROUP[group]} className="min-w-0 space-y-2 rounded-lg border p-3">
      <h2 className="font-semibold">{GROUP[group]}</h2>
      {progress ? <>
        <p>狀態：<strong data-testid={group+'-status'}>{STATUS[progress.status]}</strong></p>
        <p className="text-sm text-muted-foreground">合成記錄版本：{progress.revision}</p>
        {progress.next && <form action={recordCatshomeFixtureStatus}>
          <input type="hidden" name="group" value={group} />
          <input type="hidden" name="revision" value={progress.revision} />
          <input type="hidden" name="status" value={progress.next} />
          <button type="submit" className="w-full rounded-md border px-3 py-2 text-sm sm:w-auto">記錄：{STATUS[progress.next]}</button>
        </form>}
      </> : <p className="text-destructive">記錄衝突，阻擋更新。</p>}
    </section>)}
  </section>;
}
