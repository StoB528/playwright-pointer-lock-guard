import { randomUUID } from 'node:crypto'
import { installPointerLockMock } from './mock.mjs'
import {
  sourceFor,
  createResponder,
  policy,
  MockFailure,
  siteKey,
  reserveFilePort
} from './documents.mjs'
export { createTestSite } from './documents.mjs'
export { MockFailure }

const failures = new Set([
  'REQUEST_PATCH',
  'DOCUMENT_PATCH',
  'FRAME_SETUP',
  'INTEGRITY',
  'NO_INIT',
  'INIT_REGISTRATION',
  'DOC_GUARD',
  'ROUTE_DENIED',
  'DOC_UNSUPPORTED',
  'TRANSPORT',
  'TIMEOUT',
  'TEST_FAILED',
  'CLOSE_FAILED',
  'CLOSE_TIMEOUT',
  'BROWSER_START',
  'FILE_PORT',
  'CONTEXT_START',
  'MODE_DENIED',
  'CONFIG',
  'LOCK_TIMEOUT',
  'LOCK_ERROR',
  'HARNESS',
  'PAGE_ERROR',
  'FINAL_STATE'
])

/** Read the simulated state of one document, rejecting absent or invalid mocks. */
export async function inspectMock(frameOrPage) {
  const status = await frameOrPage.evaluate(
    () => globalThis.__testPointerLock_v1__?.inspect() ?? null
  )
  if (!status?.ok || !status.guarded || status.mode !== 'mock') throw new MockFailure('NO_INIT')
  return status
}

/** Dispatch a synthetic signed mouse delta to the simulated lock target. */
export async function moveRelative(frameOrPage, dx, dy) {
  await frameOrPage.evaluate(
    ([x, y]) => {
      const api = globalThis.__testPointerLock_v1__
      if (!api?.valid()) throw new Error('NO_INIT')
      api.move(x, y)
    },
    [dx, dy]
  )
}

/** Wait for acquisition by the exact element selected in this document. */
export async function requireLock(frameOrPage, selector, timeout = 2000) {
  if (!Number.isInteger(timeout) || timeout <= 0) throw new MockFailure('CONFIG')
  await inspectMock(frameOrPage)
  try {
    const handle = await frameOrPage.waitForFunction(
      (s) => {
        const el = document.querySelector(s)
        return (
          !!el &&
          globalThis.__testPointerLock_v1__?.valid() &&
          document.pointerLockElement === el &&
          globalThis.__testPointerLock_v1__.inspect().acquired > 0
        )
      },
      selector,
      { timeout }
    )
    await handle.dispose()
  } catch (err) {
    if (err.name === 'TimeoutError') throw new MockFailure('LOCK_TIMEOUT', err)
    throw err
  }
}

function validTimeout(ms) {
  return Number.isInteger(ms) && ms > 0 && ms <= 2147483647
}

// The task always resolves to a status. An elapsed deadline returns undefined.
async function observeClose(task, ms) {
  let timer
  try {
    return await Promise.race([
      task,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

function trackCleanup(options, timeoutMs) {
  const observations = []
  let onClose
  try {
    onClose = options?.onClose
  } catch {}
  async function closeWithin(target, resource) {
    const started = performance.now()
    function report(outcome, late) {
      if (!onClose) return
      const elapsedMs = Math.round(performance.now() - started)
      const record = { resource, outcome, elapsedMs, timeoutMs }
      if (late) record.late = late
      try {
        Promise.resolve(onClose.call(options, record)).catch(() => {})
      } catch {}
    }
    const task = Promise.resolve()
      .then(async () => {
        await target.close()
        if (resource === 'browser' && target.isConnected() !== false)
          throw Error('Browser disconnection unconfirmed')
      })
      .then(
        () => ({ outcome: 'closed' }),
        (cause) => ({ outcome: 'failed', cause })
      )
    const result = await observeClose(task, timeoutMs)
    if (!result) {
      // Fail immediately so cleanup of other resources can proceed. Only observe
      // the original promise. A late close cannot turn a timeout into success.
      if (onClose)
        observations.push(
          observeClose(task, Math.min(2000, timeoutMs)).then((later) =>
            report('timeout', later?.outcome ?? 'pending')
          )
        )
      throw new MockFailure(
        'CLOSE_TIMEOUT',
        Error(resource + '.close() exceeded ' + timeoutMs + ' ms')
      )
    }
    report(result.outcome)
    if (result.outcome === 'failed') throw new MockFailure('CLOSE_FAILED', result.cause)
  }
  return { closeWithin, observations }
}

async function inspectFrames(frames, id) {
  if (!frames.length) throw new MockFailure('NO_INIT')
  return Promise.all(
    frames.map(async (frame) => {
      const status = await inspectMock(frame)
      if (status.id !== id) throw new MockFailure('NO_INIT')
      return status
    })
  )
}

async function finalState(context, page, id) {
  const pages = context.pages()
  const frames = pages.flatMap((p) => p.frames())
  const main = pages.includes(page) ? frames.indexOf(page.mainFrame()) : -1
  if (main < 0)
    throw new MockFailure('NO_INIT', Error('The main page is no longer open in this context'))
  const states = await inspectFrames(frames, id)
  // A popup or iframe could have appeared or disappeared during evaluation.
  const current = new Set(context.pages().flatMap((p) => p.frames()))
  if (frames.length !== current.size || frames.some((frame) => !current.has(frame)))
    throw new MockFailure('FINAL_STATE', Error('Open frames changed during final verification'))
  for (const [index, state] of states.entries()) {
    if (state.errors !== 0 || state.locked !== false || state.pending !== 0)
      throw new MockFailure(
        'FINAL_STATE',
        Error(
          `Frame ${index} has errors=${state.errors}, locked=${state.locked}, pending=${state.pending}`
        )
      )
  }
  return { state: states[main], frames: states, pages: pages.length }
}

/** Run one test in a private headless browser and attempt bounded cleanup on every exit. */
export async function withGuard(chromium, options, run) {
  const stage = (name) => {
    try {
      options?.onStage?.(name)
    } catch {}
  }
  const audit = (code) => {
    try {
      ;(options.onEvent ?? ((s) => console.info('[pointer-lock]', s)))(code)
    } catch {}
  }
  // A caller can construct a MockFailure with arbitrary text. Only emit known codes.
  const auditFailure = (code) => audit(failures.has(code) ? code : 'INTEGRITY')
  const closers = new Set()
  const closeTimeout = options?.closeTimeoutMs ?? 10000
  const { closeWithin, observations } = trackCleanup(options, closeTimeout)
  let browser,
    filePort,
    timer,
    fatal,
    rejectFailure,
    result,
    thrown,
    closing = false
  const failure = new Promise((_, reject) => {
    rejectFailure = reject
  })
  failure.catch(() => {})
  function abort(code, cause) {
    if (fatal || closing) return
    fatal = new MockFailure(failures.has(code) ? code : 'INTEGRITY', cause)
    audit(fatal.code)
    rejectFailure(fatal)
  }
  function check() {
    if (fatal) throw fatal
    if (closing) throw new MockFailure('CLOSE_FAILED')
  }
  try {
    if (
      !options ||
      typeof run !== 'function' ||
      (options.mode !== undefined && options.mode !== 'mock') ||
      (typeof chromium?.name === 'function' && chromium.name() !== 'chromium') ||
      !['msedge', 'chrome', 'chromium', undefined].includes(options.channel)
    )
      throw new MockFailure('MODE_DENIED')
    const source = sourceFor(options)
    const key = siteKey(options.site, source)
    const timeout = options.timeoutMs ?? 60000
    if (!validTimeout(timeout) || !validTimeout(closeTimeout)) throw new MockFailure('CONFIG')
    if (source.files && options.loopbackFiles === true) {
      stage('Reserve loopback port for in-memory files')
      try {
        filePort = await reserveFilePort(source, (error) => abort('FILE_PORT', error))
      } catch (error) {
        throw new MockFailure('FILE_PORT', error)
      }
    }
    stage('Launch headless browser (30s)')
    try {
      browser = await chromium.launch({
        headless: true,
        timeout: 30000,
        args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
        ...(options.channel ? { channel: options.channel } : {})
      })
    } catch (error) {
      throw new MockFailure('BROWSER_START', error)
    }
    check()

    async function newContext(settings = {}) {
      check()
      const allowed = [
        'viewport',
        'deviceScaleFactor',
        'hasTouch',
        'isMobile',
        'locale',
        'screen',
        'colorScheme',
        'reducedMotion',
        'timezoneId',
        'recordVideo',
        'acceptDownloads',
        'offline',
        'userAgent'
      ]
      if (Object.keys(settings).some((k) => !allowed.includes(k))) {
        abort('CONFIG')
        check()
      }
      const id = randomUUID()
      let context, closeTask, pageError
      // Explicit and automatic shutdown must await the same attempt, even if the
      // caller forgot to await close(). Failed attempts remain visible to cleanup.
      function close() {
        if (!closeTask) {
          closeTask = closeWithin(context, 'context')
          closeTask.then(
            () => closers.delete(close),
            (error) => abort(error.code, error.cause)
          )
        }
        return closeTask
      }
      try {
        stage('Create isolated browser context')
        context = await browser.newContext({
          ...settings,
          serviceWorkers: 'block',
          bypassCSP: false
        })
        closers.add(close)
        check()
        context.setDefaultTimeout(Math.min(timeout, 15000))
        stage('Register failure binding and mock initialization script')
        await context.exposeBinding('__plReportFailure', (_, code) => abort(code))
        await context.addInitScript(installPointerLockMock, {
          id,
          entry: key ?? id,
          origins: [...source.origins]
        })
        // Keep the first uncaught exception, including one from a short-lived popup.
        context.on('weberror', (event) => {
          pageError ??= event.error()
        })
        // The paired server must protect every navigation, including reloads,
        // child frames and popups. This audit complements the pre-script gate.
        if (key)
          context.on('response', (response) => {
            if (closing || closeTask || response.request().resourceType() !== 'document') return
            const headers = response.headers()
            // Downloads may generate browser-internal UI responses (e.g. edge:).
            const url = new URL(response.url())
            if (url.protocol === 'edge:' || url.protocol === 'chrome:') return
            if (/^\s*attachment(?:\s*;|$)/i.test(headers['content-disposition'] ?? '')) return
            if (
              !source.origins.has(url.origin) ||
              !headers['content-security-policy']?.includes(policy)
            )
              abort('DOC_GUARD')
          })
        const deliver = createResponder(source, id)
        if (!key)
          await context.route('**/*', async (route) => {
            try {
              check()
              await deliver(route)
            } catch (err) {
              if (!closing && !closeTask)
                abort(err instanceof MockFailure ? err.code : 'TRANSPORT', err)
              await route.abort().catch(() => {})
            }
          })
      } catch (error) {
        abort(context ? 'INIT_REGISTRATION' : 'CONTEXT_START', error)
        check()
      }

      /** Check initialization after navigation. A test may still hold a simulated lock. */
      async function verify(page) {
        check()
        try {
          await inspectFrames(page.frames(), id)
        } catch (error) {
          abort('NO_INIT', error)
        }
        check()
      }
      /** Require a clean end state across all open pages and frames in this context. */
      async function verifyFinal(page) {
        check()
        let result
        try {
          if (!pageError) result = await finalState(context, page, id)
          if (pageError) abort('PAGE_ERROR', pageError)
        } catch (error) {
          if (error instanceof MockFailure) abort(error.code, error.cause)
          else abort('NO_INIT', error)
        }
        check()
        return result
      }
      async function newPage() {
        check()
        stage('Open blank page and verify mock')
        const page = await context.newPage()
        await verify(page)
        return page
      }
      async function open(path = '/', { prepare } = {}) {
        let url
        try {
          url = new URL(path, source.origin)
        } catch {
          abort('ROUTE_DENIED')
          check()
        }
        if (
          !source.origins.has(url.origin) ||
          !['http:', 'https:'].includes(url.protocol) ||
          url.username ||
          url.password
        ) {
          abort('ROUTE_DENIED')
          check()
        }
        const page = await newPage()
        // Only trusted pre-navigation setup (listeners, fixture storage, bindings).
        // The initial blank document is already protected. Never navigate in prepare.
        if (prepare) {
          await prepare(page)
          await verify(page)
        }
        stage('Load protected document and verify mock (45s navigation)')
        const res = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 45000 })
        if (!res?.headers()['content-security-policy']?.includes(policy)) {
          abort('DOC_GUARD')
          check()
        }
        await verify(page)
        audit('MOCK_READY')
        return page
      }
      return Object.freeze({ open, verify, verifyFinal, close, id })
    }

    timer = setTimeout(() => abort('TIMEOUT'), timeout)
    const job = Promise.resolve().then(() =>
      run(
        Object.freeze({
          newContext,
          origin: source.origin,
          version: browser.version(),
          fail: () => abort('HARNESS')
        })
      )
    )
    result = await Promise.race([job, failure])
    check()
  } catch (err) {
    thrown = fatal ?? (err instanceof Error ? err : new MockFailure('TEST_FAILED'))
    if (!fatal) auditFailure(err instanceof MockFailure ? err.code : 'TEST_FAILED')
  } finally {
    closing = true
    clearTimeout(timer)
    const closed = await Promise.allSettled([...closers].map((close) => close()))
    const failed = closed
      .filter((outcome) => outcome.status === 'rejected')
      .map((outcome) => outcome.reason)
    for (const [target, resource] of [
      [browser, 'browser'],
      [filePort, 'file-port']
    ]) {
      if (!target) continue
      try {
        await closeWithin(target, resource)
      } catch (error) {
        failed.push(error instanceof MockFailure ? error : new MockFailure('CLOSE_FAILED', error))
      }
    }
    await Promise.all(observations)
    if (failed.length) {
      for (const code of new Set(failed.map((error) => error.code))) {
        if (code !== thrown?.code) auditFailure(code)
      }
      thrown ??= failed[0]
    } else if (browser) {
      audit('CLOSED')
    }
  }
  if (thrown) throw thrown
  return result
}
