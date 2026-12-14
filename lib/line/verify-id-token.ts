import { getLineChannelId } from '@/lib/line/liff-config';

export type LineIdTokenPayload = {
  sub: string;
  channelId: string;
  verifiedUntil: number | null;
  name?: string;
  picture?: string;
};

export async function verifyLineIdToken(
  idToken: string,
  clientId = getLineChannelId(),
): Promise<LineIdTokenPayload> {
  const body = new URLSearchParams({
    id_token: idToken,
    client_id: clientId,
  });

  const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const data = (await res.json().catch(() => ({}))) as {
    sub?: string;
    exp?: number;
    name?: string;
    picture?: string;
    error?: string;
    error_description?: string;
  };

  if (!res.ok || typeof data.sub !== 'string' || !data.sub || data.sub.trim() !== data.sub) {
    const msg = data.error_description ?? data.error ?? `ID Token 驗證失敗 (${res.status})`;
    throw new Error(msg);
  }

  if (data.exp !== undefined && (!Number.isSafeInteger(data.exp) || data.exp <= Math.floor(Date.now() / 1000))) {
    throw new Error('IdToken expired.');
  }

  return {
    sub: data.sub,
    channelId: clientId,
    verifiedUntil: data.exp ?? null,
    name: data.name,
    picture: data.picture,
  };
}
