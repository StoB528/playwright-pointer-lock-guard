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

function checkCommands(dir) {
  assert.equal(process.platform, 'win32')
  const profile = join(dir, 'trial profile')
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
  assert.deepEqual(events, [
    'PPLG/1 smoke 1',
    'PPLG/1 installed ' + fs.readFileSync(join(installed, 'restore.sha256'), 'utf8')
  ])
  assert.deepEqual(fs.readFileSync(join(installed, 'original.bin')), original)
  const active = fs.readFileSync(file)
  assert(active.includes('pointer-lock-guard:begin'))
  assert.deepEqual(invoke('Verify'), ['PPLG/1 smoke 1'])
  assert.deepEqual(fs.readFileSync(file), active)
  assert.deepEqual(invoke('Uninstall'), [])
  assert.deepEqual(fs.readFileSync(file), original)
  assert.deepEqual(fs.readdirSync(profile), ['codex'])
  assert.deepEqual(fs.readdirSync(home), ['AGENTS.md'])
  assert(!fs.existsSync(env.CODEX_HOME))
  assert(!fs.existsSync(join(fallback, 'PlaywrightPointerLockGuard')))
  console.log('PASS: isolated Windows commands and exact instruction restoration')
}

const base = fs.realpathSync.native(tmpdir())
const dir = fs.mkdtempSync(join(base, 'guard-release-'))
try {
  if (process.argv[2] === 'package') checkPackage(dir)
  else if (process.argv[2] === 'cmd') checkCommands(dir)
  else assert.fail('Expected package or cmd')
} finally {
  assert.equal(dirname(dir), base)
  assert.equal(fs.realpathSync.native(dir), dir)
  fs.rmSync(dir, { recursive: true, maxRetries: 3 })
}
