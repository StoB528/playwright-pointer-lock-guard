import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { command, redact } from '../installer/diagnostics.mjs'

test('a stalled child reports its deadline and the failed operation', () => {
  assert.throws(
    () =>
      command('Child deadline', process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {
        timeout: 100
      }),
    { code: 'ETIMEDOUT', failedStep: 'Child deadline' }
  )
})

test('filter local paths, credentials, addresses and launch commands', () => {
  const local = join(tmpdir(), 'private-profile')
  for (const input of [
    local,
    'Authorization header',
    'Cookie header',
    'https://example.invalid/private',
    '<launching> options',
    'sample' + '@' + 'example.invalid'
  ]) {
    assert(!redact(input).includes(input))
  }
  assert.match(redact('browserType.launch: spawn EACCES'), /spawn EACCES/)
})

test('save nested browser failures and child exit codes in a bounded local journal', () => {
  const folder = fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()), 'guard-log-'))
  const marker = join(folder, 'keep.txt')
  fs.writeFileSync(marker, 'untouched')
  for (let i = 0; i < 24; i++) {
    fs.writeFileSync(
      join(folder, 'guard-' + (Date.now() - 100 + i) + '-test-' + randomUUID() + '.log'),
      ''
    )
  }
  const helper = new URL('../installer/diagnostics.mjs', import.meta.url).href
  const script = [
    'import { launch, step, failure, replay, report } from ' + JSON.stringify(helper),
    'await launch("verify", ["--yes"], process.argv[1], async () => {',
    '  step("Protected check")',
    '  const original = Error("browserType.launch: failed\\n<launching> hidden-argument\\n[err] failed in sample.cc:26")',
    '  failure(Error("BROWSER_START", { cause: original }))',
    '  for (let i = 0; i < 230; i++) report("x".repeat(680))',
    '  replay("Fixture", { status: 37, stderr: "private-output" })',
    '})'
  ].join('\n')
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, folder], {
    encoding: 'utf8',
    timeout: 15000
  })
  assert.equal(result.status, 37)
  const files = fs.readdirSync(folder).filter((f) => f.endsWith('.log'))
  assert.equal(files.length, 20)
  assert.equal(fs.readFileSync(marker, 'utf8'), 'untouched')
  const log = files.map((f) => fs.readFileSync(join(folder, f), 'utf8')).join('')
  assert(Buffer.byteLength(log) <= 128 * 1024)
  for (const part of [
    'BROWSER_START',
    'browserType.launch: failed',
    'sample.cc:26',
    'FAILED: verify at Fixture',
    'exit=37'
  ])
    assert(log.includes(part))
  assert(!/hidden-argument|private-output/.test(log))
  for (const name of files) fs.unlinkSync(join(folder, name))
  fs.unlinkSync(marker)
  fs.rmdirSync(folder)
})
