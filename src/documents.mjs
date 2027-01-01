import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'

// Keep these restrictions in an additional policy, never relax a site's policy.
export const policy =
  "sandbox allow-scripts allow-same-origin allow-forms allow-popups allow-downloads; frame-src 'self'; object-src 'none'"
const memoryOrigin = 'https://mock.invalid'

export class MockFailure extends Error {
  constructor(code, cause) {
    super(code, cause === undefined ? undefined : { cause })
    this.name = 'MockFailure'
    this.code = code
  }
}

// Keep other services off this origin while Playwright serves the files.
// Never read or serve data over the reserved socket.
export async function reserveFilePort(source, onError) {
  const server = createServer({ pauseOnConnect: true }, (socket) => socket.destroy())
  server.listen({ host: '127.0.0.1', port: 0, exclusive: true })
  await once(server, 'listening')
  server.on('error', onError)
  server.unref()
  source.origin = 'https://127.0.0.1:' + server.address().port
  source.origins = new Set([source.origin])
  return {
    close: () =>
      new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
}

export function sourceFor({ origins, files, loopbackFiles }) {
  if (loopbackFiles !== undefined && (typeof loopbackFiles !== 'boolean' || !files))
    throw new MockFailure('CONFIG')
  if (files && !origins && typeof files === 'object' && !Array.isArray(files)) {
    return {
      origin: memoryOrigin,
      origins: new Set([memoryOrigin]),
      files: new Map(Object.entries(files))
    }
  }
  if (files || !Array.isArray(origins) || !origins.length) throw new MockFailure('CONFIG')
  for (const origin of origins) {
    let u
    try {
      u = new URL(origin)
    } catch {
      throw new MockFailure('CONFIG')
    }
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
    if (origin !== u.origin || !(u.protocol === 'https:' || (local && u.protocol === 'http:')))
      throw new MockFailure('CONFIG')
  }
  return { origin: origins[0], origins: new Set(origins) }
}

// Until the context-specific check passes, no markup from the app is active.
// document.write is intentionally synchronous to preserve parser script order.
function bootstrap(html, id) {
  if (typeof html !== 'string' || !/^\s*<!doctype\s+html\s*>/i.test(html))
    throw new MockFailure('DOC_UNSUPPORTED')
  const payload = JSON.stringify(html.replace(/^\s*<!doctype\s+html\s*>/i, '')).replaceAll(
    '<',
    '\\u003c'
  )
  const expected = JSON.stringify(id).replaceAll('<', '\\u003c')
  return (
    '(()=>{try{' +
    'if(!globalThis.__testPointerLock_v1__?.enter(' +
    expected +
    '))throw Error();' +
    'document.write(' +
    payload +
    ')' +
    '}catch{globalThis.__plReportFailure?.("DOC_GUARD")}})()'
  )
}

export function gatedDocument(html, id) {
  return '<!doctype html><meta charset="utf-8"><script>' + bootstrap(html, id) + '</script>'
}

// An opt-in, owned loopback server can serve the gated document itself.
// This keeps the browser's actual network origin, HTTP cache and WebSocket path.
const sites = new WeakMap()
export function createTestSite() {
  const key = randomUUID()
  const html = (input) => gatedDocument(input, key)
  function headers(existing = {}) {
    const out = {}
    for (const [name, value] of Object.entries(existing)) out[name.toLowerCase()] = value
    const old = out['content-security-policy']
    out['content-security-policy'] = old ? [old, policy].flat().join(', ') : policy
    return out
  }
  function send(response, input) {
    const body = html(input)
    const combined = headers(response.getHeaders())
    response.setHeader('content-security-policy', combined['content-security-policy'])
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.setHeader('cache-control', 'no-store')
    response.removeHeader('content-length')
    response.end(body)
  }
  const site = Object.freeze({ html, headers, send })
  sites.set(site, key)
  return site
}

export function siteKey(site, source) {
  if (site === undefined) return null
  if (
    !sites.has(site) ||
    source.files ||
    source.origins.size !== 1 ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(new URL(source.origin).hostname)
  )
    throw new MockFailure('CONFIG')
  return sites.get(site)
}

export function createResponder(source, id) {
  const scripts = new Map()
  return async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const isDoc = request.isNavigationRequest() || request.resourceType() === 'document'
    if (!isDoc && request.resourceType() === 'script' && scripts.has(url.href)) {
      const body = scripts.get(url.href)
      scripts.delete(url.href)
      return route.fulfill({
        contentType: 'text/javascript; charset=utf-8',
        body,
        headers: { 'cache-control': 'no-store' }
      })
    }
    // The guard is not a network firewall. Keep native CORS and resource loading.
    if (!isDoc && !source.files) return route.continue()
    if (
      !source.origins.has(url.origin) ||
      url.username ||
      url.password ||
      !['GET', 'POST'].includes(request.method())
    )
      throw new MockFailure('ROUTE_DENIED')
    let type,
      html,
      headers = {}
    if (source.files) {
      const item = source.files.get(url.pathname)
      if (item === undefined) {
        if (isDoc) throw new MockFailure('ROUTE_DENIED')
        return route.fulfill({ status: 404, body: '' })
      }
      type = typeof item === 'string' ? 'text/html; charset=utf-8' : item.type
      html = typeof item === 'string' ? item : item.body
      if (!isDoc) return route.fulfill({ contentType: type, body: html })
    } else {
      const response = await route.fetch({ maxRedirects: 0, timeout: 15000 })
      try {
        headers = { ...response.headers() }
        type = headers['content-type']
        if (response.status() !== 200) throw new MockFailure('DOC_UNSUPPORTED')
        if (/^\s*attachment(?:\s*;|$)/i.test(headers['content-disposition'] ?? '')) {
          // Prevent sniffing even when the browser does not accept downloads.
          return await route.fulfill({
            response,
            headers: {
              ...headers,
              'content-type': 'application/octet-stream',
              'x-content-type-options': 'nosniff'
            }
          })
        }
        html = await response.text()
      } finally {
        await response.dispose()
      }
    }
    if (!/^text\/html(?:\s*;\s*charset=["']?utf-8["']?)?\s*$/i.test(type ?? ''))
      throw new MockFailure('DOC_UNSUPPORTED')
    if (Buffer.isBuffer(html)) {
      try {
        html = new TextDecoder('utf-8', { fatal: true }).decode(html)
      } catch (cause) {
        throw new MockFailure('DOC_UNSUPPORTED', cause)
      }
    }

    for (const key of [
      'content-length',
      'content-encoding',
      'transfer-encoding',
      'etag',
      'last-modified'
    ])
      delete headers[key]
    headers['content-type'] = 'text/html; charset=utf-8'
    headers['cache-control'] = 'no-store'
    const original = headers['content-security-policy']
    headers['content-security-policy'] = original ? original + ', ' + policy : policy
    let body
    if (original || headers['content-security-policy-report-only']) {
      // A self-hosted, one-use bootstrap works with script-src 'self'. Never add
      // unsafe-inline, copy a nonce or turn off Trusted Types for a strict CSP.
      if (scripts.size >= 32) throw new MockFailure('DOC_GUARD')
      const path = '/.pointer-lock-guard/' + randomUUID() + '.js'
      scripts.set(url.origin + path, bootstrap(html, id))
      body = '<!doctype html><script src="' + path + '"></script>'
    } else {
      body = gatedDocument(html, id)
    }
    return route.fulfill({ headers, body })
  }
}
