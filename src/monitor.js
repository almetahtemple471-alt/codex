import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

export async function monitor(fleet) {
  const html = await readFile(new URL('./monitor.html', import.meta.url))
  const server = createServer((req, res) => {
    const stats = req.url === '/stats'
    if (req.headers.host !== '127.0.0.1:' + server.address().port ||
        req.method !== 'GET' || (!stats && req.url !== '/')) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, {
      'Content-Type': stats ? 'application/json' : 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
    })
    res.end(stats ? JSON.stringify(fleet.stats()) : html)
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}
