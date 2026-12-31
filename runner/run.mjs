import { lstatSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { withGuard, createTestSite, inspectMock, requireLock, moveRelative } from '../src/index.mjs'
import { failure, report, step } from '../installer/diagnostics.mjs'
import { scan } from './scan.mjs'

const diagnostic = process.env.GUARD_SMOKE === '1'
const version = createRequire(import.meta.url)('../package.json').version

// Vite is optional and belongs to the game. Never load its project config implicitly.
async function createGameServer(root, dir, site) {
  if (readdirSync(root).some((f) => /^vite\.config\./i.test(f)))
    throw Error('Review custom Vite config or use a dedicated origin')
  const vite = createRequire(join(root, 'package.json')).resolve('vite')
  const { createServer } = await import(pathToFileURL(vite))
  return createServer({
    root,
    configFile: false,
    envFile: false,
    cacheDir: join(dir, 'cache'),
    plugins: [
      {
        name: 'guard-for-tests',
        enforce: 'post',
        apply: 'serve',
        transformIndexHtml: { order: 'post', handler: (html) => site.html(html) }
      }
    ],
    server: { host: '127.0.0.1', port: 0, open: false, headers: site.headers() }
  })
}

async function closeServer(server) {
  let timer
  try {
    await Promise.race([
      server.close(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error('CLOSE_TIMEOUT: Vite did not close within 10 seconds')),
          10000
        )
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function execute(run, options, source, dir, audit) {
  const {
    path = '/',
    viewport = { width: 1280, height: 720 },
    video = false,
    hasTouch = false,
    timeoutMs = 420000
  } = options
  const { chromium } = await import('playwright')
  const settings = {
    ...source,
    channel: 'msedge',
    timeoutMs,
    onStage: diagnostic ? step : undefined,
    onEvent(code) {
      audit.push(code)
      if (diagnostic) report(code)
      else console.log(code)
    }
  }
  return withGuard(chromium, settings, async (guard) => {
    if (diagnostic)
      report('Edge version ' + guard.version + ' | test deadline ' + timeoutMs + ' ms')
    const ctx = await guard.newContext({
      viewport,
      hasTouch,
      ...(video ? { recordVideo: { dir: join(dir, 'video'), size: viewport } } : {})
    })
    const page = await ctx.open(path)
    await run({
      page,
      ctx,
      dir,
      inspectMock,
      requireLock,
      moveRelative,
      step: diagnostic ? step : undefined
    })
    if (diagnostic) step('Verify all open pages and frames, pending requests and release')
    return ctx.verifyFinal(page)
  })
}

async function scenario(file) {
  if (!file?.endsWith('.mjs') || !lstatSync(file).isFile())
    throw Error('Expected one trusted .mjs scenario')
  if (scan(file)) throw Error('Review the scenario and its imports before running')
  const { default: run, options = {} } = await import(pathToFileURL(resolve(file)))
  if (typeof run !== 'function') throw Error('Expected a default async function')
  const { origin, files } = options
  const root = process.cwd()
  const out = join(root, 'test-results')
  mkdirSync(out, { recursive: true })
  if (!lstatSync(out).isDirectory()) throw Error('Unsafe output')
  const dir = mkdtempSync(join(out, 'guard-'))
  const audit = []
  const begin = new Date().toISOString()
  let server, source, result, failed
  try {
    if (origin !== undefined) {
      if (files || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
        throw Error('Dedicated loopback server required')
      source = { origins: [origin] }
    } else if (files) {
      source = { files }
    } else {
      const site = createTestSite()
      server = await createGameServer(root, dir, site)
      await server.listen()
      source = { site, origins: [new URL(server.resolvedUrls.local[0]).origin] }
    }
    result = await execute(run, options, source, dir, audit)
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (server) {
      try {
        await closeServer(server)
      } catch (error) {
        if (!failed) throw error
        failure(error)
      }
    }
  }
  if (!audit.includes('MOCK_READY') || audit.at(-1) !== 'CLOSED')
    throw Error('Incomplete guard lifecycle')
  const record = { begin, end: new Date().toISOString(), version, audit, ...result }
  writeFileSync(join(dir, 'verified.json'), JSON.stringify(record, null, 2), { flag: 'wx' })
  console.log('Verified', dir)
}

try {
  const [arg, ...extra] = process.argv.slice(2)
  if (arg === '--scan' && extra.length <= 1) process.exitCode = scan(extra[0] || '.') ? 1 : 0
  else if (extra.length) throw Error('Expected --scan [path] or one trusted .mjs scenario')
  else await scenario(arg)
} catch (error) {
  failure(error)
  process.exitCode = 1
}
