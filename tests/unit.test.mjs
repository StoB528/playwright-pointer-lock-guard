import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once as emitted } from 'node:events'
import { createConnection, createServer, Server } from 'node:net'
import { runInNewContext } from 'node:vm'
import { installPointerLockMock } from '../src/mock.mjs'
import { withGuard } from '../src/index.mjs'
import { createResponder, gatedDocument, sourceFor } from '../src/documents.mjs'

function realm(fault) {
  let realCalls = 0,
    stops = 0
  const faults = []
  const nativeTrap = () => {
    realCalls++
    throw new Error('Native stand-in reached')
  }
  class Element extends EventTarget {
    constructor() {
      super()
      this.ownerDocument = doc
      this.isConnected = true
    }
  }
  class HTMLElement extends Element {}
  class HTMLCanvasElement extends HTMLElement {}
  class Document extends EventTarget {}
  class MouseEvent extends Event {
    constructor(name, opts) {
      super(name, opts)
      this.movementX = opts.movementX
      this.movementY = opts.movementY
    }
  }
  for (const proto of [Element.prototype, HTMLCanvasElement.prototype])
    Object.defineProperty(proto, 'requestPointerLock', {
      configurable: fault !== 'request',
      value: nativeTrap
    })
  Object.defineProperty(Document.prototype, 'exitPointerLock', {
    configurable: fault !== 'exit',
    value: nativeTrap
  })
  const doc = new Document(),
    win = new EventTarget()
  const env = {
    Element,
    HTMLElement,
    HTMLCanvasElement,
    Document,
    MouseEvent,
    Event,
    DOMException,
    document: doc,
    setTimeout,
    stop() {
      stops++
    },
    MutationObserver: class {
      observe() {}
    },
    addEventListener: win.addEventListener.bind(win),
    __plReportFailure: (code) => faults.push(code)
  }
  runInNewContext(
    'globalThis.top = globalThis; document.defaultView = globalThis; (' +
      installPointerLockMock.toString() +
      ')({ id:"unit" })',
    env
  )
  return {
    api: env.__testPointerLock_v1__,
    faults,
    doc,
    win,
    canvas: new HTMLCanvasElement(),
    other: new HTMLElement(),
    realCalls: () => realCalls,
    stops: () => stops
  }
}
const once = (e, k) => new Promise((resolve) => e.addEventListener(k, resolve, { once: true }))

test('async grant, change target, exit, relock, no forwarded API', async () => {
  const r = realm(),
    { doc, canvas, other } = r
  assert.equal(r.api.valid(), true)
  const events = []
  doc.addEventListener('pointerlockchange', () => events.push(doc.pointerLockElement))
  const pending = canvas.requestPointerLock()
  assert.equal(r.api.inspect().pending, 1)
  assert.equal(doc.pointerLockElement, null)
  await pending
  assert.equal(r.api.inspect().pending, 0)
  assert.equal(doc.pointerLockElement, canvas)
  await other.requestPointerLock()
  const changed = once(doc, 'pointerlockchange')
  assert.equal(doc.exitPointerLock(), undefined)
  assert.equal(r.api.inspect().pending, 1)
  await changed
  assert.equal(r.api.inspect().pending, 0)
  await canvas.requestPointerLock()
  assert.deepEqual(events, [canvas, other, null, canvas])
  assert.equal(r.realCalls(), 0)
})
test('detached target, denied request and raw movement reject with error events', async () => {
  for (const name of ['WrongDocumentError', 'NotAllowedError', 'NotSupportedError']) {
    const r = realm()
    let n = 0
    r.doc.addEventListener('pointerlockerror', () => n++)
    const detached = name === 'WrongDocumentError'
    if (detached) r.other.isConnected = false
    if (name === 'NotAllowedError') r.api.denyOnce()
    await assert.rejects(
      (detached ? r.other : r.canvas).requestPointerLock({
        unadjustedMovement: name === 'NotSupportedError'
      }),
      { name }
    )
    assert.equal(n, 1)
    assert.equal(r.api.valid(), false)
    assert.deepEqual(r.faults, ['LOCK_ERROR'])
    assert.equal(r.doc.pointerLockElement, null)
    assert.equal(r.realCalls(), 0)
  }
})
test('signed deltas, target identity and no movement without lock', async () => {
  const r = realm()
  assert.throws(() => r.api.move(1, 2), /NO_TARGET/)
  await r.canvas.requestPointerLock()
  const received = once(r.canvas, 'mousemove')
  r.api.move(-42, 37)
  const e = await received
  assert.deepEqual([e.movementX, e.movementY], [-42, 37])
  assert.throws(() => r.api.move(Infinity, 1), /INTEGER_DELTA/)
  assert.equal(r.realCalls(), 0)
})
test('queued operations, interruption and separate JS realms', async () => {
  const rejected = realm(),
    b = realm()
  const pending = rejected.canvas.requestPointerLock()
  rejected.win.dispatchEvent(new Event('blur'))
  await assert.rejects(pending, { name: 'NotAllowedError' })
  assert.equal(rejected.api.valid(), false)
  assert.equal(rejected.realCalls(), 0)
  const a = realm()
  await Promise.all([a.canvas.requestPointerLock(), b.canvas.requestPointerLock()])
  const event = once(a.doc, 'pointerlockchange')
  a.api.lose()
  assert.equal(a.api.inspect().pending, 1)
  await event
  assert.equal(a.api.inspect().pending, 0)
  assert.equal(a.doc.pointerLockElement, null)
  assert.equal(b.doc.pointerLockElement, b.canvas)
  assert.equal(a.realCalls() + b.realCalls(), 0)
})
test('non-configurable descriptors abort without native stand-in call', async () => {
  for (const name of ['request', 'exit']) {
    const r = realm(name)
    assert.equal(r.api, undefined)
    assert.equal(r.stops(), 1)
    assert.deepEqual(r.faults, [name === 'request' ? 'REQUEST_PATCH' : 'DOCUMENT_PATCH'])
    if (name === 'exit')
      await assert.rejects(r.canvas.requestPointerLock(), { name: 'InvalidStateError' })
    assert.equal(r.realCalls(), 0)
  }
})
test('missing init cannot execute guarded markup', () => {
  let written = false,
    fault
  const html = gatedDocument('<!doctype html><script>throw 1</script>', 'id')
  assert.equal(html.match(/<\/script>/g).length, 1)
  runInNewContext(html.split('<script>')[1].split('</script>')[0], {
    document: {
      write() {
        written = true
      }
    },
    __plReportFailure: (code) => {
      fault = code
    }
  })
  assert.equal(written, false)
  assert.equal(fault, 'DOC_GUARD')
  assert.throws(() => gatedDocument('not html', 'id'), { code: 'DOC_UNSUPPORTED' })
})
test('guard UTF-8 HTML buffers and preserve binary assets', async () => {
  const html = '<!doctype html><p>caf\u00e9</p>'
  const bytes = Buffer.concat([Buffer.from(html), Buffer.from([0xff])])
  const source = sourceFor({
    files: {
      '/': html,
      '/valid': { type: 'text/html; charset=utf-8', body: Buffer.from('\uFEFF' + html) },
      '/invalid': { type: 'text/html', body: bytes },
      '/asset': { type: 'application/octet-stream', body: bytes }
    }
  })
  const serve = createResponder(source, 'id')
  const request = (path, resource = 'document', origin = source.origin) =>
    serve({
      request: () => ({
        url: () => origin + path,
        method: () => 'GET',
        isNavigationRequest: () => resource === 'document',
        resourceType: () => resource
      }),
      fulfill: (response) => response
    })
  const document = await request('/valid')
  assert.deepEqual(document, await request('/'))
  assert.equal(document.body, gatedDocument(html, 'id'))
  await assert.rejects(request('/invalid'), { code: 'DOC_UNSUPPORTED' })
  await assert.rejects(request('/asset'), { code: 'DOC_UNSUPPORTED' })
  assert.deepEqual((await request('/asset', 'image')).body, bytes)
  await assert.rejects(request('/asset', 'image', 'https://127.0.0.1'), { code: 'ROUTE_DENIED' })
})

test('loopbackFiles is an explicit boolean for in-memory files only', async () => {
  const { engine } = fixture()
  const origins = ['http://127.0.0.1:5173']
  for (const options of [{ files: {} }, { files: {}, loopbackFiles: false }, { origins }]) {
    const closed = []
    const origin = await withGuard(
      engine,
      { ...options, onEvent() {}, onClose: (r) => closed.push(r.resource) },
      (guard) => guard.origin
    )
    assert.equal(origin, options.files ? 'https://mock.invalid' : origins[0])
    assert.deepEqual(closed, ['browser'])
  }
  for (const options of [
    { origins, loopbackFiles: true },
    { origins, loopbackFiles: false },
    { files: {}, loopbackFiles: 'true' },
    { files: {}, loopbackFiles: null }
  ]) {
    await assert.rejects(
      withGuard({}, { ...options, onEvent() {} }, () => {}),
      { code: 'CONFIG' }
    )
  }
})

const loopback = { files: {}, loopbackFiles: true, onEvent() {} }
async function bindFilePort(origin) {
  assert.match(origin, /^https:\/\/127\.0\.0\.1:[1-9]\d*$/)
  const server = createServer((socket) => socket.destroy())
  server.listen({ host: '127.0.0.1', port: Number(new URL(origin).port), exclusive: true })
  await emitted(server, 'listening')
  await new Promise((resolve) => server.close(resolve))
}

test('overlapping file guards reserve separate origins and reject cross-run navigation', async () => {
  const closed = []
  const first = await withGuard(
    fixture().engine,
    { ...loopback, onClose: (r) => closed.push([r.resource, r.outcome]) },
    async (guard) => {
      await assert.rejects(bindFilePort(guard.origin), { code: 'EADDRINUSE' })
      let second
      await assert.rejects(
        withGuard(fixture().engine, loopback, async (other) => {
          second = other.origin
          assert.notEqual(second, guard.origin)
          const ctx = await other.newContext()
          await ctx.open(guard.origin)
        }),
        { code: 'ROUTE_DENIED' }
      )
      await bindFilePort(second)
      return guard.origin
    }
  )
  assert.deepEqual(closed, [
    ['browser', 'closed'],
    ['file-port', 'closed']
  ])
  await bindFilePort(first)
})

test('the file port drops TCP connections without serving content', async () => {
  await withGuard(fixture().engine, loopback, async (guard) => {
    const socket = createConnection(Number(new URL(guard.origin).port), '127.0.0.1')
    socket.setTimeout(5000, () => socket.destroy(Error('File port did not close')))
    try {
      await emitted(socket, 'connect')
      socket.resume()
      await emitted(socket, 'close').catch((error) => assert.equal(error.code, 'ECONNRESET'))
      assert.equal(socket.bytesRead, 0)
    } finally {
      socket.destroy()
    }
  })
})

test('browser close failure still releases the file port and fails the run', async () => {
  for (const code of ['CLOSE_FAILED', 'CLOSE_TIMEOUT']) {
    const { browser, run, events } = fixture()
    browser.close = async () => {
      if (code === 'CLOSE_FAILED') throw Error('close failed')
      await new Promise(() => {})
    }
    const reports = []
    await assert.rejects(
      run(() => {}, {
        loopbackFiles: true,
        closeTimeoutMs: 50,
        onClose: (record) => reports.push(record)
      }),
      { code }
    )
    assert.equal(reports.find((r) => r.resource === 'file-port').outcome, 'closed')
    assert.ok(!events.includes('CLOSED'))
  }
})

test('a failed port reservation stops before browser launch', async (t) => {
  const denied = Object.assign(Error('fixture'), { code: 'EACCES' })
  t.mock.method(Server.prototype, 'listen', function () {
    queueMicrotask(() => this.emit('error', denied))
    return this
  })
  const { engine } = fixture()
  const launch = t.mock.method(engine, 'launch')
  await assert.rejects(
    withGuard(engine, loopback, () => {}),
    (error) => error.code === 'FILE_PORT' && error.cause === denied
  )
  assert.equal(launch.mock.callCount(), 0)
})

test('launch failure still releases the file port', async () => {
  const closed = []
  const engine = {
    launch() {
      throw Error('fixture failure')
    }
  }
  const options = { ...loopback, onClose: (r) => closed.push([r.resource, r.outcome]) }
  await assert.rejects(
    withGuard(engine, options, () => {}),
    { code: 'BROWSER_START' }
  )
  assert.deepEqual(closed, [['file-port', 'closed']])
})
test('no implicit real mode, unapproved origins and schemes fail closed', async () => {
  const silent = { onEvent() {} }
  await assert.rejects(
    withGuard({}, { ...silent, mode: 'native' }, () => {}),
    { code: 'MODE_DENIED' }
  )
  for (const engine of ['firefox', 'webkit']) {
    await assert.rejects(
      withGuard({ name: () => engine }, { ...silent, files: {} }, () => {}),
      { code: 'MODE_DENIED' }
    )
  }
  await assert.rejects(
    withGuard({}, { ...silent, mode: 'mock', origin: 'https://mock.invalid' }, () => {}),
    { code: 'CONFIG' }
  )
  for (const path of [
    'data:,',
    'javascript:void(0)',
    'file:///',
    'blob:https://mock.invalid/x',
    '//other.invalid/'
  ]) {
    const { run, events } = fixture()
    await assert.rejects(
      run((ctx) => ctx.open(path)),
      { code: 'ROUTE_DENIED' }
    )
    assert.deepEqual(events, ['ROUTE_DENIED', 'context.close', 'browser.close', 'CLOSED'])
  }
})
test('init registration failure aborts before page creation, even if caller catches it', async () => {
  const { engine, context, events } = fixture()
  let created = 0
  context.addInitScript = () => {
    throw Error('fake')
  }
  context.newPage = () => {
    created++
  }
  await assert.rejects(
    withGuard(engine, { mode: 'mock', files: {}, onEvent: (x) => events.push(x) }, async (s) => {
      try {
        await s.newContext()
      } catch {}
    }),
    { code: 'INIT_REGISTRATION' }
  )
  assert.deepEqual(events, ['INIT_REGISTRATION', 'context.close', 'browser.close', 'CLOSED'])
  assert.equal(created, 0)
})
test('cleanup attempts browser.close even when context.close fails', async () => {
  const { run, context, events } = fixture()
  const cause = Error('context failed')
  context.close = async () => {
    throw cause
  }
  await assert.rejects(
    run(() => {}),
    (error) => error.code === 'CLOSE_FAILED' && error.cause === cause
  )
  assert.deepEqual(events, ['browser.close', 'CLOSE_FAILED'])
})
test('test deadline releases the owned browser when a callback stalls', async () => {
  const { run, events } = fixture()
  await assert.rejects(
    run(() => new Promise(() => {}), { timeoutMs: 25 }),
    { code: 'TIMEOUT' }
  )
  assert.deepEqual(events, ['TIMEOUT', 'context.close', 'browser.close', 'CLOSED'])
})

test('the original launch, context and init errors survive cleanup', async () => {
  for (const code of ['BROWSER_START', 'CONTEXT_START', 'INIT_REGISTRATION']) {
    const cause = Object.assign(Error('fixture failure'), { code: 'EACCES' })
    const fail = () => {
      throw cause
    }
    const stages = []
    const { engine, browser, context, run } = fixture()
    if (code === 'BROWSER_START') engine.launch = fail
    if (code === 'CONTEXT_START') browser.newContext = fail
    if (code === 'INIT_REGISTRATION') context.addInitScript = fail
    await assert.rejects(
      run(() => {}, { onStage: (s) => stages.push(s) }),
      (e) => e.code === code && e.cause === cause
    )
    assert.match(stages[0], /Launch/)
    assert.equal(stages.length, code === 'BROWSER_START' ? 1 : code === 'CONTEXT_START' ? 2 : 3)
  }
})

// No browser or transport is involved in these lifecycle tests.
function fixture() {
  const events = []
  const pages = []
  const context = Object.assign(new EventEmitter(), {
    setDefaultTimeout() {},
    exposeBinding() {},
    addInitScript() {},
    route() {},
    pages: () => [...pages],
    close: () => events.push('context.close')
  })
  const browser = {
    version: () => 'fake',
    newContext: () => context,
    isConnected: () => false,
    close: () => events.push('browser.close')
  }
  const engine = { name: () => 'chromium', launch: () => browser }
  function page(id, ...overrides) {
    const frames = overrides.map((props) => ({
      evaluate: () => ({
        id,
        ok: true,
        guarded: true,
        mode: 'mock',
        locked: false,
        errors: 0,
        pending: 0,
        ...props
      })
    }))
    const result = { mainFrame: () => frames[0], frames: () => frames }
    pages.push(result)
    return result
  }
  function run(callback, options = {}) {
    return withGuard(
      engine,
      {
        files: {},
        onEvent: (code) => events.push(code),
        ...options
      },
      async (guard) => callback(await guard.newContext())
    )
  }
  return { engine, context, browser, events, page, run }
}

test('final inspection covers all open frames and identifies the requested main frame', async () => {
  const { run, page } = fixture()
  const result = await run((ctx) => {
    page(ctx.id, { moves: 1 })
    const main = page(ctx.id, { moves: 2 }, { moves: 3 })
    return ctx.verifyFinal(main)
  })
  assert.equal(result.pages, 2)
  assert.equal(result.state.moves, 2)
  assert.deepEqual(result.frames.map((f) => f.moves).sort(), [1, 2, 3])
})

test('intermediate checks permit a held lock while final checks reject unfinished work', async () => {
  for (const state of [{ locked: true }, { errors: 1 }, { pending: 1 }, { pending: undefined }]) {
    const { run, page } = fixture()
    await assert.rejects(
      run(async (ctx) => {
        const main = page(ctx.id, {})
        const extra = page(ctx.id, {}, state)
        await ctx.verify(extra)
        await ctx.verifyFinal(main).catch(() => {})
      }),
      { code: 'FINAL_STATE' }
    )
  }
  const { run, page } = fixture()
  await run((ctx) => ctx.verify(page(ctx.id, { locked: true })))
})

test('final inspection rejects a missing mock, a foreign context and a changing page set', async () => {
  for (const state of [{ guarded: false }, { id: 'foreign' }]) {
    const { run, page } = fixture()
    await assert.rejects(
      run((ctx) => {
        const main = page(ctx.id, {})
        page(ctx.id, state)
        return ctx.verifyFinal(main)
      }),
      { code: 'NO_INIT' }
    )
  }
  const { run, page } = fixture()
  await assert.rejects(
    run((ctx) => {
      const main = page(ctx.id, {})
      const frame = main.mainFrame()
      const evaluate = frame.evaluate
      frame.evaluate = () => {
        page(ctx.id, {})
        return evaluate()
      }
      return ctx.verifyFinal(main)
    }),
    { code: 'FINAL_STATE' }
  )
})

test('the first unhandled page error survives until final inspection', async () => {
  const { run, context, page } = fixture()
  const cause = Error('uncaught page exception')
  await assert.rejects(
    run((ctx) => {
      const main = page(ctx.id, {})
      context.emit('weberror', { error: () => cause })
      context.emit('weberror', { error: () => Error('later error') })
      return ctx.verifyFinal(main)
    }),
    (error) => error.code === 'PAGE_ERROR' && error.cause === cause
  )
})

test('cleanup deadlines cover explicit context close, automatic cleanup and browser close', async () => {
  for (const stalled of ['explicit', 'unawaited', 'context', 'browser']) {
    const { run, context, browser, events } = fixture()
    const reports = []
    const resource = stalled === 'browser' ? browser : context
    const original = resource.close
    resource.close = () => {
      original()
      return new Promise(() => {})
    }
    await assert.rejects(
      run(
        async (ctx) => {
          if (stalled === 'explicit') await ctx.close().catch(() => {})
          if (stalled === 'unawaited') void ctx.close()
        },
        { closeTimeoutMs: 25, timeoutMs: 1000, onClose: (r) => reports.push(r) }
      ),
      { code: 'CLOSE_TIMEOUT' }
    )
    assert.deepEqual(
      events.filter((e) => e.endsWith('.close')),
      ['context.close', 'browser.close']
    )
    assert.equal(events.filter((e) => e === 'CLOSE_TIMEOUT').length, 1)
    assert.ok(!events.includes('CLOSED'))
    assert.equal(reports.length, 2)
    const timeout = reports.find((r) => r.outcome === 'timeout')
    assert.equal(timeout.resource, stalled === 'browser' ? 'browser' : 'context')
    assert.equal(timeout.timeoutMs, 25)
    assert.equal(timeout.late, 'pending')
    assert.equal(reports.find((r) => r !== timeout).outcome, 'closed')
  }
})

test('late context completion is diagnostic only and never repeats a close', async () => {
  for (const late of ['closed', 'failed']) {
    const { run, context, browser, events } = fixture()
    const reports = []
    let finish,
      calls = 0
    context.close = () => {
      calls++
      return new Promise((resolve, reject) => {
        finish = late === 'closed' ? resolve : () => reject(Error('private detail'))
      })
    }
    // Browser cleanup begins only after the context deadline has elapsed.
    browser.close = () => finish()
    await assert.rejects(
      run(() => {}, { closeTimeoutMs: 25, onClose: (record) => reports.push(record) }),
      { code: 'CLOSE_TIMEOUT' }
    )
    assert.equal(calls, 1)
    assert.deepEqual(events, ['CLOSE_TIMEOUT'])
    assert.equal(reports.length, 2)
    const report = reports.find((r) => r.resource === 'context')
    const { elapsedMs } = report
    assert.ok(Number.isInteger(elapsedMs) && elapsedMs >= 0)
    assert.deepEqual(report, {
      resource: 'context',
      outcome: 'timeout',
      elapsedMs,
      timeoutMs: 25,
      late
    })
  }
})

test('close observers cannot fail a successful run or leak a rejected promise', async () => {
  const { run, events } = fixture()
  const reports = []
  await run(() => {}, {
    onClose(record) {
      reports.push(record)
      if (record.resource === 'context') throw Error('observer failed')
      return Promise.reject(Error('async observer failed'))
    }
  })
  assert.deepEqual(events, ['context.close', 'browser.close', 'CLOSED'])
  assert.deepEqual(
    reports.map((r) => r.resource),
    ['context', 'browser']
  )
  for (const report of reports) {
    assert.equal(report.timeoutMs, 10000)
    assert.equal(report.outcome, 'closed')
    assert.ok(!('late' in report))
  }
})

test('both cleanup failures are reported alongside an earlier test error', async () => {
  const { run, context, browser, events } = fixture()
  const reports = []
  const cause = Error('test failed')
  context.close = () => {
    throw Error('private context failure')
  }
  browser.isConnected = () => true
  await assert.rejects(
    run(
      () => {
        throw cause
      },
      { onClose: (record) => reports.push(record) }
    ),
    (error) => error === cause
  )
  assert.deepEqual(events, ['TEST_FAILED', 'browser.close', 'CLOSE_FAILED'])
  assert.deepEqual(
    reports.map((r) => r.resource),
    ['context', 'browser']
  )
  assert.ok(reports.every((r) => r.outcome === 'failed'))
  assert.ok(!JSON.stringify(reports).includes('private'))
})

test('explicit and automatic cleanup share the same close attempt', async () => {
  const { run, events } = fixture()
  await run(async (ctx) => Promise.all([ctx.close(), ctx.close()]))
  assert.deepEqual(events, ['context.close', 'browser.close', 'CLOSED'])
})

test('a synchronous close failure never hides the original test error or skips browser close', async () => {
  const { run, context, events } = fixture()
  const cause = Error('test failed')
  context.close = () => {
    throw Error('cleanup failed')
  }
  await assert.rejects(
    run(() => {
      throw cause
    }),
    (error) => error === cause
  )
  assert.deepEqual(events, ['TEST_FAILED', 'browser.close', 'CLOSE_FAILED'])
})

test('a browser that remains connected cannot report successful cleanup', async () => {
  const { run, browser, events } = fixture()
  browser.isConnected = () => true
  await assert.rejects(
    run(() => {}),
    { code: 'CLOSE_FAILED' }
  )
  assert.deepEqual(events, ['context.close', 'browser.close', 'CLOSE_FAILED'])
})

test('invalid close deadlines are rejected before launch', async () => {
  for (const closeTimeoutMs of [0, -1, 0.5, 2147483648, Infinity]) {
    await assert.rejects(
      withGuard({}, { files: {}, closeTimeoutMs, onEvent() {} }, () => {}),
      { code: 'CONFIG' }
    )
  }
})
