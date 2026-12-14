import { chromium } from 'playwright-core'
import { Fleet } from './fleet.js'

// Keep the browser session private to this fleet. Each page has its own context.
export function browserFleet({ executablePath, timeoutMs = 10000, ...options } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new RangeError('Invalid timeout')
  let launched
  async function browser() {
    if (!launched) {
      const pending = chromium.launch({ executablePath, headless: true })
      launched = pending
      const forget = () => { if (launched === pending) launched = undefined }
      pending.then(b => b.once('disconnected', forget), forget)
    }
    return launched
  }

  const fleet = new Fleet({ ...options, async open() {
    const instance = await browser()
    try {
      const page = await instance.newPage()
      page.setDefaultTimeout(timeoutMs)
      return page
    } catch (cause) {
      if (instance.isConnected()) throw cause
      throw Object.assign(new Error('Browser disconnected', { cause }), { retryable: true })
    }
  } })
  let closing
  return {
    stats: () => fleet.stats(),
    read(key, url, selector) {
      return fleet.submit(key, async page => {
        let status
        const track = response => {
          const request = response.request()
          if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
            status = response.status()
          }
        }
        page.on('response', track)
        try {
          const response = await page.goto(url, { waitUntil: 'domcontentloaded' })
          if (!response?.ok()) {
            throw new Error('HTTP ' + response?.status())
          }
          return await page.locator(selector).innerText()
        } catch (error) {
          // Chromium can reject navigation before goto returns for a bodyless 503.
          if ([408, 429, 502, 503, 504].includes(status) || page.isClosed() || /net::ERR_(CONNECTION_RESET|CONNECTION_REFUSED|INTERNET_DISCONNECTED|NETWORK_CHANGED)/.test(error.message)) {
            error.retryable = true
          }
          throw error
        } finally {
          page.off('response', track)
        }
      })
    },
    close() {
      closing ??= fleet.close().then(async () => (await launched)?.close())
      return closing
    },
  }
}
