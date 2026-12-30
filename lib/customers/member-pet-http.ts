export function reply(status: number, data: unknown = { ok: false }) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function body(req: Request) {
  const maxBytes = 135000;
  if (!req.body || Number(req.headers.get('content-length')) > maxBytes) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { return null; }
  finally { reader.releaseLock(); }
}
