import { NextRequest, NextResponse } from 'next/server';
import { ACCOUNT_PETS } from '@/lib/customers/member-pets';
import { cookieOptions, finishPetLogin, flowSeconds, petConfig, PET_FLOW, PET_SESSION,
  privateHeaders, startPetLogin } from '@/lib/shopify/member-pets-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const cfg = petConfig();
  if (!cfg) return new NextResponse(null, { status: 404, headers: privateHeaders });
  const params = req.nextUrl.searchParams;
  const redirect = (url: string) => NextResponse.redirect(url, { status: 303, headers: privateHeaders });
  const start = !params.has('code') && !params.has('state') && !params.has('error');
  // Set the host-only cookie on the registered preview domain. Never forward a callback.
  if (process.env.VERCEL_ENV === 'preview' && req.nextUrl.origin !== cfg.origin) {
    return start ? redirect(cfg.callback) : new NextResponse(null, { status: 400, headers: privateHeaders });
  }
  try {
    if (start) {
      const { url, flow } = await startPetLogin(cfg);
      const response = redirect(url.href);
      response.cookies.set(PET_FLOW, flow, { ...cookieOptions, maxAge: flowSeconds });
      response.cookies.set(PET_SESSION, '', { ...cookieOptions, maxAge: 0 });
      return response;
    }
    const result = await finishPetLogin(cfg, req.cookies.get(PET_FLOW)?.value, params);
    const response = redirect(cfg.origin + ACCOUNT_PETS);
    response.cookies.set(PET_FLOW, '', { ...cookieOptions, maxAge: 0 });
    response.cookies.set(PET_SESSION, result.session, { ...cookieOptions, maxAge: result.ttl });
    return response;
  } catch {
    const response = redirect(cfg.origin + ACCOUNT_PETS + '?login=retry');
    for (const name of [PET_FLOW, PET_SESSION]) response.cookies.set(name, '', { ...cookieOptions, maxAge: 0 });
    return response;
  }
}
