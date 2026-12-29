import { createHash, randomBytes } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { PET_LOGIN } from '@/lib/customers/member-pets';
import targets from '../../config/deployment-targets.json';

export const PET_FLOW = '__Host-furmosa-pet-flow';
export const PET_SESSION = '__Host-furmosa-pet-session';
export const privateHeaders = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
export const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/' };
export const flowSeconds = 600;
const shopId = '98963161465';
const storefront = 'https://furmosa.com';
const agent = 'FurmosaMemberPets/1.0';

export function petConfig() {
  const client = process.env.MEMBER_PETS_SHOPIFY_CLIENT_ID?.trim();
  // Both login providers must return to the same host across preview rebuilds.
  const previewHost = process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL;
  const isPreview = process.env.VERCEL_ENV === 'preview';
  const origin = isPreview && previewHost ? 'https://' + previewHost : process.env.MEMBER_PETS_ORIGIN?.trim();
  const key = process.env.MEMBER_PETS_SESSION_KEY?.trim();
  if (process.env.MEMBER_PETS_ENABLED !== 'true' || !client || !origin || !key ||
      !/^[a-f0-9]{64}$/i.test(key)) return null;
  // Never construct a callback URL from the Host or forwarded headers.
  if (isPreview) {
    if (!previewHost || !/^[a-z0-9-]+\.vercel\.app$/.test(previewHost)) return null;
  } else if (process.env.VERCEL || origin !== targets.production.origin) return null;
  return { origin, client, key: Buffer.from(key, 'hex'), callback: origin + PET_LOGIN };
}
type Config = NonNullable<ReturnType<typeof petConfig>>;

async function encrypt(cfg: Config, type: 'flow' | 'session', data: Record<string, string>, ttl: number) {
  const jwt = await new EncryptJWT(data).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer(cfg.origin).setAudience(cfg.client + ':' + type).setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttl).encrypt(cfg.key);
  if (jwt.length > 3900) throw new Error('Invalid session size');
  return jwt;
}

async function decrypt(cfg: Config, type: 'flow' | 'session', value?: string) {
  if (!value || value.length > 3900) throw new Error('Session required');
  const { payload } = await jwtDecrypt(value, cfg.key, { issuer: cfg.origin, audience: cfg.client + ':' + type,
    keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'], requiredClaims: ['exp'] });
  return payload;
}

async function shopFetch(url: string, init?: RequestInit) {
  const res = await fetch(url, { ...init, headers: { 'User-Agent': agent, ...init?.headers },
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('Shopify unavailable');
  return res.json();
}

// Pin both the store and the allowed providers, even when using dynamic discovery.
async function endpoint(key: 'authorization_endpoint' | 'token_endpoint' | 'graphql_api') {
  const discovery = key === 'graphql_api' ? 'customer-account-api' : 'openid-configuration';
  const config = await shopFetch(storefront + '/.well-known/' + discovery);
  const url = new URL(config[key]);
  const account = url.origin === 'https://account.furmosa.com';
  const shop = (url.origin === 'https://shopify.com' || url.origin === 'https://accounts.shopify.com')
    && url.pathname.startsWith('/' + shopId + '/');
  if ((!account && !shop) || url.username || url.password || url.search || url.hash)
    throw new Error('Unexpected Shopify endpoint');
  return url.href;
}

export async function startPetLogin(cfg: Config) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const url = new URL(await endpoint('authorization_endpoint'));
  url.search = new URLSearchParams({
    client_id: cfg.client, redirect_uri: cfg.callback, response_type: 'code', state,
    scope: 'openid email customer-account-api:full', locale: 'zh-TW', region_country: 'TW',
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString();
  return { url, flow: await encrypt(cfg, 'flow', { state, verifier }, flowSeconds) };
}

export async function finishPetLogin(cfg: Config, flow: string | undefined, params: URLSearchParams) {
  const payload = await decrypt(cfg, 'flow', flow);
  const code = params.get('code');
  if (!code || code.length > 4096 || params.has('error') || params.getAll('code').length !== 1 ||
      params.getAll('state').length !== 1 || params.get('state') !== payload.state ||
      typeof payload.verifier !== 'string') throw new Error('Login failed');
  const token = await shopFetch(await endpoint('token_endpoint'), {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: cfg.origin },
    body: new URLSearchParams({ client_id: cfg.client, redirect_uri: cfg.callback, code,
      grant_type: 'authorization_code', code_verifier: payload.verifier }),
  });
  const ttl = Math.min(900, Math.floor(Number(token.expires_in)));
  if (!Number.isFinite(ttl) || ttl <= 0 || !token.access_token || typeof token.access_token !== 'string')
    throw new Error('Login failed');
  // No refresh or ID tokens are retained. The API, never an unverified claim,
  // identifies the customer on each operation.
  return { session: await encrypt(cfg, 'session', { access: token.access_token }, ttl), ttl };
}

export async function verifiedShopifyCustomer(cfg: Config, session?: string) {
  const { access } = await decrypt(cfg, 'session', session);
  if (!access || typeof access !== 'string') throw new Error('Login required');
  const result = await shopFetch(await endpoint('graphql_api'), { method: 'POST',
    headers: { Authorization: access, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: 'query PetAccount { customer { id } }' }) });
  const id = result?.data?.customer?.id;
  if (result?.errors?.length || typeof id !== 'string' || !/^gid:\/\/shopify\/Customer\/\d+$/.test(id))
    throw new Error('Login required');
  return id;
}
