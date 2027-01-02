import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const root = dirname(import.meta.dirname)
const modules = join(root, 'node_modules')
const options = { stdio: 'inherit', windowsHide: true, timeout: 240000 }

function checkPackage(dir) {
  const npm = process.env.npm_execpath
  assert(npm, 'Run npm run test:package')
  const flags = ['--ignore-scripts', '--no-audit', '--no-fund']
  execFileSync(process.execPath, [npm, 'pack', '--pack-destination', dir, ...flags], {
    ...options,
    cwd: root
  })
  const { name, version, peerDependencies, devDependencies } = JSON.parse(
    fs.readFileSync(join(root, 'package.json'))
  )
  const archive = name + '-' + version + '.tgz'
  assert.deepEqual(fs.readdirSync(dir), [archive])

  // Use a different package name so self-references cannot mask missing exports.
  const consumer = {
    name: 'guard-consumer',
    private: true,
    type: 'module',
    dependencies: peerDependencies,
    devDependencies: { '@types/node': devDependencies['@types/node'] }
  }
  fs.writeFileSync(join(dir, 'package.json'), JSON.stringify(consumer))
  // Reuse the locked dependency resolutions. npm updates only the temporary lockfile.
  fs.copyFileSync(join(root, 'package-lock.json'), join(dir, 'package-lock.json'))
  const run = (args) => execFileSync(process.execPath, args, { ...options, cwd: dir })
  run([npm, 'install', './' + archive, '--include=dev', '--prefer-offline', ...flags])
  const installed = join(dir, 'node_modules', name)
  assert(fs.lstatSync(installed).isDirectory())
  assert.equal(JSON.parse(fs.readFileSync(join(installed, 'package.json'))).version, version)
  for (const item of ['installer', 'runner', 'tests', 'Install.cmd', '.github']) {
    assert(!fs.existsSync(join(installed, item)), 'Unexpected package entry: ' + item)
  }
  // Compile and execute the public imports from the same examples as the type suite.
  fs.copyFileSync(join(root, 'tests/types.test.ts'), join(dir, 'consumer.ts'))
  run([
    join(modules, 'typescript/bin/tsc'),
    '--strict',
    '--target',
    'ES2022',
    '--module',
    'NodeNext',
    '--exactOptionalPropertyTypes',
    '--noUncheckedIndexedAccess',
    '--verbatimModuleSyntax',
    'consumer.ts'
  ])
  run(['consumer.js'])
  console.log('PASS: installed tarball, public imports and TypeScript declarations')
}

// A locked child frame must fail even if the main page is unlocked.
function checkLockedFrame(dir, installed, env) {
  const cwd = join(dir, 'frame-test')
  fs.mkdirSync(cwd)
  const runner = join(installed, 'runner/run.mjs')
  const files = {
    '/': fs.readFileSync(join(installed, 'examples/view.html'), 'utf8'),
    '/frames': '<!doctype html><iframe width="800" height="600" src="/"></iframe>'
  }
  fs.writeFileSync(
    join(cwd, 'case.mjs'),
    [
      'export const options = ' + JSON.stringify({ files, loopbackFiles: true }),
      'export default async function ({ ctx, requireLock }) {',
      '  const other = await ctx.open("/frames")',
      '  await other.frameLocator("iframe").locator("#view").waitFor()',
      '  await ctx.verify(other)',
      '  const frame = other.frames()[1]',
      '  await frame.click("#view")',
      '  await requireLock(frame, "#view")',
      '}'
    ].join('\n'),
    { flag: 'wx' }
  )
  const invoke = (...args) =>
    execFileSync(process.execPath, [runner, ...args], {
      ...options,
      cwd,
      env,
      stdio: 'pipe',
      encoding: 'utf8'
    })
  invoke('--scan', '.')
  invoke('--scan', 'case.mjs')
  assert.throws(
    () => invoke('case.mjs'),
    (error) => error.status === 1 && /FINAL_STATE/.test(error.stdout)
  )
  const results = join(cwd, 'test-results')
  const runs = fs.readdirSync(results)
  assert.equal(runs.length, 1)
  assert.match(runs[0], /^guard-[a-z0-9]{6}$/i)
  const result = join(results, runs[0])
  assert.deepEqual(fs.readdirSync(result), ['failed.json'])
  const failure = JSON.parse(fs.readFileSync(join(result, 'failed.json')))
  assert.equal(failure.exitCode, 1)
  assert.equal(failure.category, 'guard')
  assert.equal(failure.stage, 'verify')
  assert.equal(failure.finalCheck, 'failed')
  assert.equal(failure.retryAfterFix, false)
  assert.deepEqual(failure.audit, ['MOCK_READY', 'MOCK_READY', 'FINAL_STATE', 'CLOSED'])
  assert.equal(failure.cleanup.browser, 'closed')
  console.log('Runner reported a locked child frame in failed.json only')
}

function checkCommands(dir) {
  assert.equal(process.platform, 'win32')
  const profile = join(dir, 't p')
  const home = join(profile, 'codex')
  const file = join(home, 'AGENTS.md')
  const installed = join(profile, 'PlaywrightPointerLockGuard')
  const original = Buffer.from('\uFEFFExisting instructions\r\nNo final newline')
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(file, original)
  // Even a command that loses its profile argument must stay inside the fixture.
  const fallback = join(dir, 'fallback')
  fs.mkdirSync(fallback)
  const env = {
    ...process.env,
    LOCALAPPDATA: fallback,
    CODEX_HOME: join(fallback, 'codex'),
    PPLG_RECEIPTS: '1',
    GUARD_TRIAL: profile,
    GUARD_MODULES: modules
  }
  const cmd = join(process.env.SystemRoot, 'System32/cmd.exe')
  function invoke(action) {
    const install = action === 'Install' ? ' --offline-from "%GUARD_MODULES%"' : ''
    const command = action + '.cmd --yes --profile-root "%GUARD_TRIAL%"' + install
    const output = execFileSync(cmd, ['/d', '/v:off', '/c', command], {
      ...options,
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
      env,
      cwd: root,
      windowsVerbatimArguments: true
    })
    return output.split(/\r?\n/).filter((line) => line.startsWith('PPLG/1 '))
  }
  const events = invoke('Install')
  const reserved = join(installed, 'browsers/shell/debug.log')
  assert.deepEqual(fs.readdirSync(reserved), [])
  assert.deepEqual(events, [
    'PPLG/1 smoke 1',
    'PPLG/1 installed ' + fs.readFileSync(join(installed, 'restore.sha256'), 'utf8')
  ])
  assert.deepEqual(fs.readFileSync(join(installed, 'original.bin')), original)
  for (const binary of ['shell/chrome-headless-shell.exe', 'ffmpeg-1013/ffmpeg-win64.exe']) {
    const path = join(installed, 'browsers', binary)
    const info = fs.lstatSync(path)
    assert(info.isFile() && info.nlink === 1 && info.size > 0)
    assert.equal(fs.realpathSync.native(path).toLowerCase(), path.toLowerCase())
  }
  // A fresh home with no Playwright cache must still pass all subsequent checks.
  env.USERPROFILE = join(fallback, 'empty home')
  fs.mkdirSync(env.USERPROFILE)
  const active = fs.readFileSync(file)
  assert(active.includes('pointer-lock-guard:begin'))
  assert.deepEqual(invoke('Verify'), ['PPLG/1 smoke 1'])
  const sessions = execFileSync(
    process.execPath,
    [join(installed, 'installer/smoke.mjs'), '--parallel'],
    {
      ...options,
      cwd: profile,
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8'
    }
  )
  assert.equal(sessions.split(/\r?\n/).filter((line) => line === 'PPLG/1 smoke 2').length, 1)
  checkLockedFrame(dir, installed, env)
  assert.deepEqual(fs.readdirSync(reserved), [])
  assert.deepEqual(fs.readFileSync(file), active)
  assert.deepEqual(invoke('Uninstall'), [])
  assert.deepEqual(fs.readFileSync(file), original)
  assert.deepEqual(fs.readdirSync(profile), ['codex'])
  assert.deepEqual(fs.readdirSync(home), ['AGENTS.md'])
  assert(!fs.existsSync(env.CODEX_HOME))
  assert(!fs.existsSync(join(fallback, 'PlaywrightPointerLockGuard')))
  assert(!fs.existsSync(join(env.USERPROFILE, 'AppData/Local/ms-playwright')))
  assert(!fs.existsSync(join(fallback, 'ms-playwright')))
  console.log('PASS: isolated Windows commands and exact instruction restoration')
}

const base = fs.realpathSync.native(tmpdir())
const dir = fs.mkdtempSync(join(base, 'pplg-'))
try {
  if (process.argv[2] === 'package') checkPackage(dir)
  else if (process.argv[2] === 'cmd') checkCommands(dir)
  else assert.fail('Expected package or cmd')
} finally {
  assert.equal(dirname(dir), base)
  assert.equal(fs.realpathSync.native(dir), dir)
  fs.rmSync(dir, { recursive: true, maxRetries: 3 })
}
