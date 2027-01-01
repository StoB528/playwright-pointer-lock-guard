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
import { scan } from '../runner/scan.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'guard-scan-'))
  t.after(() => rmSync(root, { recursive: true }))
  return root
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

test('the runner rejects a flagged helper before evaluating the scenario', (t) => {
  const cwd = fixture(t)
  writeFileSync(
    join(cwd, 'scenario.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync('ran',''); await import('./helper.mjs')"
  )
  writeFileSync(join(cwd, 'helper.mjs'), "import 'playwright'")
  const script = fileURLToPath(new URL('../runner/run.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, 'scenario.mjs'], {
    cwd,
    encoding: 'utf8',
    timeout: 10000
  })
  assert.equal(result.status, 1)
  assert.match(result.stdout, /REVIEW helper.mjs/)
  assert.match(result.stdout, /Review the scenario/)
  assert(!existsSync(join(cwd, 'ran')))
  assert(!existsSync(join(cwd, 'test-results')))
})

// The child runs the production CLI against an in-memory stand-in. No browser or server.
function fakeBrowser(policy) {
  const fault = process.env.FIXTURE_FAULT
  if (fault === 'launch') throw Error('private-value')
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
    close() {}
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
    `console.log('fixture-playwright')
    export const chromium = { launch: () => (${fakeBrowser})(policy) }`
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
