import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { resolve, relative, join, basename, parse, dirname, isAbsolute, sep } from 'node:path'
import { homedir } from 'node:os'
import { redact } from '../installer/diagnostics.mjs'

const skipped = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'test-results',
  '.next',
  'coverage',
  '.venv'
])
const script = /(?:\.[cm]?[jt]sx?|\.(?:html?|py|ps1|cmd|bat|sh|ya?ml)|^package\.json)$/i
const launch =
  /\b(?:playwright(?:-core)?|puppeteer|selenium|webdriver|chrome-remote-interface|child_process)\b|\.\s*(?:launch(?:Server|PersistentContext)?|connectOverCDP|newContext)\s*\(|\b(?:msedge|chrome|chrome-headless-shell)\.exe|--remote-debugging|\b(?:node|python)(?:\.exe)?\s+-[ec]\b/i
const imports = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]([^'"\r\n]+)['"]/dg
const detailLimit = 50

// Matches arrive in source order. Count CRLF as one break and use one-based
// editor positions without rescanning the file for every import.
function positions(body) {
  const breaks = /\r\n|[\r\n\u2028\u2029]/g
  let line = 1,
    start = 0,
    next = breaks.exec(body)
  return (offset) => {
    while (next && next.index < offset) {
      line++
      start = breaks.lastIndex
      next = breaks.exec(body)
    }
    return ':' + line + ':' + (offset - start + 1)
  }
}

function launchReason(match) {
  if (match.startsWith('.')) return 'Possible browser launch, connection or context creation.'
  if (/child_process|^(?:node|python)\b/i.test(match)) return 'Possible child process execution.'
  if (/\.exe$|^--/i.test(match)) return 'Browser executable or remote debugging option.'
  return 'Possible browser automation dependency.'
}

// Heuristic review only. Never execute a script or load dependencies while scanning.
export function scan(path) {
  const base = resolve(path)
  if (!relative(homedir(), base) || base === parse(base).root)
    throw Error('Select a project or test file')
  const single = lstatSync(base).isFile()
  const root = single ? dirname(base) : base
  const queue = [base]
  const seen = new Set()
  let findings = 0,
    checked = 0

  function flag(why, file, reason, at = '') {
    findings++
    if (findings > detailLimit) return
    const name = relative(root, file) || basename(file)
    // A file name must never inject a second terminal line or control sequence.
    console.log(why, redact(name.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '?')) + at, '-', reason)
  }

  // Follow literal local script imports for a single scenario. Keep the review
  // inside its directory. Reject ambiguous paths instead of resolving via Node.
  function follow(specifier, file, at) {
    if (specifier.startsWith('/'))
      return flag(
        'EXTERNAL IMPORT',
        file,
        'Absolute path. Cannot confirm browser-only execution.',
        at
      )
    if (/^(?:file:|data:|\\|[a-z]:)/i.test(specifier))
      return flag('EXTERNAL IMPORT', file, 'Absolute path or unsupported import scheme.', at)
    if (!specifier.startsWith('.')) return
    const target = resolve(dirname(file), specifier)
    const local = relative(root, target)
    const parts = local.split(sep)
    if (isAbsolute(local) || parts[0] === '..')
      return flag('EXTERNAL IMPORT', file, 'Path leaves the scenario folder.', at)
    if (/[?#%\\]/.test(specifier))
      return flag('EXTERNAL IMPORT', file, 'Ambiguous path, query or fragment.', at)
    let dir = root
    for (const part of parts.slice(0, -1)) {
      dir = join(dir, part)
      if (skipped.has(part) || !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
        return flag('REVIEW IMPORT', file, 'Missing, linked or skipped directory.', at)
    }
    if (!script.test(basename(target)) || !lstatSync(target, { throwIfNoEntry: false })?.isFile())
      return flag('REVIEW IMPORT', file, 'Expected an existing local script without links.', at)
    queue.push(target)
  }

  for (const file of queue) {
    if (seen.has(file)) continue
    seen.add(file)
    const s = lstatSync(file)
    if (s.isSymbolicLink()) {
      flag('LINK', file, 'Symbolic links are not followed.')
      continue
    }
    if (s.isDirectory()) {
      for (const name of readdirSync(file)) if (!skipped.has(name)) queue.push(join(file, name))
      continue
    }
    if (!s.isFile() || !script.test(basename(file))) continue
    if (s.size > 2e6) {
      flag('LARGE', file, 'File exceeds the 2 MB scan limit.')
      continue
    }
    checked++
    const body = readFileSync(file, 'utf8')
    const match = launch.exec(body)
    if (match) flag('REVIEW', file, launchReason(match[0]), positions(body)(match.index))
    if (single) {
      const position = positions(body)
      for (const entry of body.matchAll(imports))
        follow(entry[1], file, position(entry.indices[1][0]))
    }
  }
  if (findings > detailLimit)
    console.log(
      'Details omitted:',
      findings - detailLimit,
      '| Stop and review the full scan scope.'
    )
  console.log({ checked, findings })
  return findings
}
