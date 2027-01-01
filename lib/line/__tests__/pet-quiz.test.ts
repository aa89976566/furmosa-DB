import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FURMOSA_OFFICIAL_LINE_CHAT_URL, FURMOSA_OFFICIAL_LINE_URL } from '../official-line.ts';
import { isQuizInput, noteQuizFollow, playPetQuiz, quizType } from '../campaigns/pet-quiz.ts';
import { answers, choices, entryUrl, keyword, marker } from '../campaigns/pet-quiz-cards.ts';

type Row = {
  id: string; entityType: string; entityId: string; newStatus: string;
  actorId: string; metadataJson: string | null; createdAt: Date;
};
type Where = {
  entityType: string; actorId?: string; entityId?: string; newStatus: string | { in: string[] };
  createdAt?: { gte: Date; lte: Date };
};

function session() {
  const events = new Map<string, Row>();
  const rows = () => [...events.values()];
  const stage = (key: string) => rows().filter(r => r.newStatus === key);
  function filter(w: Where) {
    return rows().filter(r => r.entityType === w.entityType && (!w.actorId || r.actorId === w.actorId)
      && (!w.entityId || r.entityId === w.entityId)
      && (typeof w.newStatus === 'string' ? r.newStatus === w.newStatus : w.newStatus.in.includes(r.newStatus))
      && (!w.createdAt || (r.createdAt >= w.createdAt.gte && r.createdAt <= w.createdAt.lte)));
  }
  const statusAuditLog = {
    async createMany({ data, skipDuplicates }: { data: Omit<Row, 'createdAt'>[]; skipDuplicates: boolean }) {
      assert.equal(skipDuplicates, true);
      assert.equal(data[0].entityType, quizType);
      if (events.has(data[0].id)) return { count: 0 };
      events.set(data[0].id, { ...data[0], createdAt: new Date() });
      return { count: 1 };
    },
    async findUnique({ where }: { where: { id: string } }) { return events.get(where.id) ?? null; },
    async findFirst({ where }: { where: Where }) { return filter(where).at(-1) ?? null; },
    async groupBy({ where }: { where: Where }) {
      const hits = filter(where);
      return [...new Set(hits.map(r => r.metadataJson))].map(metadataJson => ({
        metadataJson, _count: { _all: hits.filter(r => r.metadataJson === metadataJson).length },
      }));
    },
  };
  const db = { statusAuditLog } as unknown as Parameters<typeof playPetQuiz>[0];
  const send = (userId: string, value: string, source = 'user') =>
    playPetQuiz(db, { userId, source, kind: value.startsWith(marker) ? 'postback' : 'text', value },
      'https://store.example/line/events/xmas26-door.jpg');
  return { db, stage, rows, send };
}

function invitation(message: unknown) {
  const raw = JSON.stringify(message);
  assert.ok(raw.includes(FURMOSA_OFFICIAL_LINE_URL));
  const links = [...raw.matchAll(/"uri":"(https:\/\/line\.me\/R\/share\?text=[^"]+)"/g)];
  assert.equal(links.length, 1);
  assert.ok(links[0][1].length <= 1000);
  const text = new URL(links[0][1]).searchParams.get('text')!;
  const link = new URL(text.split('\n').at(-1)!);
  assert.equal(link.origin + link.pathname, FURMOSA_OFFICIAL_LINE_CHAT_URL);
  const words = decodeURIComponent(link.search.slice(1));
  assert.match(words, /^我(來猜|接力) [\w-]{12}$/);
  return { text, words, code: words.slice(4) };
}

test('private keyword and scoped postbacks only, no intercepts for Christmas, chat or purchases', async () => {
  const { rows, send } = session();
  assert.equal(decodeURIComponent(new URL(entryUrl).search.slice(1)), keyword);
  for (const word of ['聖誕回家測驗', 'jd=fm_xmas26&pick=A', '我來猜', 'A', '結帳', '換罐', '買零食', '我想玩毛孩默契']) {
    assert.equal(isQuizInput('text', word), false);
    assert.equal(isQuizInput('postback', word), false);
  }
  assert.equal(await send('someone', keyword, 'group'), null);
  assert.equal(await send('someone', marker + 'make:A', 'room'), null);
  assert.equal(await send('', keyword), null);
  assert.equal(rows().length, 0);
  const intro = await send('someone', ' 毛孩默契 ');
  assert.equal(intro?.type, 'flex');
  assert.equal(JSON.stringify(intro).match(/"type":"postback"/g)?.length, 4);
  assert.equal(JSON.stringify(intro).includes('"uri"'), false);
});

test('each of the sixteen pairs scores once, conceals the key in invitations and works via relay', async () => {
  for (const answer of answers) for (const guess of answers) {
    const { send, stage, rows } = session();
    const host = await send('fixture-host', marker + 'make:' + answer);
    const invite = invitation(host);
    assert.match(invite.words, /^我來猜 /);
    const question = await send('fixture-friend', invite.words);
    const raw = JSON.stringify(question);
    assert.equal(raw.match(/"type":"postback"/g)?.length, 4);
    assert.ok(!raw.includes('朋友選') && !raw.includes(choices[answer].line));
    assert.ok(raw.includes(marker + 'guess:' + invite.code + ':' + guess));
    const result = await send('fixture-friend', marker + 'guess:' + invite.code + ':' + guess);
    assert.equal(JSON.stringify(result).includes('猜中了！是自己人'), answer === guess);
    assert.ok(JSON.stringify(result).includes('朋友選 ' + answer));
    const relay = invitation(result);
    assert.equal(relay.words, '我接力 ' + invite.code);
    for (const c of Object.values(choices)) {
      assert.ok(!invite.text.includes(c.label) && !relay.text.includes(c.label));
    }
    await send('fixture-next', relay.words);
    assert.equal(stage('entered')[1].metadataJson, '{"relay":true}');
    await send('fixture-next', marker + 'guess:' + invite.code + ':' + answer);
    const scores = await send('fixture-host', marker + 'score:' + invite.code);
    assert.ok(JSON.stringify(scores).includes('2 人作答，' + (answer === guess ? '2' : '1') + ' 人猜中'));
    for (const card of [host, question, result, scores]) {
      assert.ok(Buffer.byteLength(JSON.stringify(card)) < 30000);
      assert.ok(!JSON.stringify(card).includes('fixture-'));
    }
    assert.ok(!JSON.stringify(rows()).includes('fixture-'));
    assert.ok(!JSON.stringify(rows()).includes('我接力'));
    const next = invitation(await send('fixture-friend', marker + 'make:' + answer));
    assert.notEqual(next.code, invite.code);
  }
});

test('parallel webhooks, repeated invitations, host self-votes, missing entry and forged scores', async () => {
  const { send, stage } = session();
  const issued = await Promise.all([send('owner', marker + 'make:C'), send('owner', marker + 'make:C')]);
  const { code, words } = invitation(issued[0]);
  assert.equal(code, invitation(issued[1]).code);
  assert.equal(stage('issued').length, 1);
  const guess = marker + 'guess:' + code + ':';
  await send('owner', words);
  await send('owner', guess + 'C');
  await send('guest', guess + 'D');
  assert.equal(stage('answered').length + stage('entered').length, 0);
  for (const bad of [marker + 'score:' + code, marker + 'make:Z', guess + 'D:extra', marker + 'join:bad']) {
    assert.ok(JSON.stringify(await send('guest', bad)).includes('這個邀請打不開'));
  }
  await send('guest', words);
  await send('guest', '我接力 ' + code);
  const pair = await Promise.all([send('guest', guess + 'A'), send('guest', guess + 'C')]);
  assert.ok(pair.every(card => JSON.stringify(card).includes('你猜 A')));
  assert.equal(stage('answered').length, 1);
  assert.equal(stage('entered').length, 1);
  assert.equal(stage('entered')[0].metadataJson, null);
  assert.ok(JSON.stringify(await send('owner', words)).includes('1 人作答，0 人猜中'));
});

test('count only explicit new follows near participation, never an unblock, unknown or unrelated follow', async () => {
  const { send, stage, db } = session();
  const before = Date.now() - 3000;
  await noteQuizFollow(db, 'early', false, before);
  await noteQuizFollow(db, 'expired', false, before - 31 * 60 * 1000);
  await noteQuizFollow(db, 'unrelated', false);
  assert.equal(stage('followed').length, 0);
  await send('early', keyword);
  await send('expired', keyword);
  await send('later', keyword);
  await noteQuizFollow(db, 'later', undefined);
  await noteQuizFollow(db, 'later', true);
  assert.equal(stage('followed').length, 1);
  await noteQuizFollow(db, 'later', false);
  await noteQuizFollow(db, 'later', false);
  await noteQuizFollow(db, 'expired', false, Date.now() + 31 * 60 * 1000);
  assert.equal(stage('followed').length, 2);
});

test('integration keeps rate limits, effect gate, single replies, existing menu and admin-only aggregates', () => {
  const handler = readFileSync(new URL('../handle-event.ts', import.meta.url), 'utf8');
  assert.match(handler, /!isQuizInput\(kind, value\) \|\| !quizEnabled\(\)/);
  assert.match(handler, /await replyLineMessage\(token, \[message\]\)/);
  assert.match(handler, /follow\.follow\?\.isUnblocked/);
  assert.match(handler, /replyTriggerOnce\(lineUserId, 'welcome'/);
  for (const source of ['pb', 'msgEvent']) {
    const call = handler.indexOf('await replyPetQuiz(' + source + '.source.type');
    assert.ok(call > 0 && handler.lastIndexOf('checkLineRateLimit(', call) >= 0);
    assert.ok(call < handler.indexOf('christmasForChat(' + source + '.source.type'));
  }
  const page = readFileSync(new URL('../../../app/(main)/campaigns/pet-quiz/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /user\?\.role !== 'admin'\) notFound\(\)/);
  assert.match(page, /count\(DISTINCT player\) FILTER \(WHERE stage='answered'\)/);
  assert.ok(page.indexOf('notFound()') < page.indexOf('prisma.$queryRaw'));
});
