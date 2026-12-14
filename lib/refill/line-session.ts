import { createHash, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { getAuthSecretKey } from '@/lib/auth-secret';

// Keep the cookie name to replace legacy values. Never trust a v1 payload.
export const REFILL_LINE_SESSION_COOKIE = 'furmosa_refill_line_v1';
export const REFILL_LINE_SESSION_TTL_SECONDS = 10 * 60;

const ISSUER = 'furmosa-hq';
const AUDIENCE = 'line-refill-v2';

function fingerprint(...values: string[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('base64url');
}

function sameFingerprint(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

type VerifiedOwner = {
  lineUserId: string;
  customerId: string;
  channelId: string;
  verifiedUntil: number | null;
};

type CachedOwner = { lineUserId: string; ownerFingerprint: string; expiresAt: number };

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

// Only called after server-side LINE verification. No expiry proof means no cache.
export async function createRefillLineSession(
  idToken: string,
  owner: VerifiedOwner,
  now = new Date(),
) {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const { customerId, lineUserId, channelId, verifiedUntil } = owner;
  if (!validId(idToken) || !validId(customerId) || !validId(lineUserId) || !validId(channelId) ||
      verifiedUntil == null || !Number.isSafeInteger(verifiedUntil) || verifiedUntil <= issuedAt) return null;
  const expiresAt = Math.min(issuedAt + REFILL_LINE_SESSION_TTL_SECONDS, verifiedUntil);
  const token = await new SignJWT({
    tokenFingerprint: fingerprint(idToken, channelId),
    ownerFingerprint: fingerprint(idToken, lineUserId, customerId),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject(lineUserId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .sign(getAuthSecretKey());
  return { token, maxAge: expiresAt - issuedAt };
}

export async function readRefillLineSession(
  sessionToken: string | undefined,
  idToken: string,
  channelId: string,
  now = new Date(),
): Promise<CachedOwner | null> {
  if (!sessionToken || !validId(idToken) || !validId(channelId)) return null;
  try {
    const { payload } = await jwtVerify(sessionToken, getAuthSecretKey(), {
      algorithms: ['HS256'],
      issuer: ISSUER,
      audience: AUDIENCE,
      currentDate: now,
      requiredClaims: ['iat', 'exp', 'sub', 'tokenFingerprint', 'ownerFingerprint'],
    });
    const { iat, exp, sub, tokenFingerprint, ownerFingerprint } = payload;
    if (!validId(sub) || !validId(ownerFingerprint) || !validId(tokenFingerprint) ||
        typeof exp !== 'number' || typeof iat !== 'number' ||
        !Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) ||
        iat > Math.floor(now.getTime() / 1000) || exp <= iat ||
        exp - iat > REFILL_LINE_SESSION_TTL_SECONDS ||
        !sameFingerprint(tokenFingerprint, fingerprint(idToken, channelId))) return null;
    return { lineUserId: sub, ownerFingerprint, expiresAt: exp };
  } catch {
    return null;
  }
}

// A valid cache for another HQ record is a hard rejection, not a cache miss.
export function matchesRefillOwner(
  session: CachedOwner, idToken: string, customerId: string, now = new Date(),
) {
  return validId(customerId) && session.expiresAt > Math.floor(now.getTime() / 1000) &&
    sameFingerprint(session.ownerFingerprint, fingerprint(idToken, session.lineUserId, customerId));
}

export function refillLineSessionCookieOptions(maxAge = REFILL_LINE_SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/api/refill',
    maxAge: Math.min(maxAge, REFILL_LINE_SESSION_TTL_SECONDS),
  };
}
