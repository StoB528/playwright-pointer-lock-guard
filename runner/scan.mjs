import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { resolve, relative, join, basename, parse, dirname, isAbsolute, sep } from 'node:path'
import { homedir } from 'node:os'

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
  /\b(?:playwright(?:-core)?|puppeteer|selenium|webdriver|chrome-remote-interface|child_process)\b|\.\s*(?:launch(?:Server|PersistentContext)?|connectOverCDP|newContext)\s*\(|\b(?:msedge|chrome)\.exe|--remote-debugging|\b(?:node|python)(?:\.exe)?\s+-[ec]\b/i
const imports = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]([^'"\r\n]+)['"]/g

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

  function flag(why, file) {
    findings++
    console.log(why, relative(root, file) || basename(file))
  }

  // Follow literal local script imports for a single scenario. Keep the review
  // inside its directory. Reject ambiguous paths instead of resolving via Node.
  function follow(specifier, file) {
    if (/^(?:file:|data:|[\\/]|[a-z]:)/i.test(specifier)) return flag('EXTERNAL IMPORT', file)
    if (!specifier.startsWith('.')) return
    const target = resolve(dirname(file), specifier)
    const parts = relative(root, target).split(sep)
    if (isAbsolute(relative(root, target)) || parts[0] === '..' || /[?#%\\]/.test(specifier))
      return flag('EXTERNAL IMPORT', file)
    let dir = root
    for (const part of parts.slice(0, -1)) {
      dir = join(dir, part)
      if (skipped.has(part) || !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
        return flag('REVIEW IMPORT', file)
    }
    if (!script.test(basename(target)) || !lstatSync(target, { throwIfNoEntry: false })?.isFile())
      return flag('REVIEW IMPORT', file)
    queue.push(target)
  }

  for (const file of queue) {
    if (seen.has(file)) continue
    seen.add(file)
    const s = lstatSync(file)
    if (s.isSymbolicLink()) {
      flag('LINK', file)
      continue
    }
    if (s.isDirectory()) {
      for (const name of readdirSync(file)) if (!skipped.has(name)) queue.push(join(file, name))
      continue
    }
    if (!s.isFile() || !script.test(basename(file))) continue
    if (s.size > 2e6) {
      flag('LARGE', file)
      continue
    }
    checked++
    const body = readFileSync(file, 'utf8')
    if (launch.test(body)) flag('REVIEW', file)
    if (single) for (const [, specifier] of body.matchAll(imports)) follow(specifier, file)
  }
  console.log({ checked, findings })
  return findings
}
