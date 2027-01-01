import { chromium } from 'playwright'
import { readFile, writeFile, mkdtemp, readdir, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  withGuard,
  createTestSite,
  inspectMock,
  requireLock,
  moveRelative
} from 'playwright-pointer-lock-guard'

const html = await readFile(new URL('../examples/view.html', import.meta.url), 'utf8')
const channel = process.argv[2] || undefined
const frames = '<!doctype html><iframe width="800" height="600" src="/"></iframe>'
const options = { channel, loopbackFiles: true, files: { '/': html, '/frames': frames } }
const events = []
async function look(p) {
  await p.click('#view')
  await requireLock(p, '#view')
  const before = await p.evaluate(() => window.camera)
  await moveRelative(p, -50, 20)
  const after = await p.evaluate(() => window.camera)
  assert.ok(Math.abs(after.yaw - before.yaw + 0.2) < 1e-6)
  assert.ok(Math.abs(after.pitch - before.pitch - 0.08) < 1e-6)
  await p.locator('#release').press('Enter')
  await p.waitForFunction(() => !document.pointerLockElement)
  const state = await inspectMock(p)
  assert.deepEqual([state.requests, state.acquired, state.released, state.errors], [1, 1, 1, 0])
}

await withGuard(chromium, { channel, files: options.files }, async (guard) => {
  const ctx = await guard.newContext()
  const page = await ctx.open()
  assert.equal(guard.origin, 'https://mock.invalid')
  assert.equal(await page.evaluate(() => location.origin), guard.origin)
  await look(page)
  await ctx.verifyFinal(page)
})

const files = {
  ...options.files,
  '/buffer': { type: 'text/html', body: Buffer.from(html) },
  '/data': { type: 'text/plain', body: 'guarded' }
}
await withGuard(chromium, { ...options, files, onEvent: (e) => events.push(e) }, async (guard) => {
  console.log('Chromium family', guard.version)
  const a = await guard.newContext()
  const b = await guard.newContext()
  const p = await a.open()
  const q = await b.open('/buffer')
  assert.notEqual(a.id, b.id)
  const url = new URL(guard.origin)
  assert.equal(url.protocol, 'https:')
  assert.equal(url.hostname, '127.0.0.1')
  assert.ok(Number(url.port) > 0)
  for (const page of [p, q]) {
    assert.deepEqual(
      await page.evaluate(async () => [
        location.origin,
        isSecureContext,
        await (await fetch('/data')).text()
      ]),
      [guard.origin, true, 'guarded']
    )
  }
  await p.evaluate(() => localStorage.setItem('fixture', 'one'))
  assert.equal(await q.evaluate(() => localStorage.getItem('fixture')), null)
  console.log('Testing string and Buffer HTML, camera and reload')
  await look(p)
  assert.equal((await inspectMock(q)).requests, 0)
  await p.reload()
  await a.verify(p)
  await Promise.all([look(p), look(q)])
  const host = await a.open('/frames')
  await host.frameLocator('iframe').locator('#view').waitFor()
  await a.verify(host)
  await look(host.frames()[1])
  assert.equal((await inspectMock(host)).requests, 0)
  console.log('Testing popup')
  const popupReady = p.context().waitForEvent('page')
  await p.evaluate(() => {
    window.open('/', '_blank', 'noopener')
  })
  const popup = await popupReady
  await popup.waitForLoadState()
  await a.verify(popup)
  await look(popup)
  const final = await a.verifyFinal(p)
  assert.equal(final.pages, 3)
  assert.equal(final.frames.length, 4)
  assert.equal(final.state.released, 1)
  assert.ok(final.frames.every((state) => !state.locked && !state.pending && !state.errors))
  assert.equal((await b.verifyFinal(q)).pages, 1)
})
assert.equal(events.at(-1), 'CLOSED')

async function fails(settings, expected, run) {
  console.log('Expecting', expected)
  const log = []
  await assert.rejects(
    withGuard(chromium, { channel, ...settings, onEvent: (e) => log.push(e) }, async (guard) =>
      run(await guard.newContext())
    ),
    { code: expected }
  )
  assert.equal(log.at(-1), 'CLOSED')
}

await fails(options, 'LOCK_ERROR', async (ctx) => {
  const page = await ctx.open()
  await page.evaluate(() => globalThis.__testPointerLock_v1__.denyOnce())
  await page.click('#view')
  await requireLock(page, '#view')
})
await fails(options, 'LOCK_TIMEOUT', async (ctx) => {
  const page = await ctx.open()
  await page.click('#view')
  await requireLock(page, '#release', 250)
})
await fails(options, 'FINAL_STATE', async (ctx) => {
  const main = await ctx.open()
  const host = await ctx.open('/frames')
  await host.frameLocator('iframe').locator('#view').waitFor()
  const child = host.frames()[1]
  await child.click('#view')
  await requireLock(child, '#view')
  await ctx.verify(host)
  await ctx.verifyFinal(main)
})
await fails(options, 'PAGE_ERROR', async (ctx) => {
  const main = await ctx.open()
  const extra = await ctx.open()
  const error = extra.waitForEvent('pageerror')
  await extra.evaluate(() => {
    setTimeout(() => {
      throw Error('fixture failure')
    }, 0)
  })
  await error
  await extra.close()
  await ctx.verifyFinal(main)
})

const site = createTestSite()
const server = createServer((req, res) => {
  if (req.url === '/strict') {
    res.setHeader('Content-Security-Policy', "script-src 'self'")
    res.setHeader('Content-Type', 'text/html')
    return res.end('<!doctype html><p>ok</p><script>window.unexpected = true</script>')
  }
  if (req.url === '/missing') {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<!doctype html><p>Missing bootstrap and policy</p>')
  }
  site.send(res, req.url === '/frames' ? frames : html)
})
server.listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  const origins = ['http://127.0.0.1:' + server.address().port]
  await withGuard(chromium, { channel, origins, site }, async (guard) => {
    const ctx = await guard.newContext()
    const page = await ctx.open()
    await look(page)
    await page.reload()
    await ctx.verify(page)
    await look(page)
    const host = await ctx.open('/frames')
    await host.frameLocator('iframe').locator('#view').waitFor()
    await ctx.verify(host)
    await look(host.frames()[1])
    assert.equal((await ctx.verifyFinal(page)).frames.length, 3)
  })
  await fails({ origins, site }, 'DOC_GUARD', async (ctx) => {
    const page = await ctx.open()
    await page.goto(origins[0] + '/missing')
    await ctx.verify(page)
  })
  console.log('Testing existing CSP')
  await withGuard(chromium, { channel, origins }, async (guard) => {
    const ctx = await guard.newContext()
    const page = await ctx.open('/strict')
    assert.equal(await page.textContent('p'), 'ok')
    assert.equal(await page.evaluate(() => !!window.unexpected), false)
  })
} finally {
  server.close()
  server.closeAllConnections()
}
// Exercise the Windows entry point too. A rejected final check must never
// publish a success record, even if the main page itself is unlocked.
if (process.platform === 'win32' && channel === 'msedge') {
  const cwd = await mkdtemp(join(tmpdir(), 'guard-result-'))
  const runner = fileURLToPath(new URL('../runner/run.mjs', import.meta.url))
  try {
    await writeFile(
      join(cwd, 'case.mjs'),
      [
        'export const options = ' + JSON.stringify({ files: options.files, loopbackFiles: true }),
        'export default async function ({ ctx, requireLock }) {',
        '  const other = await ctx.open("/frames")',
        '  await other.frameLocator("iframe").locator("#view").waitFor()',
        '  const frame = other.frames()[1]',
        '  await frame.click("#view")',
        '  await requireLock(frame, "#view")',
        '}'
      ].join('\n')
    )
    await assert.rejects(
      promisify(execFile)(process.execPath, [runner, 'case.mjs'], {
        cwd,
        timeout: 135000,
        windowsHide: true
      }),
      (error) => error.code === 1 && /FINAL_STATE/.test(error.stdout)
    )
    const results = join(cwd, 'test-results')
    const runs = await readdir(results)
    assert.equal(runs.length, 1)
    assert.match(runs[0], /^guard-/)
    const dir = join(results, runs[0])
    assert.deepEqual(await readdir(dir), ['failed.json'])
    const failure = JSON.parse(await readFile(join(dir, 'failed.json'), 'utf8'))
    assert.equal(failure.exitCode, 1)
    assert.equal(failure.category, 'guard')
    assert.equal(failure.stage, 'verify')
    assert.equal(failure.finalCheck, 'failed')
    assert.equal(failure.retryAfterFix, false)
    assert.deepEqual(failure.audit, ['MOCK_READY', 'MOCK_READY', 'FINAL_STATE', 'CLOSED'])
    assert.equal(failure.cleanup.browser, 'closed')
    console.log('Runner reported a locked child frame in failed.json only')
  } finally {
    await rm(cwd, { recursive: true, maxRetries: 3 })
  }
}
console.log('Guarded browser tests passed.')
