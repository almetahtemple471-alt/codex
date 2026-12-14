# Pagefleet

A small Node.js queue for browser reads. Use it when a burst of requests should share a few Chromium pages, and you need to see which slots are busy, idle or waiting to close.

A local demo runs 12 distinct jobs in three slots, joins one duplicate, and returns an empty HTTP 503 on the first attempt for two jobs. Watch the counters change and the pool shrink to one warm slot between batches. All demo pages are served from loopback.

## Run it

Use Node.js 22 or newer, pnpm and a local Chromium-compatible executable. The scheduler and dashboard use only Node built-ins. The browser adapter uses Playwright Core. This repository is an independent project.

```sh
git clone https://github.com/almetahtemple471-alt/codex.git pagefleet
cd pagefleet
pnpm install --frozen-lockfile
pnpm test
```

Set the path to a browser installed on your computer. For example, in Windows PowerShell

```powershell
$env:CHROMIUM_PATH = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
pnpm run test:browser
pnpm demo
```

On Linux with Chromium at /usr/bin/chromium

```sh
export CHROMIUM_PATH=/usr/bin/chromium
pnpm run test:browser
pnpm demo
```

Open the loopback URL printed by the demo. Press Ctrl+C to drain the current batch and stop. For one batch without a long-running demo, use `node examples/demo.js --once`.

## Read a page

Save this as `example.mjs` at the project root. Replace the sample URL with a page you are authorized to read.

```js
import { browserFleet } from './src/browser.js'
import { monitor } from './src/monitor.js'

const fleet = browserFleet({
  executablePath: process.env.CHROMIUM_PATH,
  max: 3, keep: 1, idleMs: 30000, retries: 2,
})
const board = await monitor(fleet)
try {
  console.log(board.url)
  const url = 'https://example.org/'
  const title = () => fleet.read(JSON.stringify([url, 'h1']), url, 'h1')
  console.log(await Promise.all([title(), title()]))
  console.log(fleet.stats())
} finally {
  await fleet.close()
  await board.close()
}
```

## Scheduling rules

| Option | Default | Meaning |
| --- | ---: | --- |
| max | 3 | Maximum slots including opening and retiring slots |
| keep | 1 | Warm slots retained after a burst. Starts cold |
| idleMs | 30000 | Idle time before a surplus slot retires |
| backlog | 100 | Accepted distinct jobs are capped at max + backlog |
| retries | 2 | Additional attempts after a transient error |
| backoffMs | 200 | Initial retry delay. Doubles up to 60 seconds |
| timeoutMs | 10000 | Browser adapter timeout per navigation or selector operation |

- Each slot runs one job at a time. Waiting jobs start in FIFO order. Retries hold their slot and open a fresh page.
- Equal keys share one promise until it settles. Include every input that changes the result in the key. Completed results are never cached.
- The browser adapter handles connection loss and HTTP 408, 429, 502, 503 and 504. Missing selectors, general timeouts and other HTTP errors fail without automatic retries. Respect site limits and use the adapter only for safe, repeatable reads.
- For custom resources, import `Fleet` from `src/fleet.js`. Supply an `open()` factory returning an object with `close()`. Call `submit(key, async (resource, attempt) => result)`. Only errors with `retryable === true` are retried. Set deadlines inside your own callbacks.
- `close()` rejects new submissions and drains accepted work. Queues live in memory. A process exit discards unfinished jobs.
- Each slot has a separate browser context reused across successful reads. Use a separate fleet per trust boundary. Keep URLs under your control. Avoid passing untrusted URLs or exposing the read function as a public endpoint.
- The optional monitor binds to 127.0.0.1 on a random port. It polls `GET /stats` once a second and displays counters only. Other local processes can read these counters. It has no job submission interface.

## Contributing

For a bug report, include your Node and browser versions, the smallest local reproduction and the counters before and after. Remove private URLs, credentials and real data. For a scheduling change, add a deterministic test under `test/`. For adapter changes, add a loopback fixture under `integration/` and run both suites.

## License

[MIT](LICENSE)
