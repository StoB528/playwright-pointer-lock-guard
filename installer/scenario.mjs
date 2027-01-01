import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export const options = {
  files: { '/': readFileSync('view.html', 'utf8') },
  loopbackFiles: true,
  timeoutMs: 60000
}

export default async function ({ page, ctx, requireLock, moveRelative, inspectMock, step }) {
  await ctx.verify(page)
  const camera = () => page.evaluate(() => window.camera)
  for (const sign of [1, -1]) {
    step?.(sign === 1 ? 'Acquire simulated lock' : 'Reacquire simulated lock')
    await page.click('#view')
    await requireLock(page, '#view')
    step?.('Check relative movement and camera angles')
    const before = await camera()
    await moveRelative(page, sign * 50, -sign * 10)
    const after = await camera()
    assert(Math.abs(after.yaw - before.yaw - sign * 0.2) < 1e-6)
    assert(Math.abs(after.pitch - before.pitch + sign * 0.04) < 1e-6)
    step?.('Release and wait for the simulated target to clear')
    await page.locator('#release').press('Enter')
    await page.waitForFunction(() => document.pointerLockElement === null)
    assert.equal((await inspectMock(page)).locked, false)
  }
  assert.deepEqual(await camera(), { yaw: 0, pitch: 0 })
}
