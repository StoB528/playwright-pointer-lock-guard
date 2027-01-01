import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir, homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { channel } from 'node:diagnostics_channel'
import { EventEmitter } from 'node:events'
import { environment, launchError, monitorLaunch } from '../runner/lifecycle.mjs'
import { scan } from '../runner/scan.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'guard-scan-'))
  t.after(() => rmSync(root, { recursive: true }))
  return root
}

function preflight(cwd, args, status = 1) {
  const script = fileURLToPath(new URL('../runner/run.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 10000
  })
  const output = result.stdout + result.stderr
  assert.equal(result.status, status, output)
  assert(!existsSync(join(cwd, 'test-results')))
  assert.doesNotMatch(output, /guard-scan-|private-value/)
  if (status) assert.match(output, /Scenario executed: No \| Browser started: No/)
  return output
}

test('project review covers shared launchers, HTML and shell invocations, skipping generated output', (t) => {
  const dir = fixture(t)
  assert.equal(scan(dir), 0, 'An empty project can be scanned before the game is created')
  mkdirSync(join(dir, 'node_modules'))
  writeFileSync(join(dir, 'node_modules', 'ignored.mjs'), 'chromium.launch()')
  writeFileSync(join(dir, 'scenario.mjs'), 'export default async ({ctx,page})=>ctx.verify(page)')
  assert.equal(scan(dir), 0)
  writeFileSync(join(dir, 'index.html'), '<script>chromium.launch()</script>')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'playwright test' } }))
  writeFileSync(join(dir, 'check.cmd'), 'node.exe -e "example"')
  assert.equal(scan(dir), 3)
  assert.match(preflight(dir, ['--scan', '.']), /SCAN_BLOCKED scope=project/)
  assert.throws(() => scan(homedir()), /Select a project/)
})

test('review follows literal imports once, and flags missing or out-of-scope files', (t) => {
  const dir = fixture(t)
  const entry = join(dir, 'scenario.mjs')
  const sub = join(dir, 'sub')
  mkdirSync(sub)
  writeFileSync(entry, "export { default } from './sub/helper.mjs'")
  writeFileSync(join(sub, 'helper.mjs'), "import '../scenario.mjs'")
  assert.equal(scan(entry), 0)
  writeFileSync(join(sub, 'helper.mjs'), "import('../outside.mjs')")
  assert.equal(scan(entry), 1)
  writeFileSync(join(sub, 'helper.mjs'), "require('../../outside.js')")
  assert.equal(scan(entry), 1)
})

test('file review locates each browser import without printing source or module paths', (t) => {
  const cwd = fixture(t)
  mkdirSync(join(cwd, 'src'))
  const names = ['a', 'b', 'b', 'c', 'c', 'd']
  for (const name of new Set(names)) writeFileSync(join(cwd, 'src', name + '.js'), 'export {}')
  const lines = [
    'export default async function({page}) {',
    '  await page.evaluate(async () => {',
    ...names.map((name) => "    await import('/src/" + name + ".js')"),
    '  })',
    '}'
  ]
  writeFileSync(join(cwd, 'case.mjs'), lines.join('\r\n'))
  preflight(cwd, ['--scan', '.'], 0)
  const output = preflight(cwd, ['--scan', 'case.mjs'])
  assert.match(output, /SCAN_BLOCKED scope=file/)
  assert.match(output, /absolute/i)
  assert.match(output, /browser(?! started:)/i)
  assert.doesNotMatch(output, /\/src\/[a-d]\.js|await import/)
  assert.deepEqual(
    output.match(/EXTERNAL IMPORT case\.mjs:\d+:\d+/g),
    names.map((_, i) => 'EXTERNAL IMPORT case.mjs:' + (i + 3) + ':19')
  )
  writeFileSync(join(cwd, 'case.mjs'), "import './src/a.js'")
  preflight(cwd, ['--scan', 'case.mjs'], 0)
})

test('neither a direct import nor a lookalike page.evaluate authorizes an absolute path', (t) => {
  const cwd = fixture(t)
  writeFileSync(
    join(cwd, 'case.mjs'),
    "await import('/src/private-value.js')\n" +
      'const page = { evaluate: fn => fn() }\n' +
      "await page.evaluate(() => import('/src/private-value.js'))"
  )
  const output = preflight(cwd, ['--scan', 'case.mjs'])
  assert.equal(output.match(/EXTERNAL IMPORT case\.mjs:/g)?.length, 2)
  assert.match(output, /SCAN_BLOCKED scope=file/)
})

test('an incomplete scan is distinct from a review finding', (t) => {
  const cwd = fixture(t)
  const output = preflight(cwd, ['--scan', join(cwd, 'missing.mjs')])
  assert.match(output, /SCAN_ERROR scope=file/)
  assert.match(output, /Path not found/)
  assert.doesNotMatch(output, /SCAN_BLOCKED/)
})

test('large scans cap displayed details without dropping findings or accepting the file', (t) => {
  const cwd = fixture(t)
  const line = "import('/src/private-value.js')\n"
  writeFileSync(join(cwd, 'case.mjs'), line.repeat(53))
  const output = preflight(cwd, ['--scan', 'case.mjs'])
  assert.equal(output.match(/EXTERNAL IMPORT case\.mjs:/g)?.length, 50)
  assert.match(output, /Details omitted: 3/)
  assert.match(output, /findings: 53/)
  assert.match(output, /SCAN_BLOCKED scope=file/)
})

test('the runner rejects a flagged helper before evaluating the scenario', (t) => {
  const cwd = fixture(t)
  writeFileSync(
    join(cwd, 'scenario.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync('ran',''); await import('./helper.mjs')"
  )
  writeFileSync(join(cwd, 'helper.mjs'), "import 'playwright'")
  const output = preflight(cwd, ['scenario.mjs'])
  assert.match(output, /REVIEW helper\.mjs:1:9/)
  assert.match(output, /SCAN_BLOCKED scope=file/)
  assert.match(output, /Review the scenario/)
  assert(!existsSync(join(cwd, 'ran')))
})

function simulateChild(args, exitCode, signalCode = null) {
  const child = Object.assign(new EventEmitter(), {
    pid: process.pid,
    spawnfile: 'msedge.exe',
    exitCode,
    signalCode,
    spawnargs: [
      ...args,
      '--headless',
      '--remote-debugging-pipe',
      '--user-data-dir=' + join(tmpdir(), 'playwright_chromiumdev_profile-test12')
    ]
  })
  channel('child_process').publish({ process: child })
  child.emit('spawn')
  child.emit('close')
}

// The child runs the production CLI against an in-memory stand-in. No browser or server.
function fakeBrowser(policy, { args }) {
  const fault = process.env.FIXTURE_FAULT
  if (fault === 'nonzero') simulateChild(args, 1)
  if (fault === 'signal') simulateChild(args, null, 'SIGTERM')
  if (fault === 'launch') throw Error('private-value')
  if (fault === 'pipe')
    throw Error(
      'browserType.launch: Target page, context or browser has been closed\n' +
        'crashpad TransactNamedPipe (0x6D) private-value'
    )
  const state = { mode: 'mock', guarded: true, ok: true, errors: 0, pending: 0, locked: false }
  const main = { evaluate: () => state }
  const child = {
    evaluate: () => ({ ...state, locked: fault === 'locked', pending: Number(fault === 'pending') })
  }
  const page = {
    frames: () => [main, child],
    mainFrame: () => main,
    goto: () => ({ headers: () => ({ 'content-security-policy': policy }) }),
    waitForSelector() {
      throw Object.assign(Error('page.waitForSelector: private-value ' + process.cwd()), {
        name: 'TimeoutError'
      })
    }
  }
  const context = {
    setDefaultTimeout() {},
    exposeBinding() {},
    addInitScript(_, options) {
      state.id = options.id
    },
    route() {},
    on(event, listen) {
      if (event === 'weberror' && fault === 'page') listen({ error: () => Error('private-value') })
    },
    newPage: () => page,
    pages: () => [page],
    close() {
      if (fault === 'context-close') throw Error('private-value')
    }
  }
  return {
    version: () => 'fixture',
    newContext: () => context,
    close() {
      if (fault === 'close') throw Error('private-value')
    },
    isConnected: () => false
  }
}

function stubPackage(cwd, name, source) {
  const pkg = join(cwd, 'node_modules', name)
  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ exports: './index.mjs' }))
  const stub = join(pkg, 'index.mjs')
  writeFileSync(stub, "import {policy} from '../../src/documents.mjs'\n" + source)
  const require = createRequire(join(cwd, 'runner', 'run.mjs'))
  assert.equal(require.resolve(name), realpathSync(stub))
}

// Check the actual server options and HTML transform without opening a port.
function fakeVite({ configFile, envFile, envDir, server, plugins }, policy, version) {
  assert.equal(configFile, false)
  if (version === '8.0.0') {
    assert.equal(envDir, false)
    assert.equal(envFile, undefined)
  } else assert.equal(envFile, false)
  assert.equal(server.host, '127.0.0.1')
  assert.equal(server.open, false)
  assert.equal(server.headers['content-security-policy'], policy)
  const transform = plugins.find((p) => p.name === 'guard-for-tests').transformIndexHtml
  assert.match(transform.handler('<!doctype html><p>test</p>'), /__testPointerLock_v1__/)
  return {
    resolvedUrls: { local: ['http://127.0.0.1:5173/'] },
    listen() {
      console.log('fixture-vite-ready')
    },
    close() {}
  }
}

function runFixture(
  t,
  body = '',
  { fault = '', options = { files: {} }, config, setupError, viteVersion = '7.0.0' } = {}
) {
  const cwd = fixture(t)
  for (const file of [
    'package.json',
    'installer/diagnostics.mjs',
    'runner/lifecycle.mjs',
    'runner/run.mjs',
    'runner/scan.mjs',
    'src/index.mjs',
    'src/documents.mjs',
    'src/mock.mjs'
  ]) {
    const dest = join(cwd, file)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(new URL('../' + file, import.meta.url), dest)
  }
  stubPackage(
    cwd,
    'playwright',
    `import { channel } from 'node:diagnostics_channel'
    import { EventEmitter } from 'node:events'
    import { tmpdir } from 'node:os'
    import { join } from 'node:path'
    ${simulateChild}
    console.log('fixture-playwright')
    export const chromium = { launch: (options) => (${fakeBrowser})(policy, options) }`
  )
  stubPackage(
    cwd,
    'vite',
    `import assert from 'node:assert/strict'
    console.log('fixture-vite')
    export const version = ${JSON.stringify(viteVersion)}
    export const createServer = (settings) => (${fakeVite})(settings, policy, version)`
  )
  if (config) writeFileSync(join(cwd, config), "throw Error('Unexpected config evaluation')")
  const script = join(cwd, 'runner', 'run.mjs')
  const settings = JSON.stringify({ ...options, timeoutMs: fault === 'deadline' ? 100 : 3000 })
  const source =
    fault === 'import'
      ? "throw Error('private-value')"
      : `import assert from 'node:assert/strict'\nexport const options = ${settings}\n` +
        `export default async function({page}) { ${body} }`
  writeFileSync(join(cwd, 'scenario.mjs'), source)
  const result = spawnSync(process.execPath, [script, 'scenario.mjs'], {
    cwd,
    env: { ...process.env, GUARD_SMOKE: '0', FIXTURE_FAULT: fault },
    encoding: 'utf8',
    timeout: 10000
  })
  const expectFailure = Boolean(body || fault || setupError)
  assert.doesNotMatch(result.stdout, /SCAN_BLOCKED|SCAN_ERROR|Scenario executed: No/)
  assert.equal(result.status, expectFailure ? 1 : 0, result.stderr + result.stdout)
  const out = join(cwd, 'test-results')
  const dirs = readdirSync(out)
  assert.equal(dirs.length, 1)
  const dir = join(out, dirs[0])
  const name = expectFailure ? 'failed.json' : 'verified.json'
  assert.deepEqual(readdirSync(dir), [name])
  const text = readFileSync(join(dir, name), 'utf8')
  assert.doesNotMatch(text, /private-value|guard-scan-|PrivateErrorName|PRIVATE_CODE/)
  const report = JSON.parse(text)
  if (setupError) {
    assert.doesNotMatch(result.stdout, /fixture-vite|fixture-playwright/)
    assert.equal(report.category, 'setup')
    assert.equal(report.stage, 'setup')
    assert.equal(report.error.code, setupError)
    assert.equal(report.cleanup.browser, 'not-started')
    assert.equal(report.retryAfterFix, false)
    assert.deepEqual(report.audit, [])
    if (setupError === 'VITE_CONFIG_FOUND') {
      for (const hint of ['options.files', 'options.origin', 'ignoreViteConfig']) {
        assert.ok(result.stdout.includes(hint))
        assert.ok(report.error.reason.includes(hint))
      }
    }
  } else if (!expectFailure) {
    if (options.files || options.origin) assert.doesNotMatch(result.stdout, /fixture-vite/)
    else assert.match(result.stdout, /fixture-vite-ready/)
  }
  return report
}

const wait = 'await page.waitForSelector()'

test('a successful scenario writes only the verified result', (t) => {
  const result = runFixture(t, '')
  assert.deepEqual(result.audit, ['MOCK_READY', 'CLOSED'])
  assert.equal(result.frames.length, 2)
  assert.equal(result.launches.length, 1)
  assert.equal(result.launches[0].outcome, 'launched')
  assert.equal(result.launches[0].process.state, 'unobserved')
  assert.deepEqual(
    result.shutdown.map((c) => [c.resource, c.outcome]),
    [
      ['context', 'closed'],
      ['browser', 'closed']
    ]
  )
})

test('loopbackFiles applies only to files and releases its port after the browser', (t) => {
  const result = runFixture(t, '', { options: { files: {}, loopbackFiles: true } })
  assert.deepEqual(
    result.shutdown.map((c) => [c.resource, c.outcome]),
    [
      ['context', 'closed'],
      ['browser', 'closed'],
      ['file-port', 'closed']
    ]
  )
  for (const options of [
    { loopbackFiles: true },
    { loopbackFiles: 'true', files: {} },
    { loopbackFiles: false, origin: 'http://127.0.0.1:5173' }
  ])
    runFixture(t, '', { options, setupError: 'INVALID_LOOPBACK_FILES' })
})

test('a Vite config stops setup before loading Vite or Playwright and explains the alternatives', (t) => {
  for (const options of [{}, { ignoreViteConfig: false }]) {
    runFixture(t, '', { options, config: 'vite.config.js', setupError: 'VITE_CONFIG_FOUND' })
  }
})

test('Vite keeps config and env loading disabled with and without the opt-in', (t) => {
  runFixture(t, '', { options: {} })
  const config = 'vite.config.ts'
  for (const viteVersion of ['7.0.0', '8.0.0']) {
    const report = runFixture(t, '', { options: { ignoreViteConfig: true }, config, viteVersion })
    assert.deepEqual(report.audit, ['MOCK_READY', 'CLOSED'])
  }
})

test('files and origin bypass the built-in server even when a Vite config exists', (t) => {
  const config = 'vite.config.js'
  for (const options of [{ files: {} }, { origin: 'http://127.0.0.1:5173' }]) {
    const report = runFixture(t, '', { options, config })
    assert.deepEqual(report.audit, ['MOCK_READY', 'CLOSED'])
  }
})

test('reject non-boolean and conflicting Vite options before starting any services', (t) => {
  for (const options of [
    { ignoreViteConfig: 'true' },
    { ignoreViteConfig: null },
    { ignoreViteConfig: true, files: {} },
    { ignoreViteConfig: true, origin: 'http://127.0.0.1:5173' }
  ]) {
    runFixture(t, '', { options, config: 'vite.config.js', setupError: 'INVALID_VITE_OPTION' })
  }
})

test('scenario failures omit raw errors and restrict reruns to known cases', (t) => {
  for (const [body, name, retry] of [
    [wait, 'TimeoutError', true],
    ["assert.fail('private-value')", 'AssertionError', true],
    ["throw Error('private-value')", 'Error', false]
  ]) {
    const result = runFixture(t, body)
    assert.equal(result.category, 'scenario')
    assert.equal(result.stage, 'scenario')
    assert.equal(result.error.name, name)
    assert.ok(result.error.reason)
    assert.equal(result.error.line, 3)
    if (body === wait) assert.equal(result.error.operation, 'page.waitForSelector')
    assert.equal(result.finalCheck, 'passed')
    assert.equal(result.exitCode, 1)
    assert.deepEqual(result.audit, ['MOCK_READY', 'TEST_FAILED', 'CLOSED'])
    assert.equal(result.cleanup.browser, 'closed')
    assert.equal(result.retryAfterFix, retry)
  }
  const unknown = runFixture(
    t,
    "throw Object.assign(Error('private-value'), {name:'PrivateErrorName', code:'PRIVATE_CODE'})"
  )
  assert.equal(unknown.retryAfterFix, false)
  const wrapped = runFixture(
    t,
    "throw Object.assign(Error('private-value', {cause: Error('private-value')}), {name:'TimeoutError'})"
  )
  assert.equal(wrapped.retryAfterFix, false)
})

test('import and launch failures cannot authorize a rerun', (t) => {
  const load = runFixture(t, '', { fault: 'import' })
  assert.equal(load.category, 'setup')
  assert.equal(load.stage, 'import')
  assert.equal(load.cleanup.browser, 'not-started')
  assert.equal(load.retryAfterFix, false)
  const start = runFixture(t, '', { fault: 'launch' })
  assert.deepEqual(start.audit, ['BROWSER_START'])
  assert.equal(start.retryAfterFix, false)
  assert.equal(start.launches[0].retry, 'disabled')
})

test('reject invalid launch options and block retries without owned process evidence', (t) => {
  runFixture(t, '', { options: { retryLaunch: 'yes' }, setupError: 'INVALID_RETRY_OPTION' })
  const result = runFixture(t, '', {
    fault: 'pipe',
    options: { files: {}, retryLaunch: true, video: true }
  })
  assert.deepEqual(result.audit, ['BROWSER_START'])
  assert.equal(result.launches.length, 1)
  const [attempt] = result.launches
  assert.equal(attempt.reason, 'early-close')
  assert.equal(attempt.brokenPipe, true)
  assert.equal(attempt.crashpad, true)
  assert.equal(attempt.timeoutMs, 30000)
  assert.ok(attempt.elapsedMs >= 0)
  assert.ok(['unconfirmed', 'environment'].includes(attempt.retry))
  assert.deepEqual(result.shutdown, [])
  assert.equal(result.finalCheck, 'not-run')
  assert.equal(result.cleanup.browser, 'unconfirmed')
  assert.equal(result.retryAfterFix, false)
})

test('an abnormal child exit overrides an apparently successful close', (t) => {
  for (const fault of ['nonzero', 'signal']) {
    const result = runFixture(t, '', { fault })
    assert.deepEqual(result.audit, ['MOCK_READY', 'CLOSE_FAILED'])
    assert.equal(result.category, 'cleanup')
    assert.equal(result.cleanup.browser, 'unconfirmed')
    assert.equal(result.retryAfterFix, false)
    assert.equal(result.launches[0].process.signaled, fault === 'signal')
  }
})

test('record the failed resource without losing the earlier scenario failure', (t) => {
  const result = runFixture(t, "assert.fail('private-value')", {
    fault: 'context-close',
    options: {}
  })
  assert.deepEqual(result.audit, ['MOCK_READY', 'TEST_FAILED', 'CLOSE_FAILED'])
  assert.equal(result.error.name, 'AssertionError')
  assert.equal(result.category, 'cleanup')
  assert.equal(result.finalCheck, 'passed')
  assert.equal(result.retryAfterFix, false)
  assert.deepEqual(
    result.shutdown.map((c) => [c.resource, c.outcome]),
    [
      ['context', 'failed'],
      ['browser', 'closed'],
      ['server', 'closed']
    ]
  )
})

test('a test deadline is distinct from a scenario action timeout', (t) => {
  const deadline = runFixture(t, 'await new Promise(() => {})', { fault: 'deadline' })
  assert.equal(deadline.retryAfterFix, false)
  assert.deepEqual(deadline.audit, ['MOCK_READY', 'TIMEOUT', 'CLOSED'])
})

test('an action timeout cannot mask a failed frame check, page error or failed cleanup', (t) => {
  for (const fault of ['locked', 'pending', 'page']) {
    const result = runFixture(t, wait, { fault })
    assert.equal(result.category, 'guard')
    assert.equal(result.finalCheck, 'failed')
    assert.ok(result.audit.includes(fault === 'page' ? 'PAGE_ERROR' : 'FINAL_STATE'))
    assert.equal(result.scenarioError.name, 'TimeoutError')
    assert.equal(result.retryAfterFix, false)
  }
  const close = runFixture(t, wait, { fault: 'close' })
  assert.equal(close.category, 'cleanup')
  assert.ok(close.audit.includes('CLOSE_FAILED'))
  assert.ok(!close.audit.includes('CLOSED'))
  assert.equal(close.cleanup.browser, 'unconfirmed')
  assert.equal(close.retryAfterFix, false)
})

const earlyExit = 'browserType.launch: Target page, context or browser has been closed'

test('startup hints omit environment values and raw browser output', () => {
  const home = 'Z' + ':/private-value'
  const local = home + '/AppData/Local'
  const env = { USERPROFILE: home, LOCALAPPDATA: local, TEMP: local + '/Temp' }
  assert.equal(environment(env, 'win32').profile, 'standard-paths')
  assert.equal(environment({}, 'win32').profile, 'unknown')
  for (const [extra, expected] of [
    [{ TMP: home }, 'redirected'],
    [{ TEMP: local + '/#!sandbox.test' }, 'sandbox-hint'],
    [{ CODEX_SANDBOX: 'private-value' }, 'sandbox-hint']
  ]) {
    const result = environment({ ...env, ...extra }, 'win32')
    assert.equal(result.profile, expected)
    assert.doesNotMatch(JSON.stringify(result), /private-value/)
  }
  const error = Error(earlyExit + '\r\nprivate-value crashpad TransactNamedPipe (0x6D)')
  assert.deepEqual(launchError(error), {
    reason: 'early-close',
    crashpad: true,
    pipe: true,
    brokenPipe: true
  })
  assert.equal(launchError(Error('TransactNamedPipe')).reason, 'pipe-error')
})

const exited = {
  state: 'exited',
  exitCode: 0,
  signaled: false,
  profile: 'removed',
  processCheck: 'clear'
}
const launchOptions = { args: ['--headless'], timeout: 30000 }

function launchFixture({
  enabled = true,
  profile = 'standard-paths',
  status = {},
  error = Error(earlyExit),
  recover = false
} = {}) {
  const trace = { launches: [], environment: { profile }, audit: [] }
  const markers = []
  const checks = []
  let stops = 0
  const monitor = monitorLaunch(
    {
      launch({ args }) {
        markers.push(args.at(-1))
        if (recover && markers.length === 2) return { ready: true }
        throw error
      }
    },
    trace,
    enabled,
    () => ({
      stop() {
        stops++
      },
      inspect(check) {
        checks.push(check)
        return { ...exited, ...status }
      }
    })
  )
  return { trace, markers, checks, error, monitor, stops: () => stops }
}

test('retry a confirmed early exit once, with a fresh marker even if the retry fails', async () => {
  for (const recover of [true, false]) {
    const f = launchFixture({ recover })
    const launch = f.monitor.engine.launch(launchOptions)
    if (recover) {
      assert.equal((await launch).ready, true)
      f.trace.audit.push('CLOSE_TIMEOUT')
      await f.monitor.finish()
    } else {
      await assert.rejects(launch, f.error)
      assert.equal(f.trace.launches[1].retry, 'limit')
    }
    assert.equal(f.trace.launches[0].retry, 'retry-once')
    assert.deepEqual(f.checks, [true, recover])
    assert.equal(f.markers.length, 2)
    assert.notEqual(f.markers[0], f.markers[1])
    assert.equal(f.stops(), 2)
    assert.doesNotMatch(JSON.stringify(f.trace), /pointer-lock-guard-run/)
  }
})

test('neither browser log text nor partial process evidence can authorize a launch retry', async () => {
  const unsafe = [
    { enabled: false },
    { error: Error(earlyExit + '\n' + 'x'.repeat(32768) + '<kill>') },
    { error: Error(earlyExit, { cause: Error('private-value') }) },
    { error: Object.assign(Error(earlyExit), { code: 'EIO' }) },
    { error: Object.assign(Error(earlyExit), { signal: 'SIGTERM' }) },
    ...['sandbox-hint', 'redirected', 'unknown'].map((profile) => ({ profile })),
    ...['private-value', 'EACCES', 'ENOENT', 'timeout', 'cleanup failed'].map((message) => ({
      error: Error(message === 'private-value' ? message : earlyExit + '\n' + message)
    })),
    ...[
      { state: 'unobserved' },
      { state: 'ambiguous' },
      { state: 'running' },
      { state: 'closing' },
      { exitCode: 1 },
      { signaled: true },
      { profile: 'unknown' },
      { profile: 'present' },
      { processCheck: 'present' },
      { processCheck: 'unknown' },
      { processCheck: undefined }
    ].map((status) => ({ status }))
  ]
  for (const options of unsafe) {
    const f = launchFixture(options)
    await assert.rejects(f.monitor.engine.launch(launchOptions), f.error)
    assert.equal(f.markers.length, 1)
    assert.equal(f.stops(), 1)
    assert.doesNotMatch(JSON.stringify(f.trace), /private-value/)
  }
})

test('overlapping launches observe only their own marked Edge child without starting a process', async () => {
  async function simulate(exitCode) {
    const trace = { audit: [], environment: {}, launches: [] }
    const monitor = monitorLaunch(
      {
        async launch({ args }) {
          await Promise.resolve()
          simulateChild(args, exitCode)
          return {}
        }
      },
      trace,
      false
    )
    await monitor.engine.launch(launchOptions)
    const observed = await monitor.finish()
    assert.equal(observed.state, 'exited')
    assert.equal(observed.exitCode, exitCode)
    assert.doesNotMatch(JSON.stringify(trace), /dev_profile|--headless|msedge\.exe/)
  }
  await Promise.all([simulate(0), simulate(1)])
})
