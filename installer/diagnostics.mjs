import * as fs from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { release } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { spawnSync } from 'node:child_process'

const prefix = '[guard] '
const limit = 128 * 1024
let output,
  phase,
  interactive = false

// Only accept messages from the installer and its built-in local fixture.
// Never log process arguments, environment dumps, raw child streams or assertion values.
export function redact(value) {
  return String(value)
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split(/\r?\n/)
    .slice(0, 60)
    .map((line) => {
      if (
        /authorization|(?:set-)?cookie|passw(?:or)?d|credential|secret|bearer|api[_-]?key|_auth|token|private key|(?:sk-|gh[pousr]_|github_pat_|npm_|xox[baprs]-|eyJ)[\w.-]{10,}/i.test(
          line
        )
      )
        return '[sensitive line omitted]'
      if (/<launching>|--user-data-dir|Command failed:|^[- ]*(?:GET|POST|PUT|PATCH) /i.test(line))
        return '[command omitted]'
      const clean = line
        .replace(/\b(?:file|https?|wss?|ftp|edge|chrome|data):[^\s]*/gi, '<url>')
        .replace(/(?:\b[a-z]:[\\/]|\\\\|\/(?:home|Users|tmp)\/).*/i, '<path>')
        .replace(/\S+@\S+/g, '<account>')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<address>')
        .replace(/[\x00-\x1f\x7f]/g, ' ')
      return clean.slice(0, 700)
    })
    .join(' | ')
}

function journal(folder, action) {
  if (!isAbsolute(folder) || !/^[a-z-]+$/.test(action))
    throw Error('Invalid log location or action')
  fs.mkdirSync(folder, { recursive: true })
  if (
    !fs.lstatSync(folder).isDirectory() ||
    fs.realpathSync.native(folder).toLowerCase() !== resolve(folder).toLowerCase()
  )
    throw Error('Choose a local log folder without links')
  const name = 'guard-' + Date.now() + '-' + action + '-' + randomUUID() + '.log'
  const path = join(folder, name)
  const fd = fs.openSync(path, 'wx', 0o600)
  let count = 0
  console.log('Local log:', path)
  try {
    const files = fs
      .readdirSync(folder)
      .filter(
        (f) =>
          /^guard-\d{13}-[a-z-]+-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.log$/.test(f) &&
          f !== name
      )
    for (const old of files.sort().reverse().slice(19)) {
      const p = join(folder, old)
      const s = fs.lstatSync(p, { throwIfNoEntry: false })
      if (s?.isFile() && s.nlink === 1) fs.unlinkSync(p)
    }
  } catch {
    console.warn('Could not rotate all old guard logs. Review the log folder.')
  }
  return {
    path,
    add(text, final) {
      const line = new Date().toISOString() + ' ' + text + '\r\n'
      const size = Buffer.byteLength(line)
      if (count + size > limit - (final ? 0 : 4096)) return
      fs.writeSync(fd, line)
      count += size
    },
    close() {
      fs.closeSync(fd)
    }
  }
}

export function report(message, final = false) {
  const text = redact(message)
  console.log(prefix + text)
  try {
    output?.add(text, final)
  } catch {
    console.error('Local log write failed. Check free space and permissions.')
  }
}
export function step(label) {
  phase = label
  report('Step: ' + label)
}

// Optional, versioned stdout records for a parent process. Keep them out of user logs.
export function receipt(event) {
  if (process.env.PPLG_RECEIPTS === '1') console.log('PPLG/1 ' + event)
}

export function failure(error) {
  for (let e = error, depth = 0; e && depth < 6; e = e.cause, depth++) {
    const fields = [
      e.name,
      e.code,
      e.errno,
      e.syscall,
      e.signal,
      e.status != null ? 'exit=' + e.status : ''
    ]
    const msg = String(e.message ?? e).split(/\r?\n/)
    report((depth ? 'Caused by ' : 'Error: ') + fields.filter(Boolean).join(' ') + ' - ' + msg[0])
    // Playwright browser diagnostics contain the launch command and paths.
    // Retain lifecycle events and errors, without serializing the entire call log.
    for (const line of msg.slice(1, 100)) {
      if (/<launching>|--|^\s*at |^\s*[-+]? *(?:actual|expected)\b/i.test(line)) continue
      if (
        /<launched>|process did exit|gracefully close|[a-z_0-9]+\.cc:\d+|[A-Z]{2,}_\w+|error|failed|denied|timeout|closed/i.test(
          line
        )
      )
        report('Detail: ' + line.trim())
    }
    const frames = [...String(e.stack ?? '').matchAll(/[/\\]([\w.-]+\.[cm]?js:\d+:\d+)\)?$/gm)]
    if (frames.length)
      report(
        'Frames: ' +
          frames
            .slice(0, 8)
            .map((m) => m[1])
            .join(' > ')
      )
  }
}

// Child checks report only explicit progress records. Other tools contribute
// exit codes and selected error identifiers, never their complete console output.
export function replay(label, result, trusted = true) {
  const out = String(result.stdout ?? '')
  const err = String(result.stderr ?? '')
  if (trusted)
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith(prefix)) report(label + ' / ' + line.slice(prefix.length))
    }
  if (err) {
    const codes = err.match(
      /\b(?:E[A-Z_]{2,32}|MODULE_NOT_FOUND|SyntaxError|TypeError|AssertionError|TimeoutError|UnauthorizedAccessException|AccessDenied|PermissionDenied|PathNotFound)\b/g
    )
    if (codes) report(label + ' stderr: ' + [...new Set(codes)].slice(0, 10).join(', '))
  }
  const status = result.status ?? result.code
  report(
    label + ' exit=' + (status ?? 'unknown') + (result.signal ? ' signal=' + result.signal : '')
  )
  if (
    result.error?.code === 'ETIMEDOUT' ||
    (result.error?.killed && result.signal && !result.error.code)
  ) {
    throw Object.assign(
      Error(label + ' exceeded its deadline. Check for incomplete cleanup before retrying.', {
        cause: result.error
      }),
      { code: 'ETIMEDOUT', failedStep: label }
    )
  }
  if (result.error) throw Object.assign(result.error, { failedStep: label })
  if (status !== 0)
    throw Object.assign(Error(label + ' failed. Check the preceding steps.'), {
      status,
      failedStep: label
    })
}
export function command(label, exe, args, options = {}, trusted = false) {
  step(label)
  const result = spawnSync(exe, args, {
    timeout: 180000,
    ...options,
    windowsHide: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 4 * 1024 * 1024
  })
  replay(label, result, trusted)
  if (trusted) return result.stdout
}

async function ask(message) {
  // Leave Windows in line mode across both prompts, including on ConPTY.
  const prompt = createInterface({ input: process.stdin, output: process.stdout, terminal: false })
  try {
    return await Promise.race([
      prompt.question(message),
      new Promise((resolve) => prompt.once('close', () => resolve('')))
    ])
  } finally {
    prompt.close()
  }
}
export async function confirm(yes, message = 'Continue?') {
  if (yes) return
  step('Confirmation')
  if (!interactive)
    throw Error('No interactive console. Review the action and pass --yes to confirm.')
  if (!/^y(es)?$/i.test((await ask(message + ' [y/N] ')).trim())) throw Error('Cancelled by user')
}

export async function launch(action, args, folder, work) {
  const yes = args[0] === '--yes'
  interactive = !yes && !process.env.CI && process.stdin.isTTY && process.stdout.isTTY
  let status = 0
  phase = 'Create local diagnostic log'
  try {
    output = journal(folder, action)
    step('Check runtime')
    report(
      action +
        ' | ' +
        process.platform +
        ' ' +
        release() +
        ' | ' +
        process.arch +
        ' | Node ' +
        process.version +
        ' | interactive=' +
        Boolean(interactive)
    )
    if (Number(process.versions.node.split('.')[0]) < 22)
      throw Error('Install Node.js 22 or later with npm.')
    await work(yes, yes ? args.slice(1) : args)
  } catch (error) {
    status = Number.isInteger(error.status) && error.status > 0 ? error.status : 1
    phase = error.failedStep ?? phase
    failure(error)
    if (!output) console.error('No log available. Check the local log directory and permissions.')
  } finally {
    if (output) console.log('Local log:', output.path)
    report(
      (status ? 'FAILED: ' + action + ' at ' + phase : 'SUCCESS: ' + action) + ' | exit=' + status,
      true
    )
    output?.close()
    output = undefined
    process.exitCode = status
    if (interactive) await ask('Press Enter to close. ')
  }
}
