// Import through the public entry point. The package test loads this module without calling the examples.
import { Buffer } from 'node:buffer'
import type { ServerResponse } from 'node:http'
import { chromium, type Page } from 'playwright'
import {
  createTestSite,
  inspectMock,
  MockFailure,
  moveRelative,
  requireLock,
  withGuard,
  type CloseReport,
  type LoopbackCloseReport,
  type FinalVerification,
  type GuardContext,
  type GuardOptions,
  type MockState
} from 'playwright-pointer-lock-guard'

const html = '<!doctype html><canvas></canvas>'
const files = {
  '/': html,
  '/buffer': { type: 'text/html', body: Buffer.from(html) },
  '/asset.bin': { type: 'application/octet-stream', body: Buffer.from([1]) }
}

export function memoryExample(events: string[]): Promise<number> {
  return withGuard(
    chromium,
    {
      files,
      loopbackFiles: true,
      mode: 'mock',
      channel: 'msedge',
      timeoutMs: 60000,
      closeTimeoutMs: 5000,
      onClose(record: LoopbackCloseReport) {
        events.push(record.resource, record.outcome)
        if (record.resource === 'file-port') events.push('loopback cleanup')
        if (record.outcome === 'timeout') events.push(record.late)
      },
      onStage: (name) => events.push(name),
      onEvent: (code) => events.push(code)
    },
    async (guard) => {
      const context = await guard.newContext({ viewport: { width: 800, height: 600 } })
      const page: Page = await context.open('/', {
        prepare: (page) => page.on('pageerror', () => guard.fail())
      })
      await context.verify(page)
      const frame = page.mainFrame()
      await frame.locator('canvas').evaluate((element) => element.requestPointerLock())
      await requireLock(frame, 'canvas', 2000)
      await moveRelative(page, 4, -1)
      const snapshot: MockState = await inspectMock(frame)
      if (snapshot.pending > 0) throw new MockFailure('HARNESS')
      await frame.evaluate(() => document.exitPointerLock())
      await frame.waitForFunction(() => document.pointerLockElement === null)
      const result: FinalVerification = await context.verifyFinal(page)
      await context.close()
      return result.state.moves
    }
  )
}

export function serverExample(response: ServerResponse): Promise<string> {
  const site = createTestSite()
  const origins = ['http://127.0.0.1:8080'] as const
  site.send(response, html)
  return withGuard(chromium, { origins, site }, (guard) => guard.origin)
}

export async function rejectedUses(context: GuardContext, page: Page) {
  const use = (options: GuardOptions) => withGuard(chromium, options, () => {})
  // Existing consumers can exhaustively handle the two original resources.
  const counts: Record<CloseReport['resource'], number> = { browser: 0, context: 0 }
  use({
    files,
    onClose(record) {
      counts[record.resource]++
    }
  })
  use({
    origins: ['https://example.invalid'],
    onClose(record) {
      counts[record.resource]++
    }
  })
  use({
    files,
    loopbackFiles: true,
    onClose(record) {
      if (record.resource !== 'file-port') counts[record.resource]++
    }
  })
  // @ts-expect-error The opt-in can report a file port as well.
  use({ files, loopbackFiles: true, onClose(_record: CloseReport) {} })
  // @ts-expect-error Choose a fixture map or an origin list.
  use({})
  // @ts-expect-error The sources are mutually exclusive.
  use({ files, origins: ['https://example.invalid'] })
  // @ts-expect-error A paired server requires an origin.
  use({ files, site: createTestSite() })
  // @ts-expect-error The loopback option applies only to files, even when false.
  use({ origins: ['http://127.0.0.1:8080'], loopbackFiles: false })
  // @ts-expect-error The loopback option must be boolean.
  use({ files, loopbackFiles: 'true' })
  // @ts-expect-error Native pointer lock is unavailable.
  use({ files, mode: 'native' })
  // @ts-expect-error The guard controls CSP enforcement.
  await context.newContext({ bypassCSP: true })
  const settings = { locale: 'en', serviceWorkers: 'allow' } as const
  // @ts-expect-error A non-literal setting must respect the same restrictions.
  await context.newContext(settings)
  // @ts-expect-error Final verification requires a whole page.
  await context.verifyFinal(page.mainFrame())
  // @ts-expect-error Relative movement uses numeric deltas.
  await moveRelative(page, '4', 0)
}
