import assert from 'node:assert/strict'
import test from 'node:test'
import * as fs from 'node:fs'
import mutableFS from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { manage } from '../installer/manage.mjs'
import { dependencies, prepare } from '../installer/dependencies.mjs'
import { checkLocation, exclusively } from '../installer/recovery.mjs'

const offline = fileURLToPath(new URL('../node_modules', import.meta.url))
const skip = process.platform !== 'win32'
if (!skip)
  assert(
    fs.existsSync(join(offline, 'playwright/package.json')),
    'Run npm ci before installer tests'
  )

function fixture() {
  const temp = fs.realpathSync.native(tmpdir())
  const base = fs.mkdtempSync(join(temp, "Guard user's folder \u00e9-"))
  const home = join(base, 'instructions')
  const dest = join(base, 'PlaywrightPointerLockGuard')
  const file = join(home, 'AGENTS.md')
  const invoke = (action, check = () => {}) => manage(action, { home, base, offline }, check)
  return { base, home, dest, file, invoke }
}

// Simulate edits and interruptions on the exact filesystem operation under test.
function intercept(t, method, hook, run) {
  const original = mutableFS[method]
  const replacement = t.mock.method(mutableFS, method, (...args) =>
    hook(() => original(...args), ...args)
  )
  syncBuiltinESMExports()
  try {
    return run()
  } finally {
    replacement.mock.restore()
    syncBuiltinESMExports()
  }
}

test('offline setup rejects a changed file before copying its bytes', { skip }, (t) => {
  const { base } = fixture()
  const copy = dependencies(offline)
  const change = (read, file) => (file.startsWith(offline) ? Buffer.from('changed') : read())
  // Simulate a different first read without editing the checkout's dependencies.
  assert.throws(
    () => intercept(t, 'readFileSync', change, () => prepare(base, offline, copy)),
    /Offline dependency changed/
  )
  assert.deepEqual(fs.readdirSync(base), [])
  fs.rmdirSync(base)
})

test(
  'installed copies stay in their profile and competing commands cannot share either directory',
  { skip },
  async () => {
    const { base, home, dest } = fixture()
    fs.mkdirSync(dest)
    checkLocation(dest, dest)
    assert.throws(
      () => checkLocation(dest, join(home, 'PlaywrightPointerLockGuard')),
      /another location/
    )
    await exclusively(base, home, async () => {
      await assert.rejects(exclusively(base.toUpperCase(), dest, assert.fail), /Cannot lock/)
      await assert.rejects(exclusively(dest, home, assert.fail), /Cannot lock/)
    })
    await exclusively(base, home, () => fs.rmdirSync(dest))
    fs.rmdirSync(base)
  }
)

test(
  'interrupted changes resume safely across directory and instruction renames',
  { skip },
  (t) => {
    const { base, home, dest, file, invoke } = fixture()
    fs.mkdirSync(home)
    fs.writeFileSync(file, 'original')
    const pending = dest + '.pending.json'
    function interrupt(action, match, after) {
      const hook = (rename, from, to) => {
        if (!match(from, to)) return rename()
        if (after) rename()
        throw Error('interrupted')
      }
      assert.throws(() => intercept(t, 'renameSync', hook, () => invoke(action)), /interrupted/)
      assert(fs.existsSync(pending))
    }
    const publish = (from, to) => to === dest
    const edit = (from, to) => to === file
    const retire = (from) => from === dest
    interrupt('install', publish, false)
    assert(!fs.existsSync(dest))
    interrupt('install', publish, true)
    assert.equal(fs.readFileSync(file, 'utf8'), 'original')
    assert.throws(() => invoke('verify'), /block/)
    assert(fs.existsSync(pending))
    const extra = join(dest, 'additional.txt')
    fs.writeFileSync(extra, 'keep')
    assert.throws(() => invoke('install'), /Pending files changed/)
    assert.equal(fs.readFileSync(extra, 'utf8'), 'keep')
    fs.unlinkSync(extra)
    invoke('install')
    assert(!fs.existsSync(pending))
    interrupt('uninstall', edit, false)
    assert(fs.readFileSync(file, 'utf8').includes('pointer-lock-guard:begin'))
    const temporary = file + '.' + JSON.parse(fs.readFileSync(pending)).record.id
    fs.writeFileSync(temporary, 'unexpected')
    assert.throws(() => invoke('uninstall'), /temporary/)
    assert.equal(fs.readFileSync(temporary, 'utf8'), 'unexpected')
    fs.writeFileSync(temporary, 'original')
    interrupt('uninstall', edit, true)
    assert(!fs.existsSync(temporary))
    assert.equal(fs.readFileSync(file, 'utf8'), 'original')
    assert(fs.existsSync(dest))
    interrupt('uninstall', retire, true)
    assert(!fs.existsSync(dest))
    const duringCleanup = (unlink, path) => {
      unlink()
      if (path.startsWith(dest + '.retired-')) throw Error('during cleanup')
    }
    assert.throws(
      () => intercept(t, 'unlinkSync', duringCleanup, () => invoke('uninstall')),
      /during cleanup/
    )
    invoke('uninstall')
    assert.equal(fs.readFileSync(file, 'utf8'), 'original')
    fs.unlinkSync(file)
    fs.rmdirSync(home)
    fs.rmdirSync(base)
  }
)

test(
  'an edit immediately after replacement preserves the runner, backup and edit',
  { skip },
  (t) => {
    const { base, home, dest, file, invoke } = fixture()
    fs.mkdirSync(home)
    fs.writeFileSync(file, 'original')
    const append = (rename, from, to) => {
      rename()
      if (to === file) fs.appendFileSync(file, 'new line\n')
    }
    assert.throws(
      () => intercept(t, 'renameSync', append, () => invoke('install')),
      /changed|Concurrent/
    )
    const runner = join(dest, 'runner/run.mjs')
    assert(fs.existsSync(runner))
    assert.equal(fs.readFileSync(join(dest, 'original.bin'), 'utf8'), 'original')
    const instructions = fs.readFileSync(file, 'utf8')
    assert(instructions.includes(runner.replaceAll("'", "''")))
    assert(instructions.endsWith('new line\n'))
    const pending = dest + '.pending.json'
    const marker = fs.readFileSync(pending)
    fs.writeFileSync(pending, '{}')
    assert.throws(() => invoke('verify'), /Damaged pending/)
    fs.writeFileSync(pending, marker)
    invoke('verify')
    assert.deepEqual(fs.readFileSync(pending), marker)
    assert.throws(() => intercept(t, 'renameSync', append, () => invoke('uninstall')), /Concurrent/)
    assert.equal(fs.readFileSync(join(dest, 'original.bin'), 'utf8'), 'original')
    let attempts = 0
    const busy = (rename, from) => {
      if (from === dest && ++attempts === 1) throw Object.assign(Error('busy'), { code: 'EPERM' })
      return rename()
    }
    intercept(t, 'renameSync', busy, () => invoke('uninstall'))
    assert(attempts >= 2)
    assert.equal(fs.readFileSync(file, 'utf8'), 'original\nnew line\nnew line\n')
    fs.unlinkSync(file)
    fs.rmdirSync(home)
    fs.rmdirSync(base)
  }
)

// File lifecycle only. The public commands always run a real guarded smoke check.
test('isolated Windows installer transactions', { skip }, () => {
  const { base, home, dest, file, invoke } = fixture()
  invoke('install')
  invoke('install')
  assert.equal(fs.readFileSync(file, 'utf8').split('pointer-lock-guard:begin').length, 2)
  invoke('verify')
  invoke('uninstall')
  assert.deepEqual(fs.readdirSync(base), [])
  fs.mkdirSync(home)
  for (const text of ['', '\uFEFFPersonal \u00e9\r\n', 'first']) {
    fs.writeFileSync(file, text)
    invoke('install')
    assert(fs.readFileSync(file, 'utf8').startsWith(text))
    invoke('uninstall')
    assert.equal(fs.readFileSync(file, 'utf8'), text)
  }
  invoke('install')
  const before = fs.readFileSync(file, 'utf8')
  assert.throws(() => invoke('verify', () => fs.writeFileSync(file, 'changed')), /block|changed/)
  fs.writeFileSync(file, before)
  const extra = join(dest, 'user.txt')
  fs.writeFileSync(extra, 'keep')
  assert.throws(() => invoke('uninstall'), /Installation changed/)
  assert.equal(fs.readFileSync(extra, 'utf8'), 'keep')
  fs.unlinkSync(extra)
  fs.writeFileSync(file, before.replace('Automating', 'Changed'))
  assert.throws(() => invoke('uninstall'), /block/)
  fs.writeFileSync(file, before + 'last')
  invoke('uninstall')
  assert.equal(fs.readFileSync(file, 'utf8'), 'first\nlast')
  const override = join(home, 'AGENTS.override.md')
  fs.writeFileSync(override, 'custom')
  assert.throws(() => invoke('install'), /override/)
  fs.unlinkSync(override)
  assert.throws(
    () =>
      invoke('install', (stage) => {
        assert(!fs.existsSync(join(stage, 'original.bin')))
        assert(!fs.existsSync(join(stage, 'restore.json')))
        throw Error('smoke failure')
      }),
    /smoke failure/
  )
  assert.equal(fs.readFileSync(file, 'utf8'), 'first\nlast')
  assert.throws(() => invoke('install', () => fs.appendFileSync(file, '!')), /Concurrent/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'first\nlast!')
  assert(!fs.existsSync(dest))
  fs.unlinkSync(file)
  fs.rmdirSync(home)
  fs.rmdirSync(base)
})
