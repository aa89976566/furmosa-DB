import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/shared/page-header';
import { SectionCard } from '@/components/shared/section-card';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { quizType } from '@/lib/line/campaigns/pet-quiz';
import { answers, choices, keyword } from '@/lib/line/campaigns/pet-quiz-cards';

export const dynamic = 'force-dynamic';

type Stats = {
  hosts: number; active_questions: number; entrants: number; respondents: number;
  relay: number; converted: number; follows: number; votes: number; correct: number;
  a: number; b: number; c: number; d: number;
};

export default async function PetQuizResults() {
  const user = await getCurrentUser();
  if (user?.role !== 'admin') notFound();

  // Only aggregated counts leave PostgreSQL. Replays share a primary key per question and player.
  const [s] = await prisma.$queryRaw<Stats[]>`
    WITH activity AS (
      SELECT new_status AS stage, entity_id AS code, actor_id AS player,
             metadata_json::jsonb AS data, created_at
      FROM status_audit_logs WHERE entity_type = ${quizType}
    ), hosts AS (
      SELECT code, data->>'pick' AS answer FROM activity WHERE stage = 'issued'
    ), first_guess AS (
      SELECT player AS guest, min(created_at) AS guessed FROM activity WHERE stage='answered' GROUP BY player
    )
    SELECT
      count(DISTINCT player) FILTER (WHERE stage='issued')::int AS hosts,
      count(DISTINCT a.code) FILTER (WHERE stage='entered')::int AS active_questions,
      count(DISTINCT player) FILTER (WHERE stage='entered')::int AS entrants,
      count(DISTINCT player) FILTER (WHERE stage='answered')::int AS respondents,
      count(DISTINCT player) FILTER (WHERE stage='entered' AND data->>'relay'='true')::int AS relay,
      count(DISTINCT player) FILTER (WHERE stage='issued' AND a.created_at > f.guessed)::int AS converted,
      count(DISTINCT player) FILTER (WHERE stage='followed')::int AS follows,
      count(*) FILTER (WHERE stage='answered')::int AS votes,
      count(*) FILTER (WHERE stage='answered' AND data->>'pick'=h.answer)::int AS correct,
      count(*) FILTER (WHERE stage='answered' AND data->>'pick'='A')::int AS a,
      count(*) FILTER (WHERE stage='answered' AND data->>'pick'='B')::int AS b,
      count(*) FILTER (WHERE stage='answered' AND data->>'pick'='C')::int AS c,
      count(*) FILTER (WHERE stage='answered' AND data->>'pick'='D')::int AS d
    FROM activity a LEFT JOIN hosts h ON h.code=a.code LEFT JOIN first_guess f ON f.guest=a.player
  `;
  const values = [s.a, s.b, s.c, s.d];
  const metrics = [
    ['出題人數', s.hosts], ['有朋友進場的題數', s.active_questions],
    ['受邀進場人數', s.entrants], ['作答人數', s.respondents],
    ['接力帶來的進場人數', s.relay], ['答完也出題的人數', s.converted],
    ['同期加好友人數', s.follows],
  ] as const;
  return (
    <>
      <PageHeader title="誰最懂我家這隻？" description={'LINE 活動累計成效 · 關鍵字「' + keyword + '」'} />
      <div className="space-y-5 p-4 sm:p-6">
        <SectionCard title="邀請成效" description="每項人數各自去重。朋友送出邀請碼才算進場，打開分享面板不計入。">
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {metrics.map(([label, count]) => (
              <div key={label} className="rounded-lg bg-muted p-4">
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="mt-1 text-2xl font-semibold tabular-nums">{count}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-sm text-muted-foreground">接力指朋友傳戰績後帶來的玩家。加好友僅計可配對到參與前後 30 分鐘的新增事件，排除解除封鎖。先加好友再玩可能漏計，亦無法確認加入原因。</p>
        </SectionCard>
        <SectionCard title="朋友怎麼猜" description={'每人每題計第一次，共 ' + s.votes + ' 次作答，猜中 ' + s.correct + ' 次。'}>
          {answers.map((answer, i) => <div key={answer} className="mb-3 flex items-center gap-3 text-sm">
            <span className="w-28">{answer}　{choices[answer].label}</span>
            <progress aria-label={choices[answer].label} className="h-3 min-w-0 flex-1 accent-amber-500" value={values[i]} max={s.votes || 1} />
            <span className="w-16 text-right tabular-nums">{values[i]} 次</span>
          </div>)}
        </SectionCard>
      </div>
    </>
  );
}
