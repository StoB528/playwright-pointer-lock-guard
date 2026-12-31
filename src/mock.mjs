// Serialized as a single Playwright init script. Keep this function self-contained.
// No original request/exit implementation is retained, forwarded to or restored.
export function installPointerLockMock({ id, origins = [], entry = id }) {
  const w = globalThis
  const doc = w.document
  const key = '__testPointerLock_v1__'
  const fixed = (obj, name, descriptor) =>
    Object.defineProperty(obj, name, { ...descriptor, configurable: false, enumerable: false })
  const method = (obj, name, value) => fixed(obj, name, { value, writable: false })
  let ready = false
  let guarded =
    !origins.length || w.location.href === 'about:blank' || w.location.href === 'about:srcdoc'
  let phase = 'REQUEST_PATCH'
  let target = null
  let denyNext = false
  let stopped = false
  let generation = 0
  const counts = { requests: 0, acquired: 0, released: 0, errors: 0, moves: 0, pending: 0 }
  function fatal(code) {
    ready = false
    target = null
    try {
      w.__plReportFailure?.(code)?.catch?.(() => {})
    } catch {}
    try {
      w.stop()
    } catch {}
  }
  try {
    const ElementType = w.Element
    const docProto = w.Document.prototype
    const canvasProto = w.HTMLCanvasElement.prototype
    const has = (o, p) => Object.prototype.hasOwnProperty.call(o, p)
    const enqueue = w.setTimeout.bind(w)
    function schedule(operation) {
      counts.pending++
      enqueue(() => {
        counts.pending--
        operation()
      }, 0)
    }
    const emit = (name) => doc.dispatchEvent(new w.Event(name, { bubbles: true }))
    const fail = (name) => {
      counts.errors++
      emit('pointerlockerror')
      fatal('LOCK_ERROR')
      throw new w.DOMException('Simulated pointer lock denied', name)
    }
    function requireReady() {
      if (!guarded) {
        fatal('DOC_GUARD')
        throw new Error('DOC_GUARD')
      }
      if (!ready || stopped) throw new w.DOMException('Mock unavailable', 'InvalidStateError')
    }

    // Each operation and its event complete in one task. An event handler can
    // queue the next operation without changing the state seen by other listeners.
    function requestPointerLock(options) {
      const next = this
      const requestedGeneration = generation
      const raw = Boolean(options?.unadjustedMovement)
      counts.requests++
      return new Promise((resolve, reject) =>
        schedule(() => {
          try {
            requireReady()
            if (requestedGeneration !== generation) fail('NotAllowedError')
            if (!integrity()) {
              fatal('INTEGRITY')
              throw new Error('INTEGRITY')
            }
            if (
              !(next instanceof ElementType) ||
              next.ownerDocument !== doc ||
              !next.isConnected ||
              doc.defaultView !== w
            )
              fail('WrongDocumentError')
            if (denyNext) {
              denyNext = false
              fail('NotAllowedError')
            }
            if (raw) fail('NotSupportedError')
            if (coordinator.owner && coordinator.owner !== api && coordinator.owner.locked())
              fail('WrongDocumentError')
            coordinator.owner = api
            target = next
            counts.acquired++
            emit('pointerlockchange')
            resolve()
          } catch (err) {
            reject(err)
          }
        })
      )
    }

    // Replace the native entry point before installing the rest of the simulation.
    method(ElementType.prototype, 'requestPointerLock', requestPointerLock)
    if (has(canvasProto, 'requestPointerLock'))
      method(canvasProto, 'requestPointerLock', requestPointerLock)
    for (const proto of [ElementType.prototype, w.HTMLElement.prototype, canvasProto]) {
      for (const alias of ['webkitRequestPointerLock', 'mozRequestPointerLock']) {
        if (has(proto, alias)) method(proto, alias, requestPointerLock)
      }
    }
    phase = 'DOCUMENT_PATCH'
    function getLock() {
      return ready && !stopped ? target : null
    }
    function release() {
      if (!target) return
      target = null
      if (coordinator.owner === api) coordinator.owner = null
      counts.released++
      emit('pointerlockchange')
    }
    function exitPointerLock() {
      requireReady()
      schedule(release)
    }
    method(docProto, 'exitPointerLock', exitPointerLock)
    fixed(docProto, 'pointerLockElement', { get: getLock })
    for (const prefix of ['webkit', 'moz']) {
      if (prefix + 'ExitPointerLock' in doc)
        method(docProto, prefix + 'ExitPointerLock', exitPointerLock)
      if (prefix + 'PointerLockElement' in doc)
        fixed(docProto, prefix + 'PointerLockElement', { get: getLock })
    }

    phase = 'FRAME_SETUP'
    // Only same-origin descendant frames are supported. Each tab has one owner.
    const group = '__testPointerLockGroup_v1__'
    if (w.top === w) method(w, group, { owner: null })
    const coordinator = w.top[group]
    const frame = w.frameElement
    if (!coordinator) throw new Error('No frame coordinator')
    const integrity = () =>
      ready &&
      w[key] === api &&
      doc.defaultView === w &&
      ElementType.prototype.requestPointerLock === requestPointerLock &&
      canvasProto.requestPointerLock === requestPointerLock &&
      w.HTMLElement.prototype.requestPointerLock === requestPointerLock &&
      doc.exitPointerLock === exitPointerLock &&
      Object.getOwnPropertyDescriptor(docProto, 'pointerLockElement')?.get === getLock &&
      !has(doc, 'pointerLockElement') &&
      !has(doc, 'exitPointerLock')
    function move(dx, dy) {
      requireReady()
      if (!integrity()) {
        fatal('INTEGRITY')
        throw new Error('INTEGRITY')
      }
      if (!target?.isConnected || target.ownerDocument !== doc) throw new Error('NO_TARGET')
      if (![dx, dy].every((n) => Number.isInteger(n) && Math.abs(n) <= 2147483647))
        throw new TypeError('INTEGER_DELTA_REQUIRED')
      const event = new w.MouseEvent('mousemove', {
        movementX: dx,
        movementY: dy,
        bubbles: true,
        composed: true,
        view: w
      })
      if (event.movementX !== dx || event.movementY !== dy) throw new Error('DELTA_UNSUPPORTED')
      counts.moves++
      target.dispatchEvent(event)
    }
    phase = 'INTEGRITY'
    const api = Object.freeze({
      valid: integrity,
      enter(expected) {
        if (!integrity() || entry !== expected || !origins.includes(w.location.origin)) {
          fatal('DOC_GUARD')
          return false
        }
        guarded = true
        return true
      },
      locked: () =>
        !!(
          target?.isConnected &&
          target.ownerDocument === doc &&
          frame?.isConnected !== false &&
          !stopped
        ),
      inspect: () => ({
        mode: 'mock',
        id,
        guarded,
        ok: integrity(),
        locked: !!getLock(),
        ...counts
      }),
      move,
      denyOnce() {
        requireReady()
        denyNext = true
      },
      // Explicit simulated loss for testing. No OS keyboard/mouse input.
      lose() {
        requireReady()
        loseFocus()
      }
    })
    method(w, key, api)
    new w.MutationObserver(() => {
      if (target && (!target.isConnected || target.ownerDocument !== doc)) release()
    }).observe(doc, { childList: true, subtree: true })
    function loseFocus() {
      generation++
      if (target) schedule(release)
    }
    w.addEventListener('pagehide', () => {
      generation++
      stopped = true
      release()
    })
    w.addEventListener('pageshow', () => {
      stopped = false
    })
    w.addEventListener('blur', loseFocus)
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) loseFocus()
    })
    w.addEventListener(
      'DOMContentLoaded',
      () => {
        if (!guarded || !integrity()) fatal('DOC_GUARD')
      },
      { once: true, capture: true }
    )
    if (origins.length && !guarded && !origins.includes(w.location.origin)) {
      fatal('ROUTE_DENIED')
      return
    }
    ready = true
    if (!integrity()) throw new Error('Failed to install')
  } catch {
    fatal(phase)
  }
}
