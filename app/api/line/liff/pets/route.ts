import { body, reply } from '@/lib/customers/member-pet-http';
import { z } from 'zod';
import { petCommand } from '@/lib/customers/member-pets';
import { InvalidPetImage, PetBindingConflict, PetConflict } from '@/lib/customers/member-pet-book';
import { runPetCommand } from '@/lib/customers/member-pet-store';
import { verifyLineIdToken } from '@/lib/line/verify-id-token';
import { checkLineRateLimit } from '@/lib/line/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const envelope = z.object({
  idToken: z.string().trim().min(1).max(8192),
  command: petCommand,
}).strict();

export async function POST(req: Request) {
  if (process.env.MEMBER_PETS_ENABLED !== 'true') return reply(404);
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reply(415);
  const input = envelope.safeParse(await body(req));
  if (!input.success) return reply(400);
  const identity = await verifyLineIdToken(input.data.idToken).catch(() => null);
  if (!identity?.sub?.trim()) return reply(401);
  if (!checkLineRateLimit('member-pets:' + identity.sub, { limit: 30, windowMs: 60000 }).ok) return reply(429);
  try {
    return reply(200, await runPetCommand(identity.sub, input.data.command));
  } catch (error) {
    if (error instanceof PetBindingConflict) return reply(403);
    if (error instanceof PetConflict) return reply(409);
    if (error instanceof InvalidPetImage) return reply(422);
    return reply(503);
  }
}
