import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { body, reply } from '@/lib/customers/member-pet-http';
import { petCommand } from '@/lib/customers/member-pets';
import { PetBindingConflict, PetConflict, InvalidPetImage } from '@/lib/customers/member-pet-book';
import { linkPetAccounts, runPetCommand } from '@/lib/customers/member-pet-store';
import { checkLineRateLimit } from '@/lib/line/rate-limit';
import { verifyLineIdToken } from '@/lib/line/verify-id-token';
import { petConfig, cookieOptions, PET_SESSION, privateHeaders, verifiedShopifyCustomer } from '@/lib/shopify/member-pets-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const version = z.string().regex(/^[a-f0-9]{64}$/);
const token = z.string().trim().min(1).max(8192);
const schema = z.union([
  z.object({ command: petCommand }).strict(),
  z.object({ action: z.literal('review'), idToken: token }).strict(),
  z.object({ action: z.literal('confirm'), idToken: token, consent: z.literal(true),
    reviewedLine: version, reviewedWeb: version }).strict(),
  z.object({ action: z.literal('logout') }).strict(),
]);

export async function POST(req: NextRequest) {
  const cfg = petConfig();
  if (!cfg) return reply(404);
  if (req.headers.get('origin') !== cfg.origin) return reply(403);
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reply(415);
  const parsed = schema.safeParse(await body(req));
  if (!parsed.success) return reply(400);
  const input = parsed.data;
  if ('action' in input && input.action === 'logout') {
    const response = NextResponse.json({ ok: true }, { headers: privateHeaders });
    response.cookies.set(PET_SESSION, '', { ...cookieOptions, maxAge: 0 });
    return response;
  }
  const shopify = await verifiedShopifyCustomer(cfg, req.cookies.get(PET_SESSION)?.value).catch(() => null);
  if (!shopify) return reply(401);
  if (!checkLineRateLimit('account-pets:' + shopify, { limit: 30, windowMs: 60000 }).ok) return reply(429);
  try {
    if ('command' in input) return reply(200, await runPetCommand({ shopify }, input.command));
    const { idToken, ...action } = input;
    const line = await verifyLineIdToken(idToken).catch(() => null);
    if (!line?.sub?.trim()) return reply(401);
    const result = await linkPetAccounts(line.sub, shopify, action);
    return reply(200, { ...result, lineName: line.name?.slice(0, 60) });
  } catch (error) {
    if (error instanceof PetBindingConflict) return reply(403);
    if (error instanceof PetConflict) return reply(409);
    if (error instanceof InvalidPetImage) return reply(422);
    return reply(503);
  }
}
