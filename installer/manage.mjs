import * as fs from 'node:fs'
import { join, resolve, dirname, parse } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir, release } from 'node:os'
import { randomUUID } from 'node:crypto'
import { command, confirm, launch, receipt, report, step } from './diagnostics.mjs'
import assert from 'node:assert/strict'
import {
  hash,
  bytes,
  read,
  stat,
  directory,
  inventory,
  write,
  replace,
  removeKnown,
  renameDirectory
} from './files.mjs'
import { dependencies, prepare } from './dependencies.mjs'
import { checkBrowserPath, prepareBrowsers } from './shell.mjs'
import { checkLocation, exclusively, transaction } from './recovery.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const version = JSON.parse(bytes(join(source, 'package.json'))).version
const payload = [
  'Verify.cmd',
  'Uninstall.cmd',
  'LICENSE',
  'package.json',
  'package-lock.json',
  'src/index.mjs',
  'src/documents.mjs',
  'src/mock.mjs',
  'examples/view.html',
  'runner/run.mjs',
  'runner/lifecycle.mjs',
  'runner/scan.mjs',
  ...[
    'launch.cmd',
    'diagnostics.mjs',
    'manage.mjs',
    'files.mjs',
    'recovery.mjs',
    'dependencies.mjs',
    'shell.mjs',
    'policy.txt',
    'smoke.mjs',
    'scenario.mjs'
  ].map((n) => 'installer/' + n)
]
function local(path) {
  assert(
    /^[a-z]:[\\/]/i.test(path ?? '') && !/[\r\n]/.test(path),
    'Use an absolute local Windows path'
  )
  assert(resolve(path) !== parse(resolve(path)).root, 'Choose a folder below the drive root')
  return resolve(path)
}
function decode(data) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    data ?? Buffer.alloc(0)
  )
  assert(!text.includes('\0'), 'Expected UTF-8 instructions')
  return text
}
function block(root, dest) {
  const runner = join(dest, 'runner/run.mjs').replaceAll("'", "''")
  return decode(bytes(join(root, 'installer/policy.txt')))
    .trim()
    .replaceAll('@RUN@', () => runner)
}
function added(original, policy) {
  const text = decode(original)
  assert(
    !text.includes('pointer-lock-guard:'),
    'Existing guard instructions. Review the previous installation.'
  )
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  return (text ? eol + eol : '') + policy.replace(/\r?\n/g, eol) + eol
}
function subtract(current, original, addition) {
  const text = decode(current)
  const pos = text.indexOf(addition)
  assert(
    pos >= 0 && text.split('pointer-lock-guard:').length === 3,
    'Missing, duplicate or changed instruction block. Review AGENTS.md and the backup.'
  )
  const left = text.slice(0, pos)
  const right = text.slice(pos + addition.length)
  const separate = left && right && !/[\r\n]$/.test(left) && !/^[\r\n]/.test(right)
  const rest = left + (separate ? (addition.includes('\r\n') ? '\r\n' : '\n') : '') + right
  return !rest && original === null ? null : Buffer.from(rest)
}
function smoke(root) {
  const output = command(
    'Protected Chromium Headless Shell check',
    process.execPath,
    [join(root, 'installer/smoke.mjs')],
    {},
    true
  )
  if (process.env.PPLG_RECEIPTS === '1') {
    const records = output.split(/\r?\n/).filter((line) => line.startsWith('PPLG/1 '))
    assert.deepEqual(records, ['PPLG/1 smoke 1'], 'Expected one verified browser session')
    receipt('smoke 1')
  }
}
function checkStreams(file) {
  if (!stat(file)) return
  const ps = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script =
    "$ErrorActionPreference='Stop'; $s=@(Get-Item -LiteralPath $env:GUARD_FILE -Force -Stream *); " +
    "if($s.Count -ne 1 -or $s[0].Stream -ne ':$DATA'){throw 'Review alternate data streams before continuing'}"
  command(
    'Check instruction file streams',
    ps,
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...process.env, GUARD_FILE: file } }
  )
}
function snapshot(root, file, current) {
  directory(root)
  const meta = bytes(join(root, 'restore.json'))
  assert.equal(hash(meta), bytes(join(root, 'restore.sha256')).toString(), 'Restore record damaged')
  const m = JSON.parse(meta)
  assert(
    m.version === version && m.file === file,
    'Different release or CODEX_HOME. Use the original settings.'
  )
  const files = inventory(root)
  const { ['restore.json']: ignored, ['restore.sha256']: checksum, ...actual } = files
  assert.deepEqual(
    actual,
    m.files,
    'Installation changed. Check for added, missing or edited files.'
  )
  const original = read(join(root, 'original.bin'))
  assert.equal(hash(original), m.before, 'Backup mismatch')
  dependencies(join(root, 'node_modules'))
  const addition = added(original, block(root, root))
  assert.equal(
    hash(Buffer.from(decode(original) + addition)),
    m.after,
    'Inconsistent restore record'
  )
  const next = subtract(current, original, addition)
  return { files, next, madeHome: m.madeHome }
}

// The test suite supplies a fixture check to exercise file transactions without a browser.
export function manage(action, { home, base, offline }, test = smoke, provision = prepareBrowsers) {
  step('Validate directories and personal instructions')
  assert(['install', 'uninstall', 'verify'].includes(action))
  directory(base)
  directory(stat(home) ? home : dirname(home))
  const dest = join(base, 'PlaywrightPointerLockGuard')
  const file = join(home, 'AGENTS.md')
  checkLocation(source, dest)
  const change = transaction(dest, file, version)
  if (change.recover(action, snapshot) && action === 'uninstall') return
  const madeHome = !stat(home)
  const noOverride = () =>
    assert(
      !stat(join(home, 'AGENTS.override.md')),
      'AGENTS.override.md exists. Review instruction precedence before continuing.'
    )
  if (action !== 'uninstall') noOverride()
  const current = read(file)
  if (action !== 'uninstall' && current)
    assert(current.length <= 32768, 'Review the instruction size')
  if (stat(dest)) {
    step('Verify installed files, backup and instructions')
    const saved = snapshot(dest, file, current)
    if (action !== 'uninstall') {
      test(dest)
      step('Recheck installation after browser test')
      noOverride()
      assert.equal(
        hash(read(file)),
        hash(current),
        'Instructions changed during verification. Retry Verify.cmd.'
      )
      assert.deepEqual(
        inventory(dest),
        saved.files,
        'Installation changed during verification. Retry Verify.cmd.'
      )
      console.log(
        'Verified version',
        version,
        'including the instruction block, dependencies and backup.'
      )
      return
    }
    checkStreams(file)
    step('Restore instructions and remove verified files')
    const id = randomUUID()
    change.begin(action, id, {
      plain: saved.next,
      next: saved.next,
      files: saved.files,
      madeHome: saved.madeHome
    })
    try {
      // Keep the installed runner available until the instructions no longer reference it.
      replace(file, current, saved.next, id)
      change.retire(dest + '.retired-' + id, saved.files, hash(saved.next), saved.madeHome)
    } catch (error) {
      report(
        'Removal interrupted. Review AGENTS.md, close guard tests and retry Uninstall.cmd from the extracted release.'
      )
      throw error
    }
    return
  }
  assert(action === 'install', 'No installation found for this account')
  checkStreams(file)
  step('Prepare staged files')
  const copyOffline = offline && dependencies(offline)
  const addition = added(current, block(source, dest))
  const next = Buffer.from(decode(current) + addition)
  assert(next.length <= 32768, 'Review the instruction size before installing')
  const id = randomUUID()
  const stage = dest + '.stage-' + id
  if (provision === prepareBrowsers) checkBrowserPath(stage)
  fs.mkdirSync(stage)
  let known, meta, expected
  try {
    for (const name of payload) write(join(stage, name), bytes(join(source, name)))
    prepare(stage, offline, copyOffline)
    provision(stage, offline)
    step('Record installation inventory')
    known = inventory(stage)
    test(stage)
    step('Confirm staged files before installation')
    assert.deepEqual(inventory(stage), known, 'Staging contents changed')
    noOverride()
    assert(!stat(dest), 'Another installation appeared')
    assert.equal(hash(read(file)), hash(current), 'Concurrent instruction edit. No overwrite.')
    // No personal data goes into the staging directory until the smoke check
    // succeeds and the pending record can account for every backup file.
    const files = { ...known }
    if (current !== null) files['original.bin'] = hash(current)
    meta = JSON.stringify({
      version,
      file,
      madeHome,
      before: hash(current),
      after: hash(next),
      files
    })
    expected = { ...files, 'restore.json': hash(meta), 'restore.sha256': hash(hash(meta)) }
    change.begin(action, id, { plain: current, next, files: expected, madeHome })
  } catch (error) {
    if (known) removeKnown(stage, known)
    else {
      report('Incomplete staging directory retained: ' + stage.slice(base.length + 1))
      console.error('Setup stopped before inventory. Review this incomplete staging folder:', stage)
    }
    throw error
  }
  try {
    step('Save and verify instruction backup')
    if (current !== null) write(join(stage, 'original.bin'), current, true)
    write(join(stage, 'restore.json'), meta, true)
    write(join(stage, 'restore.sha256'), hash(meta), true)
    assert.deepEqual(inventory(stage), expected, 'Staging contents changed before publication')
    if (madeHome) fs.mkdirSync(home)
    directory(home)
    renameDirectory(stage, dest)
    checkStreams(file)
    step('Commit and verify instruction changes')
    replace(file, current, next, id)
    noOverride()
    assert.equal(hash(read(file)), hash(next), 'Instructions changed during install')
    snapshot(dest, file, next)
    change.finish()
  } catch (error) {
    report(
      'Setup interrupted. Kept the files and backup. Check AGENTS.md, then retry Install.cmd or Uninstall.cmd from the extracted release.'
    )
    throw error
  }
  // Only a fresh, committed installation may issue this receipt. A recheck cannot.
  receipt('installed ' + hash(meta))
}

async function main(action, yes, args) {
  step('Check Windows, arguments and profile')
  assert(
    process.platform === 'win32' &&
      Number(release().split('.')[2]) >= 22000 &&
      (action === 'uninstall' || process.arch === 'x64'),
    'This installer requires Windows 11 and x64 Node.js.'
  )
  assert(
    Number(process.versions.node.split('.')[0]) >= 22,
    'Install Node.js 22+ from https://nodejs.org/en/download'
  )
  const trial = args[0] === '--profile-root'
  if (trial) assert(yes, 'An isolated profile requires --yes')
  const base = local(trial ? args[1] : process.env.LOCALAPPDATA)
  const home = trial
    ? join(base, 'codex')
    : local(process.env.CODEX_HOME || join(homedir(), '.codex'))
  checkLocation(source, join(base, 'PlaywrightPointerLockGuard'))
  if (trial) {
    assert(
      base.toLowerCase() !== local(process.env.LOCALAPPDATA).toLowerCase(),
      'Use a separate trial folder'
    )
    assert(
      home.toLowerCase() !==
        local(process.env.CODEX_HOME || join(homedir(), '.codex')).toLowerCase(),
      'The trial must use a separate Codex home'
    )
    directory(base)
    directory(home)
    args.splice(0, 2)
  }
  report(
    'Profile: ' + (trial ? 'isolated' : process.env.CODEX_HOME ? 'custom Codex home' : 'default')
  )
  const offline = action === 'install' && args[0] === '--offline-from' ? local(args[1]) : undefined
  assert(args.length === (offline ? 2 : 0), 'Unexpected arguments')
  report('Playwright Pointer Lock Guard ' + version + ' ' + action)
  console.log('Installation:', join(base, 'PlaywrightPointerLockGuard'))
  console.log('Instructions:', join(home, 'AGENTS.md'))
  if (action === 'install') {
    console.log(
      'Install private copies of Chromium Headless Shell and FFmpeg (about 291 MiB plus temporary space).'
    )
    console.log(
      offline
        ? 'Require matching builds in the standard Playwright cache. No downloads.'
        : 'Copy matching builds from the standard cache or download them using Playwright.'
    )
    console.log('Back up existing instructions and append one marked section after a guarded test.')
    console.log(
      offline
        ? 'Check and copy dependencies from ' + offline
        : 'Use npm to install pinned Playwright packages without scripts.'
    )
    console.log('An existing installation will only be verified.')
  } else if (action === 'uninstall')
    console.log('Remove the marked block, installation and backup. Stop all tests first.')
  if (action !== 'verify') {
    if (stat(join(base, 'PlaywrightPointerLockGuard.pending.json')))
      report(
        'A pending operation was found. This command may finish its cleanup before continuing.'
      )
    await confirm(yes)
  }
  step('Lock installation directory and Codex home')
  await exclusively(base, home, () => manage(action, { home, base, offline }))
  console.log('PASS:', action, version)
  if (action !== 'verify') console.log('Start a new Codex session to reload personal instructions.')
}

if (
  process.argv[1] &&
  stat(process.argv[1]) &&
  fs.realpathSync.native(process.argv[1]).toLowerCase() ===
    fs.realpathSync.native(fileURLToPath(import.meta.url)).toLowerCase()
) {
  const [action, ...args] = process.argv.slice(2)
  await launch(
    action,
    args,
    join(process.env.LOCALAPPDATA || '', 'PlaywrightPointerLockGuard-logs'),
    (yes, rest) => main(action, yes, rest)
  )
}
