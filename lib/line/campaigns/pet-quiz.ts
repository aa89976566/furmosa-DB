import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { LineReplyMessage } from '../reply';
import { answers, hostCard, invalidInvite, keyword, marker, question, reveal, type Answer } from './pet-quiz-cards.ts';

type Db = Pick<PrismaClient, 'statusAuditLog'>;
type Stage = 'started' | 'issued' | 'entered' | 'answered' | 'followed';
export const quizType = 'line_pet_quiz_v1';
const stageKey = (stage: Stage, actor: string, suffix = '') => [quizType, stage, actor, suffix].join(':');
// A campaign-local pseudonym. Neither a LINE user ID nor a chat body goes into a row or a URL.
const player = (uid: string) => createHash('sha256').update(quizType + '\0' + uid).digest('hex');
const valid = (value: string): value is Answer => answers.some(letter => letter === value);
const codePattern = /^[A-Za-z0-9_-]{12}$/;
const period = 30 * 60 * 1000;

type Input = { kind: 'text' | 'postback'; value: string; userId: string; source: string };
export function isQuizInput(kind: Input['kind'], raw: string) {
  if (typeof raw !== 'string') return false;
  const text = raw.trim();
  return kind === 'postback' ? text.startsWith(marker)
    : text === keyword || text === '誰最懂我家這隻' || /^我(?:來猜|接力) [A-Za-z0-9_-]{12}$/.test(text);
}

async function once(db: Db, stage: Stage, actor: string, code: string, suffix = '', pick?: Answer | 'relay') {
  const id = stageKey(stage, actor, suffix);
  const added = await db.statusAuditLog.createMany({
    data: [{
      id, entityType: quizType, entityId: code, newStatus: stage,
      actorType: 'customer', actorId: actor, metadataJson: pick === 'relay' ? JSON.stringify({ relay: true }) : pick ? JSON.stringify({ pick }) : null,
    }],
    skipDuplicates: true,
  });
  return { id, added: added.count === 1 };
}

function readPick(data?: string | null): Answer | null {
  try {
    const pick = JSON.parse(data ?? '{}')?.pick;
    return valid(pick) ? pick : null;
  } catch { return null; }
}

const select = { entityId: true, actorId: true, metadataJson: true, createdAt: true } as const;
async function lookup(db: Db, code: string) {
  if (!codePattern.test(code)) return null;
  return db.statusAuditLog.findFirst({ where: { entityType: quizType, entityId: code, newStatus: 'issued' }, select });
}

// A user may tap Add before sending the invitation text. Keep only a short-lived,
// bounded in-process match for that order. Never persist non-participants.
const earlyFollows = new Map<string, number>();
function recentFollow(actor: string, now: number) {
  const time = earlyFollows.get(actor);
  return time !== undefined && time <= now && now - time <= period;
}

export async function noteQuizFollow(db: Db, uid: string, unblocked: boolean | undefined, now = Date.now()) {
  if (unblocked !== false || !uid) return;
  const actor = player(uid);
  for (const [key, time] of earlyFollows) if (now - time > period) earlyFollows.delete(key);
  if (earlyFollows.size >= 1000) earlyFollows.delete(earlyFollows.keys().next().value as string);
  earlyFollows.set(actor, now);
  const recent = await db.statusAuditLog.findFirst({
    where: {
      entityType: quizType, actorId: actor, newStatus: { in: ['entered', 'answered', 'started', 'issued'] },
      createdAt: { gte: new Date(now - period), lte: new Date(now + 1000) },
    },
    orderBy: { createdAt: 'desc' }, select,
  });
  if (recent) await once(db, 'followed', actor, recent.entityId);
}

async function matchEarlyFollow(db: Db, actor: string, code: string) {
  if (recentFollow(actor, Date.now())) {
    await once(db, 'followed', actor, code);
    earlyFollows.delete(actor);
  }
}

export async function playPetQuiz(
  db: Db, input: Input, photo: string,
): Promise<LineReplyMessage | null> {
  const { kind, value, userId, source } = input;
  if (!userId || source !== 'user' || !isQuizInput(kind, value)) return null;
  const actor = player(userId);
  const text = value.trim();
  const command = kind === 'text' ? (text.startsWith('我') ? 'join:' + text.slice(4) : 'new') : text.slice(marker.length);
  if (command === 'new') {
    await once(db, 'started', actor, 'entry');
    await matchEarlyFollow(db, actor, 'entry');
    return question(photo);
  }
  const [action, token, choice, extra] = command.split(':');
  if (action === 'make' && valid(token) && choice === undefined) {
    // Repeated clicks reuse the identical question and score, even on parallel webhooks.
    const code = randomBytes(9).toString('base64url');
    const write = await once(db, 'issued', actor, code, token, token);
    const saved = write.added ? code : (await db.statusAuditLog.findUnique({ where: { id: write.id }, select }))?.entityId;
    if (!saved) return invalidInvite();
    return hostCard(token, saved);
  }
  if (extra !== undefined || !token || !codePattern.test(token)) return invalidInvite();
  const host = await lookup(db, token);
  const actual = readPick(host?.metadataJson);
  if (!host?.actorId || !actual) return invalidInvite();
  if ((action === 'score' || action === 'join') && choice === undefined && host.actorId === actor) {
    const where = { entityType: quizType, entityId: token, newStatus: 'answered' };
    const totals = await db.statusAuditLog.groupBy({ by: ['metadataJson'], where, _count: { _all: true } });
    const played = totals.reduce((sum, item) => sum + item._count._all, 0);
    const correct = totals.find(item => readPick(item.metadataJson) === actual)?._count._all ?? 0;
    return hostCard(actual, token, { played, correct });
  }
  if (host.actorId === actor) return invalidInvite(true);
  if (action === 'join' && choice === undefined) {
    await once(db, 'entered', actor, token, token, text.startsWith('我接力 ') ? 'relay' : undefined);
    await matchEarlyFollow(db, actor, token);
    return question(photo, token);
  }
  if (action !== 'guess' || !valid(choice)) return invalidInvite();
  const entered = await db.statusAuditLog.findUnique({ where: { id: stageKey('entered', actor, token) }, select });
  if (!entered) return invalidInvite();
  const write = await once(db, 'answered', actor, token, token, choice);
  const first = write.added ? choice : readPick((await db.statusAuditLog.findUnique({ where: { id: write.id }, select }))?.metadataJson);
  return first ? reveal(first, actual, token, !write.added) : invalidInvite();
}
