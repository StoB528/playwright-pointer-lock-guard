import { lstatSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import {
  withGuard,
  createTestSite,
  inspectMock,
  requireLock,
  moveRelative,
  MockFailure
} from '../src/index.mjs'
import { failure, report, step } from '../installer/diagnostics.mjs'
import { scan } from './scan.mjs'
import { environment, monitorLaunch } from './lifecycle.mjs'

const diagnostic = process.env.GUARD_SMOKE === '1'
const { version, peerDependencies } = createRequire(import.meta.url)('../package.json')

// Only these fixed setup messages may be included in a failure report.
class SetupError extends Error {
  constructor(code, message) {
    super(message)
    this.name = code.includes('VITE') ? 'ViteSetupError' : 'SetupError'
    this.code = code
  }
}

// The opt-in skips the presence check. Vite still runs without the project's config.
async function createGameServer(root, dir, site, ignoreViteConfig) {
  if (!ignoreViteConfig && readdirSync(root).some((f) => /^vite\.config\./i.test(f)))
    throw new SetupError(
      'VITE_CONFIG_FOUND',
      'A Vite config was found. Use options.files for self-contained HTML or options.origin for a dedicated loopback server. ' +
        'After reviewing the config, set options.ignoreViteConfig to true only if this test can run without it.'
    )
  const vite = createRequire(join(root, 'package.json')).resolve('vite')
  const { createServer, version: viteVersion } = await import(pathToFileURL(vite))
  return createServer({
    root,
    configFile: false,
    // Vite 8 deprecates envFile. Older versions may require it to skip .env files.
    ...(Number.parseInt(viteVersion, 10) >= 8 ? { envDir: false } : { envFile: false }),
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

async function closeServer(server, trace) {
  let timer
  const start = performance.now()
  let outcome = 'failed'
  try {
    await Promise.race([
      server.close(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          outcome = 'timeout'
          reject(Error('CLOSE_TIMEOUT: Vite did not close within 10 seconds'))
        }, 10000)
      })
    ])
    outcome = 'closed'
  } finally {
    clearTimeout(timer)
    trace.shutdown.push({
      resource: 'server',
      outcome,
      elapsedMs: Math.round(performance.now() - start),
      timeoutMs: 10000
    })
  }
}

async function execute(run, options, source, dir, trace) {
  const {
    path = '/',
    viewport = { width: 1280, height: 720 },
    video = false,
    hasTouch = false,
    timeoutMs = 420000
  } = options
  trace.stage = 'dependencies'
  let shell
  try {
    const { prepareShell } = await import('../installer/shell.mjs')
    shell = await prepareShell()
  } catch {
    throw new SetupError(
      'SHELL_UNAVAILABLE',
      'Check the installed Headless Shell and FFmpeg files, local launch settings and temporary folder access.'
    )
  }
  trace.stage = 'guard'
  const monitor = monitorLaunch(shell, trace)
  let closed = false
  function emit(code) {
    trace.audit.push(code)
    if (diagnostic) report(code)
    else console.log(code)
  }
  const settings = {
    ...source,
    timeoutMs,
    onStage(label) {
      trace.stage = label
      if (diagnostic) step(label)
    },
    onEvent(code) {
      // Publish CLOSED only after checking the observed test process.
      if (code === 'CLOSED') {
        closed = true
        return
      }
      if (code === 'MOCK_READY') trace.stage = 'scenario'
      emit(code)
    },
    onClose(record) {
      trace.shutdown.push(record)
      if (diagnostic) report('Shutdown ' + JSON.stringify(record))
    }
  }
  async function play(guard) {
    if (!monitor.ready()) throw new MockFailure('BROWSER_START')
    if (/^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(guard.version)) trace.environment.shell = guard.version
    if (diagnostic)
      report('Headless Shell version ' + guard.version + ' | test deadline ' + timeoutMs + ' ms')
    const ctx = await guard.newContext({
      viewport,
      hasTouch,
      ...(video ? { recordVideo: { dir: join(dir, 'video'), size: viewport } } : {})
    })
    const page = await ctx.open(path)
    try {
      await run({
        page,
        ctx,
        dir,
        inspectMock,
        requireLock,
        moveRelative,
        step: diagnostic ? step : undefined
      })
    } catch (error) {
      if (!(error instanceof Error) || error instanceof MockFailure) throw error
      trace.scenarioError = error
    }
    // A failed assertion can leave a lock, a popup error or a pending request.
    // Inspect before shutdown under the original deadline, then fail the run.
    if (!trace.scenarioError) trace.stage = 'verify'
    trace.finalCheck = 'failed'
    if (diagnostic) step('Verify all open pages and frames, pending requests and release')
    const result = await ctx.verifyFinal(page)
    trace.finalCheck = 'passed'
    if (trace.scenarioError) throw trace.scenarioError
    trace.stage = 'cleanup'
    return result
  }
  let result, failure
  try {
    result = await withGuard(monitor.engine, settings, play)
  } catch (error) {
    failure = error
  }
  try {
    const status = await monitor.finish()
    // Never touch a work directory that may still belong to a running child.
    if (trace.launches.length && status?.state !== 'exited') throw Error('Shell exit unconfirmed')
    shell.work.remove()
    if (closed) {
      if (
        status?.state !== 'exited' ||
        status.exitCode !== 0 ||
        status.signaled !== false ||
        status.profile !== 'removed'
      )
        throw Error('Shell cleanup unconfirmed')
      emit('CLOSED')
    }
  } catch {
    if (!trace.audit.includes('CLOSE_FAILED')) emit('CLOSE_FAILED')
    failure ??= new MockFailure('CLOSE_FAILED')
  }
  if (diagnostic) report('Headless Shell lifecycle ' + JSON.stringify(trace.launches))
  if (failure) throw failure
  return result
}

async function runScenario(url, root, dir, trace) {
  const { default: run, options = {} } = await import(url)
  if (typeof run !== 'function') throw Error('Expected a default async function')
  trace.stage = 'setup'
  const { origin, files, loopbackFiles } = options
  if (
    loopbackFiles !== undefined &&
    (typeof loopbackFiles !== 'boolean' || !files || origin !== undefined)
  )
    throw new SetupError(
      'INVALID_LOOPBACK_FILES',
      'Use loopbackFiles only with files and set it to true or false.'
    )
  if (Object.hasOwn(options, 'retryLaunch') && options.retryLaunch !== false)
    throw new SetupError('INVALID_RETRY_OPTION', 'Headless Shell does not support launch retries.')
  const ignoreViteConfig = Object.hasOwn(options, 'ignoreViteConfig')
    ? options.ignoreViteConfig
    : false
  if (
    typeof ignoreViteConfig !== 'boolean' ||
    (ignoreViteConfig && (files !== undefined || origin !== undefined))
  )
    throw new SetupError(
      'INVALID_VITE_OPTION',
      'options.ignoreViteConfig must be a boolean. Only set it to true when using the built-in Vite server without options.files or options.origin.'
    )
  let server, source, failed
  try {
    if (origin !== undefined) {
      if (files || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
        throw Error('Dedicated loopback server required')
      source = { origins: [origin] }
    } else if (files) {
      source = { files, loopbackFiles }
    } else {
      const site = createTestSite()
      server = await createGameServer(root, dir, site, ignoreViteConfig)
      trace.server = 'unconfirmed'
      await server.listen()
      source = { site, origins: [new URL(server.resolvedUrls.local[0]).origin] }
    }
    return await execute(run, options, source, dir, trace)
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (server) {
      try {
        await closeServer(server, trace)
        trace.server = 'closed'
      } catch (error) {
        if (!failed) {
          trace.stage = 'server-close'
          throw error
        }
        failure(error)
      }
    }
  }
}

// Only store fixed labels and the position in the scenario. Messages, stacks,
// selectors and assertion values can all contain private game or user data.
function describe(error, url) {
  if (error instanceof SetupError)
    return { name: error.name, code: error.code, reason: error.message }
  const reasons = new Map([
    ['TimeoutError', 'An operation exceeded its timeout'],
    ['AssertionError', 'An assertion failed'],
    ['TypeError', 'Invalid value or operation'],
    ['ReferenceError', 'An identifier was unavailable'],
    ['SyntaxError', 'Invalid syntax'],
    ['RangeError', 'Value outside the supported range'],
    ['MockFailure', 'A guard check failed']
  ])
  try {
    const { name, code, stack, message } = error ?? {}
    const info = reasons.has(name)
      ? { name, reason: reasons.get(name) }
      : { name: 'Error', reason: 'Unexpected exception' }
    if (
      [
        'ERR_MODULE_NOT_FOUND',
        'MODULE_NOT_FOUND',
        'EACCES',
        'ENOENT',
        'EPERM',
        'ENOSPC',
        'EEXIST',
        'ETIMEDOUT',
        'EADDRINUSE'
      ].includes(code)
    )
      info.code = code
    const operation =
      /^(?:page|locator|frame)\.(?:click|waitFor|waitForSelector|waitForFunction|waitForEvent|waitForResponse|waitForLoadState|goto|fill|press|evaluate|hover|check|focus)(?=:)/.exec(
        message
      )
    if (operation) info.operation = operation[0]
    for (const path of [url.href, fileURLToPath(url)]) {
      const location = String(stack ?? '')
        .split(path + ':', 2)[1]
        ?.match(/^(\d+):(\d+)/)
      if (location) {
        info.line = Number(location[1])
        info.column = Number(location[2])
        break
      }
    }
    return info
  } catch {
    return { name: 'Error', reason: 'Exception details unavailable' }
  }
}

function failedRecord(trace, error, url) {
  const { stage, audit, finalCheck, server, scenarioError } = trace
  const closed = audit.at(-1) === 'CLOSED'
  const setup = ['import', 'setup', 'dependencies'].includes(stage)
  const cleanup = {
    browser: closed
      ? 'closed'
      : setup || (audit.includes('FILE_PORT') && !trace.launches.length)
        ? 'not-started'
        : 'unconfirmed',
    server
  }
  let category = 'guard'
  if (stage === 'output') category = 'output'
  else if (
    server === 'unconfirmed' ||
    audit.some((code) => code === 'CLOSE_FAILED' || code === 'CLOSE_TIMEOUT')
  )
    category = 'cleanup'
  else if (setup) category = 'setup'
  else if (
    scenarioError &&
    error === scenarioError &&
    stage === 'scenario' &&
    finalCheck === 'passed' &&
    closed &&
    audit.at(-2) === 'TEST_FAILED' &&
    audit.length >= 3 &&
    audit.slice(0, -2).every((code) => code === 'MOCK_READY')
  )
    category = 'scenario'
  const info = describe(error, url)
  // Wrapped errors can hide a guard failure. Never infer safety from a name alone.
  const retryAfterFix =
    category === 'scenario' &&
    !('cause' in error) &&
    !info.code &&
    ['AssertionError', 'TimeoutError'].includes(info.name)
  const record = { category, stage, error: info, finalCheck, cleanup, retryAfterFix, exitCode: 1 }
  if (scenarioError && scenarioError !== error) record.scenarioError = describe(scenarioError, url)
  return record
}

// This boundary ends before importing the scenario or creating any output.
// An exception after this point can never be labelled as a scan refusal.
function preflight(path, forRun) {
  let scope = forRun || path?.endsWith('.mjs') ? 'file' : 'unknown'
  try {
    if (!path || (forRun && !path.endsWith('.mjs'))) throw Error('Invalid scenario')
    const stat = lstatSync(path)
    if (forRun && !stat.isFile()) throw Error('Invalid scenario')
    scope = stat.isDirectory() ? 'project' : 'file'
    if (!scan(path)) return true
    report('SCAN_BLOCKED scope=' + scope)
    report(
      scope === 'file'
        ? 'Review the scenario and its imports before running. Correct the cause and repeat both scans.'
        : 'Review the flagged files and package scripts. Never run a flagged launcher.'
    )
  } catch (error) {
    // Filesystem errors may contain absolute paths or private input.
    const reason = {
      ENOENT: 'Path not found.',
      ENOTDIR: 'Expected a directory.',
      EACCES: 'Access denied.',
      EPERM: 'Operation not permitted.',
      ELOOP: 'Too many links.'
    }[error.code]
    report('SCAN_ERROR scope=' + scope)
    report(
      reason ||
        (forRun
          ? 'Check the trusted .mjs scenario and its imports.'
          : 'Select a readable project or test file.')
    )
    report('Scan incomplete. Stop and report the error.')
  }
  report('Scenario executed: No | Browser started: No')
  return false
}

async function scenario(file) {
  const url = pathToFileURL(resolve(file))
  const root = process.cwd()
  const out = join(root, 'test-results')
  mkdirSync(out, { recursive: true })
  if (!lstatSync(out).isDirectory()) throw Error('Unsafe output')
  const dir = mkdtempSync(join(out, 'guard-'))
  const original = lstatSync(dir, { bigint: true })
  const audit = []
  const begin = new Date().toISOString()
  const trace = {
    stage: 'import',
    audit,
    finalCheck: 'not-run',
    server: 'not-started',
    environment: {
      ...environment(),
      browser: 'headless-shell',
      playwright: peerDependencies.playwright
    },
    launches: [],
    shutdown: []
  }
  function save(name, data) {
    const current = lstatSync(dir, { bigint: true })
    if (
      !lstatSync(out).isDirectory() ||
      !current.isDirectory() ||
      original.dev !== current.dev ||
      original.ino !== current.ino
    )
      throw Error('Unsafe output')
    const { environment, launches, shutdown } = trace
    const record = {
      begin,
      end: new Date().toISOString(),
      version,
      audit,
      environment,
      launches,
      shutdown,
      ...data
    }
    if (name === 'failed.json' && audit.length > 64) {
      record.audit = [...audit.slice(0, 32), ...audit.slice(-32)]
      record.omittedEvents = audit.length - 64
      record.retryAfterFix = false
    }
    writeFileSync(join(dir, name), JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 })
  }
  try {
    const result = await runScenario(url, root, dir, trace)
    if (!audit.includes('MOCK_READY') || audit.at(-1) !== 'CLOSED')
      throw Error('Incomplete guard lifecycle')
    trace.stage = 'output'
    save('verified.json', result)
  } catch (error) {
    try {
      save('failed.json', failedRecord(trace, error, url))
      console.log('Failure report', join(dir, 'failed.json'))
    } catch {
      console.error('Could not save failed.json. Check the output directory and permissions.')
    }
    throw error
  }
  console.log('Verified', dir)
}

try {
  const [arg, ...extra] = process.argv.slice(2)
  if (arg === '--scan' && extra.length <= 1)
    process.exitCode = preflight(extra[0] || '.', false) ? 0 : 1
  else if (extra.length) throw Error('Expected --scan [path] or one trusted .mjs scenario')
  else if (!preflight(arg, true)) process.exitCode = 1
  else await scenario(arg)
} catch (error) {
  failure(error)
  process.exitCode = 1
}
