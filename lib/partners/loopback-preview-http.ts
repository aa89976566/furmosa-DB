import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

type Options<Grant extends object> = {
  path: '/partners/staff/reconciliation' | '/partners/member/share' | '/partners/member/earnings'
  grants: readonly Grant[]
  read: (grant: Grant | null) => Promise<Response>
}

// Shared loopback-only harness. Neither path is a deployed Next route.
export async function startSyntheticPreviewHttp<Grant extends object>(options: Options<Grant>) {
  const { path, read } = options
  const sessions = new Map(options.grants.map(grant =>
    ['Bearer ' + randomBytes(32).toString('base64url'), { ...grant }] as const))
  let host = ''
  const server = createServer({
    requestTimeout: 5000, headersTimeout: 5000, keepAliveTimeout: 1000,
    maxHeaderSize: 8192,
  }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
    const refuse = (status: number) => {
      res.statusCode = status
      res.end('隔離測試請求已拒絕')
    }
    try {
      // Do not infer identity, tenant or origin from user-controlled fields.
      // Host check prevents browser cross-host access to the loopback server.
      if (req.socket.remoteAddress !== '127.0.0.1' ||
          req.headersDistinct.host?.length !== 1 || req.headers.host !== host ||
          req.headers.origin !== undefined) return refuse(403)
      if (req.url !== path) return refuse(404)
      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET')
        return refuse(405)
      }
      if (req.headers['transfer-encoding'] !== undefined ||
          (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0')) return refuse(400)
      const authorization = req.headersDistinct.authorization
      const grant = authorization?.length === 1 ? sessions.get(authorization[0]) ?? null : null
      const response = await read(grant)
      const body = await response.text()
      res.statusCode = response.status
      for (const [name, value] of response.headers) res.setHeader(name, value)
      res.end(body)
    } catch { refuse(503) }
  })
  // Port zero guarantees a fresh local port; no exposed interface.
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      host = '127.0.0.1:' + (server.address() as AddressInfo).port
      resolve()
    })
  })
  return {
    url: 'http://' + host + path,
    // These are ephemeral synthetic test credentials. Never write them to a
    // file, URL, log, HTML or production session.
    credentials: [...sessions.keys()],
    async close() {
      sessions.clear()
      await new Promise<void>((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve())
        server.closeAllConnections()
      })
    },
  }
}
