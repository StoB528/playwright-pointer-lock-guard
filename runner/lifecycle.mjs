import { channel } from 'node:diagnostics_channel'
import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, relative, win32 } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

// Only classifications leave this module. Paths and environment values stay local.
export function environment(env = process.env, platform = process.platform) {
  const { USERPROFILE: home, LOCALAPPDATA: local, TEMP, TMP } = env
  const paths = [home, local, TEMP, TMP].filter(Boolean)
  const hinted =
    paths.some((p) => /#!sandbox|CodexSandbox/i.test(p)) ||
    Boolean(env.CODEX_SANDBOX || env.CODEX_SANDBOX_NETWORK_DISABLED === '1')
  let profile = 'unknown'
  if (hinted) profile = 'sandbox-hint'
  else if (
    platform === 'win32' &&
    home &&
    local &&
    (TEMP || TMP) &&
    paths.every((p) => /^[a-z]:[\\/]/i.test(p))
  ) {
    const base = win32.join(home, 'AppData', 'Local')
    const normal =
      !win32.relative(base, local) &&
      [TEMP, TMP].every((p) => !p || !win32.relative(win32.join(base, 'Temp'), p))
    profile = normal ? 'standard-paths' : 'redirected'
  }
  return { platform, node: process.versions.node, profile }
}

// Interpret only fixed signals. Browser output can contain private strings and
// is never evidence of process ownership, exit or completed cleanup.
export function launchError(error) {
  let text, code, name, plain
  try {
    const message = error?.message
    // A truncated prefix could omit evidence of failed cleanup.
    if (typeof message !== 'string' || message.length > 32768) return { reason: 'unknown' }
    text = message
    code = error?.code
    name = error?.name
    plain =
      (name === 'Error' || name === 'TargetClosedError') &&
      code === undefined &&
      error.cause === undefined &&
      error.signal === undefined &&
      error.exitCode === undefined
  } catch {
    return { reason: 'unknown' }
  }
  const pipe = /TransactNamedPipe/i.test(text)
  const crashpad = /crashpad|registration_protocol_win\.cc/i.test(text)
  const brokenPipe = pipe && /0x6d\b|ERROR_BROKEN_PIPE/i.test(text)
  let reason = 'unknown'
  if (
    ['EPERM', 'EACCES'].includes(code) ||
    /\b(?:EPERM|EACCES|access denied|permission denied)\b/i.test(text)
  )
    reason = 'access-denied'
  else if (
    code === 'ENOENT' ||
    /executable doesn't exist|distribution .+ not found|\bENOENT\b/i.test(text)
  )
    reason = 'missing-executable'
  else if (name === 'TimeoutError' || code === 'ETIMEDOUT' || /\btimeout\b/i.test(text))
    reason = 'timeout'
  else if (
    /exception while removing|cleanup failed|<kill>|<will force kill>|<process did exit: exitCode=(?!0, signal=null>)/i.test(
      text
    )
  )
    reason = 'abnormal-exit'
  else if (
    plain &&
    /^(?:browserType\.launch: )?Target page, context or browser has been closed(?:\r?\n|$)/.test(
      text
    )
  )
    reason = 'early-close'
  else if (pipe || code === 'EPIPE') reason = 'pipe-error'
  return { reason, crashpad, pipe, brokenPipe }
}

function profileStatus(path) {
  try {
    return lstatSync(path).isDirectory() ? 'present' : 'unknown'
  } catch (error) {
    return error.code === 'ENOENT' ? 'removed' : 'unknown'
  }
}

// A read-only diagnostic after a failed close. Never infer full cleanup from a PID.
async function windowsCheck(pid) {
  const root = process.env.SystemRoot
  if (
    process.platform !== 'win32' ||
    !/^[a-z]:[\\/]/i.test(root) ||
    !Number.isSafeInteger(pid) ||
    pid <= 0
  )
    return 'unknown'
  const shell = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script =
    "$ErrorActionPreference='Stop'; " +
    "$rows=@(Get-CimInstance -ClassName Win32_Process -Property ProcessId -Filter 'ProcessId=" +
    pid +
    ' OR ParentProcessId=' +
    pid +
    "'); if($rows.Count){'present'}else{'clear'}"
  try {
    const { stdout, stderr } = await promisify(execFile)(
      shell,
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 3500, maxBuffer: 4096, encoding: 'utf8' }
    )
    const result = stdout.trim()
    if (!stderr && ['clear', 'present'].includes(result)) return result
  } catch {}
  return 'unknown'
}

// Node publishes ChildProcess objects before spawn. Match a fresh per-attempt
// marker, the headless transport and Playwright's private temporary profile.
// Do not scan processes by image name, inspect other profiles or signal a PID.
function watchBrowser(marker, executable) {
  const channelForChildren = channel('child_process')
  const temp = tmpdir()
  let child,
    profile,
    ambiguous = false,
    closed = false
  function observe(message) {
    const candidate = message?.process
    if (typeof candidate?.once !== 'function') return
    candidate.once('spawn', () => {
      try {
        const args = candidate.spawnargs
        if (!args.includes(marker)) return
        const dirs = args.filter((arg) => arg.startsWith('--user-data-dir='))
        const path = dirs[0]?.slice('--user-data-dir='.length)
        if (
          child ||
          !Number.isSafeInteger(candidate.pid) ||
          candidate.pid <= 0 ||
          !isAbsolute(candidate.spawnfile) ||
          relative(executable, candidate.spawnfile) ||
          args.filter((a) => a.startsWith('--pointer-lock-guard-run=')).length !== 1 ||
          args.some((a) => a.startsWith('--remote-debugging-port')) ||
          !args.includes('--remote-debugging-pipe') ||
          !args.includes('--headless') ||
          dirs.length !== 1 ||
          !isAbsolute(path) ||
          relative(temp, dirname(path)) ||
          !/^playwright_chromiumdev_profile-[a-z0-9]{6}$/i.test(basename(path))
        ) {
          ambiguous = true
          return
        }
        child = candidate
        profile = path
        child.once('close', () => {
          closed = true
        })
      } catch {
        ambiguous = true
      }
    })
  }
  channelForChildren.subscribe(observe)
  function snapshot() {
    if (ambiguous) return { state: 'ambiguous' }
    if (!child) return { state: 'unobserved' }
    const { exitCode, signalCode } = child
    const state = closed
      ? 'exited'
      : exitCode === null && signalCode === null
        ? 'running'
        : 'closing'
    return { state, exitCode, signaled: signalCode !== null, profile: profileStatus(profile) }
  }
  return {
    stop: () => channelForChildren.unsubscribe(observe),
    running: () => {
      const state = snapshot()
      return state.state === 'running' && state.profile === 'present'
    },
    async inspect(checkChildren) {
      let status = snapshot()
      // Playwright may report disconnection before Node emits close and removes the profile.
      for (
        let i = 0;
        i < 5 && child && !ambiguous && (!closed || status.profile === 'present');
        i++
      ) {
        await delay(100)
        status = snapshot()
      }
      if (checkChildren && child && !ambiguous) {
        const check = await windowsCheck(child.pid)
        status = { ...snapshot(), processCheck: check }
      }
      return status
    }
  }
}

// Observe a single launch. If the browser cannot be identified, withGuard still
// owns the returned handle and can close it without opening a context.
export function monitorLaunch({ chromium, path, work }, trace) {
  let watcher
  return {
    ready: () => work.restored === true && watcher?.running() === true,
    engine: {
      name: () => chromium.name?.() ?? 'chromium',
      async launch(options) {
        if (
          watcher ||
          options.channel !== undefined ||
          options.headless !== true ||
          !isAbsolute(path)
        )
          throw Error('Unexpected Headless Shell launch')
        const marker = '--pointer-lock-guard-run=' + randomUUID()
        watcher = watchBrowser(marker, path)
        const start = performance.now()
        const attempt = { attempt: 1, timeoutMs: options.timeout }
        trace.launches.push(attempt)
        try {
          const browser = await work.start(() =>
            chromium.launch({ ...options, executablePath: path, args: [...options.args, marker] })
          )
          attempt.outcome = 'launched'
          return browser
        } catch (error) {
          Object.assign(attempt, { outcome: 'failed', retry: 'disabled' }, launchError(error))
          throw error
        } finally {
          watcher.stop()
          attempt.elapsedMs = Math.round(performance.now() - start)
        }
      }
    },
    async finish() {
      if (!watcher) return
      const status = await watcher.inspect(
        trace.audit.some((code) => code === 'CLOSE_FAILED' || code === 'CLOSE_TIMEOUT')
      )
      trace.launches[0].process = status
      return status
    }
  }
}
