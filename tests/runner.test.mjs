import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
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
