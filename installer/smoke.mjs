import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { failure, receipt, replay, report, step } from './diagnostics.mjs'

const runner = fileURLToPath(new URL('../runner/run.mjs', import.meta.url))
async function check(index) {
  const session = 'Session ' + (index + 1)
  step(session + ' / create temporary fixture')
  const cwd = fs.mkdtempSync(join(tmpdir(), 'Guard check-'))
  const invoke = async (...args) => {
    const label = session + (args[0] === '--scan' ? ' / scan' : ' / scenario')
    step(label)
    const result = await promisify(execFile)(process.execPath, [runner, ...args], {
      cwd,
      windowsHide: true,
      timeout: args[0] === '--scan' ? 10000 : 135000,
      env: { ...process.env, GUARD_SMOKE: '1' }
    }).then(
      (r) => ({ ...r, status: 0 }),
      (e) => ({ ...e, status: e.code, error: Number.isInteger(e.code) ? null : e })
    )
    replay(label, result)
  }
  try {
    for (const name of ['../examples/view.html', 'scenario.mjs']) {
      fs.copyFileSync(
        new URL(name, import.meta.url),
        join(cwd, name.split('/').pop()),
        fs.constants.COPYFILE_EXCL
      )
    }
    await invoke('--scan', '.')
    await invoke('scenario.mjs')
    step(session + ' / check verified.json')
    const out = join(cwd, 'test-results')
    const dirs = fs.readdirSync(out)
    assert.equal(dirs.length, 1)
    const result = join(out, dirs[0], 'verified.json')
    const {
      audit,
      state: s,
      frames,
      pages,
      shutdown,
      environment,
      launches
    } = JSON.parse(fs.readFileSync(result))
    assert.equal(environment.browser, 'headless-shell')
    assert.equal(environment.shell, '159.0.8154.6')
    assert.equal(launches.length, 1)
    assert.deepEqual(launches[0].process, {
      state: 'exited',
      exitCode: 0,
      signaled: false,
      profile: 'removed'
    })
    assert.deepEqual(
      shutdown.map((r) => [r.resource, r.outcome]),
      [
        ['context', 'closed'],
        ['browser', 'closed'],
        ['file-port', 'closed']
      ]
    )
    assert.equal(pages, 1)
    assert.deepEqual(frames, [s])
    assert.equal(s.pending, 0)
    assert.deepEqual(audit, ['MOCK_READY', 'CLOSED'])
    assert.deepEqual(
      [s.mode, s.ok, s.guarded, s.requests, s.acquired, s.moves, s.released, s.errors, s.locked],
      ['mock', true, true, 2, 2, 2, 2, 0, false]
    )
    assert(s.id)
    report(
      'PASS: simulated lock, camera motion, release and reacquisition. MOCK_READY > CLOSED, requests=2 acquired=2 moves=2 released=2 errors=0 locked=false'
    )
    step(session + ' / remove verified temporary fixture')
    fs.unlinkSync(result)
    fs.rmdirSync(join(out, dirs[0]))
    fs.rmdirSync(out)
    for (const file of ['view.html', 'scenario.mjs']) fs.unlinkSync(join(cwd, file))
    fs.rmdirSync(cwd)
    return s.id
  } catch (error) {
    report(session + ' stopped. Retained temporary folder: ' + cwd.split(/[\\/]/).pop())
    throw error
  }
}
const runs = process.argv[2] === '--parallel' ? 2 : 1
const results = await Promise.allSettled(Array.from({ length: runs }, (_, i) => check(i)))
for (const result of results)
  if (result.status === 'rejected') {
    failure(result.reason)
    process.exitCode ||= result.reason.status || 1
  }
if (!process.exitCode) {
  if (new Set(results.map((r) => r.value)).size !== runs) {
    report('Duplicate mock session identifier')
    process.exitCode = 1
  } else {
    report('Independent simulated sessions: ' + runs)
    receipt('smoke ' + runs)
  }
}
