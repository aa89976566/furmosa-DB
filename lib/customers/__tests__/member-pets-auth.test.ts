import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { memberPetsPreviewLiffId } from '@/lib/line/liff-config';
import { GET } from '@/app/liff/member-pets/login/route';
import { POST } from '@/app/liff/member-pets/action/route';
import { PET_FLOW, PET_SESSION, petConfig, verifiedShopifyCustomer } from '@/lib/shopify/member-pets-auth';
import { ACCOUNT_PETS, PET_LOGIN } from '../member-pets';
import targets from '../../../config/deployment-targets.json';

test('shop login, scoped access, and consent use verified identities only', async t => {
  const keys = ['MEMBER_PETS_ENABLED','MEMBER_PETS_SHOPIFY_CLIENT_ID','MEMBER_PETS_ORIGIN',
    'MEMBER_PETS_SESSION_KEY','VERCEL','VERCEL_ENV','VERCEL_URL','VERCEL_BRANCH_URL'];
  const original = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const oldFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = oldFetch;
    for (const [k,v] of Object.entries(original)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  for (const k of keys) delete process.env[k];
  const origin = targets.production.origin;
  const login = origin + PET_LOGIN;
  const action = origin + ACCOUNT_PETS + '/action';
  const get = (url: string, flow?: string) => GET(new NextRequest(url, {
    headers: flow ? { cookie: PET_FLOW + '=' + flow } : {},
  }));
  const post = (value: unknown, from = origin, session?: string) => POST(new NextRequest(action, {
    method: 'POST', headers: { origin: from, 'content-type': 'application/json',
      ...(session && { cookie: PET_SESSION + '=' + session }) }, body: JSON.stringify(value),
  }));
  let exchanges = 0;
  let graphql = 'https://account.furmosa.com/customer/api/2026-10/graphql';
  const fakeToken = randomBytes(24).toString('base64url');
  globalThis.fetch = async (target, options) => {
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.cache, 'no-store');
    switch (String(target)) {
      case 'https://furmosa.com/.well-known/openid-configuration':
        return Response.json({ authorization_endpoint: 'https://account.furmosa.com/authentication/oauth/authorize',
          token_endpoint: 'https://account.furmosa.com/authentication/oauth/token' });
      case 'https://furmosa.com/.well-known/customer-account-api':
        return Response.json({ graphql_api: graphql });
      case 'https://account.furmosa.com/authentication/oauth/token': {
        exchanges++;
        const body = options!.body as URLSearchParams;
        assert.equal(body.get('redirect_uri'), login);
        assert.equal(body.get('client_id'), 'mock-client');
        assert.equal(body.get('grant_type'), 'authorization_code');
        assert.ok(body.get('code_verifier')!.length >= 43);
        return Response.json({ access_token: fakeToken, expires_in: 3600 });
      }
      case 'https://account.furmosa.com/customer/api/2026-10/graphql':
        assert.equal(new Headers(options?.headers).get('authorization'), fakeToken);
        assert.equal(JSON.parse(String(options?.body)).query, 'query PetAccount { customer { id } }');
        return Response.json({ data: { customer: { id: 'gid://shopify/Customer/1001' } } });
      default: throw new Error('Unexpected request');
    }
  };
  assert.equal((await get(login)).status, 404);
  assert.equal((await post({ action: 'review' })).status, 404);
  Object.assign(process.env, { MEMBER_PETS_ENABLED: 'true', MEMBER_PETS_SHOPIFY_CLIENT_ID: 'mock-client',
    MEMBER_PETS_ORIGIN: 'https://invalid.example', MEMBER_PETS_SESSION_KEY: randomBytes(32).toString('hex') });
  assert.equal(petConfig(), null);
  process.env.MEMBER_PETS_ORIGIN = origin;
  process.env.VERCEL_ENV = 'preview';
  assert.equal(petConfig(), null);
  process.env.VERCEL_URL = 'invalid.example';
  assert.equal(petConfig(), null);
  process.env.VERCEL_URL = 'furmosa-test.vercel.app';
  assert.equal(petConfig()?.callback, 'https://furmosa-test.vercel.app' + PET_LOGIN);
  process.env.VERCEL_BRANCH_URL = 'furmosa-git-test.vercel.app';
  const branch = 'https://' + process.env.VERCEL_BRANCH_URL;
  assert.equal(petConfig()?.callback, branch + PET_LOGIN);
  const onDeployment = await get('https://furmosa-test.vercel.app' + PET_LOGIN);
  assert.equal(onDeployment.headers.get('location'), branch + PET_LOGIN);
  assert.equal(onDeployment.cookies.has(PET_FLOW), false);
  assert.equal((await get('https://furmosa-test.vercel.app' + PET_LOGIN + '?code=mock&state=mock')).status, 400);
  const onBranch = await get(branch + PET_LOGIN);
  assert.equal(new URL(onBranch.headers.get('location')!).searchParams.get('redirect_uri'), branch + PET_LOGIN);
  process.env.VERCEL_BRANCH_URL = 'unrelated.example';
  assert.equal(petConfig(), null);
  delete process.env.VERCEL_BRANCH_URL;
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL_URL;
  const cfg = petConfig()!;
  const begin = await get(login);
  assert.equal(begin.status, 303);
  const redirect = new URL(begin.headers.get('location')!);
  assert.equal(redirect.origin, 'https://account.furmosa.com');
  assert.equal(redirect.searchParams.get('redirect_uri'), login);
  assert.equal(redirect.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(!redirect.searchParams.has('code_verifier'));
  const flow = begin.cookies.get(PET_FLOW)!;
  assert.ok(flow.secure && flow.httpOnly && flow.sameSite === 'lax');
  const callback = login + '?code=fixture&state=' + redirect.searchParams.get('state');
  assert.ok((await get(callback)).headers.get('location')!.endsWith('?login=retry'));
  assert.ok((await get(callback + 'x', flow.value)).headers.get('location')!.endsWith('?login=retry'));
  assert.equal(exchanges, 0);
  const done = await get(callback, flow.value);
  assert.equal(exchanges, 1);
  assert.equal(done.headers.get('location'), origin + ACCOUNT_PETS);
  assert.equal(done.cookies.get(PET_FLOW)?.maxAge, 0);
  const session = done.cookies.get(PET_SESSION)!;
  assert.equal(session.maxAge, 900);
  assert.ok(session.secure && session.httpOnly && session.sameSite === 'lax');
  assert.ok(!done.headers.get('set-cookie')?.includes(fakeToken));
  assert.equal(await verifiedShopifyCustomer(cfg, session.value), 'gid://shopify/Customer/1001');
  await assert.rejects(verifiedShopifyCustomer(cfg, flow.value));
  const { EncryptJWT } = await import('jose');
  const expired = await new EncryptJWT({ access: fakeToken }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuer(origin).setAudience(cfg.client + ':session').setExpirationTime(1).encrypt(cfg.key);
  await assert.rejects(verifiedShopifyCustomer(cfg, expired), { code: 'ERR_JWT_EXPIRED' });
  graphql = 'https://outside.example/graphql';
  await assert.rejects(verifiedShopifyCustomer(cfg, session.value), /Unexpected Shopify endpoint/);
  const list = { command: { action: 'list' } };
  assert.equal((await post(list, 'https://outside.example')).status, 403);
  assert.equal((await post(list)).status, 401);
  assert.equal((await post({ ...list, shopifyCustomerId: 'gid://shopify/Customer/1001' })).status, 400);
  assert.equal((await post({ action: 'review', idToken: 'test', line: 'x' })).status, 400);
  assert.equal((await post({ action: 'confirm', idToken: 'test', consent: false,
    reviewedLine: 'a'.repeat(64), reviewedWeb: 'b'.repeat(64) })).status, 400);
  const loggedOut = await post({ action: 'logout' }, origin, session.value);
  assert.match(loggedOut.headers.get('cache-control')!, /no-store/);
  assert.match(loggedOut.headers.get('set-cookie')!, /Max-Age=0/);
});

test('pet preview requires its own LIFF and matching login channel, leaving normal routing intact', t => {
  const keys = ['VERCEL_ENV', 'MEMBER_PETS_ENABLED', 'MEMBER_PETS_PREVIEW_LIFF_ID',
    'LINE_LOGIN_CHANNEL_ID', 'LINE_LIFF_ID_REFILL'];
  const original = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  t.after(() => {
    for (const [k,v] of Object.entries(original)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, { VERCEL_ENV: 'preview', LINE_LIFF_ID_REFILL: '101-default' });
  assert.equal(memberPetsPreviewLiffId(), undefined);
  process.env.MEMBER_PETS_ENABLED = 'true';
  assert.equal(memberPetsPreviewLiffId(), null);
  process.env.MEMBER_PETS_PREVIEW_LIFF_ID = '202-test';
  assert.equal(memberPetsPreviewLiffId(), null);
  process.env.LINE_LOGIN_CHANNEL_ID = '101';
  assert.equal(memberPetsPreviewLiffId(), null);
  process.env.LINE_LOGIN_CHANNEL_ID = '202';
  assert.equal(memberPetsPreviewLiffId(), '202-test');
  process.env.MEMBER_PETS_PREVIEW_LIFF_ID = '202-';
  assert.equal(memberPetsPreviewLiffId(), null);
  process.env.VERCEL_ENV = 'production';
  assert.equal(memberPetsPreviewLiffId(), undefined);
});
