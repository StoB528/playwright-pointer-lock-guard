import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { withGuard, requireLock, moveRelative } from 'playwright-pointer-lock-guard'

const html = await readFile(new URL('./view.html', import.meta.url), 'utf8')
const channel = process.argv[2] || undefined
await withGuard(chromium, { channel, files: { '/': html } }, async (guard) => {
  const ctx = await guard.newContext()
  const page = await ctx.open('/')
  for (const dx of [80, -40]) {
    await page.click('#view')
    await requireLock(page, '#view')
    const before = await page.evaluate(() => window.camera)
    await moveRelative(page, dx, 15)
    const after = await page.evaluate(() => window.camera)
    assert.ok(Math.abs(after.yaw - before.yaw - dx / 250) < 1e-6)
    assert.ok(Math.abs(after.pitch - before.pitch - 15 / 250) < 1e-6)
    console.log('Camera', after)
    await page.locator('#release').press('Enter')
    await page.waitForFunction(() => document.pointerLockElement === null)
  }
  const { state } = await ctx.verifyFinal(page)
  assert.deepEqual([state.requests, state.acquired, state.released, state.moves], [2, 2, 2, 2])
  console.log('Two complete simulated lock cycles passed.')
})
