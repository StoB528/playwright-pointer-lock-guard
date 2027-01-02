// Platform-specific revisions and content fingerprints live here, outside
// the scenario API and the browser-independent Pointer Lock simulation.
import * as fs from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import assert from 'node:assert/strict'
import {
  bytes,
  directory,
  fileHash,
  hash,
  inventory,
  removeKnown,
  renameDirectory,
  stat
} from './files.mjs'
import { command, step } from './diagnostics.mjs'
import { dependencies, fingerprint } from './dependencies.mjs'

const windows = {
  cache: () => join(homedir(), 'AppData', 'Local', 'ms-playwright'),
  executable: 'chrome-headless-shell.exe',
  shellDir: 'shell',
  registryPath: 'chromium-1255/chrome-win64/chrome.exe',
  builds: [
    [
      'chromium_headless_shell-1255/chrome-headless-shell-win64',
      'fd3f42f953cfe011571c4db8a37d1fa8560410f59e0044b225cfb900639b9aa7'
    ],
    ['ffmpeg-1013', 'ae863b6f1e6f6cc1cfd645f25561412a3646f3e684a519bb27d4511db0bfd72e']
  ]
}
function platformBuild() {
  if (process.platform === 'win32' && process.arch === 'x64') return windows
  throw Error('No verified browser build for this platform')
}

// Do not copy browser logs, Playwright bookkeeping or other cached browsers.
// Hash the same relative filenames and bytes as the dependency verifier.
export function buildDigest(root, names = []) {
  const files = Object.create(null)
  function visit(dir, prefix) {
    directory(dir)
    for (const name of fs.readdirSync(dir)) {
      const path = join(dir, name)
      const entry = fs.lstatSync(path)
      if (entry.isDirectory()) {
        visit(path, prefix + name + '/')
        continue
      }
      if (!entry.isFile() || entry.nlink !== 1) throw Error('Unexpected cache entry')
      if (
        !prefix &&
        ['debug.log', 'DEPENDENCIES_VALIDATED', 'INSTALLATION_COMPLETE'].includes(name)
      )
        continue
      files[prefix + name] = fileHash(path)
      names.push(prefix + name)
    }
  }
  visit(root, '')
  return fingerprint(files)
}

function cachedFiles(platform) {
  const root = platform.cache()
  const files = []
  try {
    for (const [part, digest] of platform.builds) {
      const names = []
      if (buildDigest(join(root, part), names) !== digest) return
      for (const name of names) files.push(join(part, name))
    }
    return { root, files }
  } catch {
    // A shared cache is optional. Never repair, prune or write to it.
    return
  }
}

function verifyBrowsers(root, platform) {
  // The private installation contains only the two pinned payloads.
  const files = inventory(root)
  const logSlot = platform.shellDir + '/debug.log/'
  assert.equal(files[logSlot], null, 'Missing browser log directory')
  assert(
    !Object.keys(files).some((name) => name !== logSlot && name.startsWith(logSlot)),
    'Unexpected browser log contents'
  )
  const allowed = new Set()
  for (const [part, digest] of platform.builds) {
    const prefix = (part === platform.builds[0][0] ? platform.shellDir : part) + '/'
    const entries = Object.entries(files).filter(([name]) => name.startsWith(prefix))
    const tree = Object.fromEntries(entries.map(([name, sum]) => [name.slice(prefix.length), sum]))
    assert.equal(
      fingerprint(tree),
      digest,
      'Browser build mismatch. Check the pinned Playwright files.'
    )
    for (const [name] of entries) allowed.add(name)
  }
  assert(
    Object.keys(files).every((name) => allowed.has(name)),
    'Unexpected browser files'
  )
}

// Playwright records its package location and downloads a Windows dependency
// checker. Neither belongs in the installed runtime. Retire only known files.
function removeDownloadMetadata(stage, root, platform) {
  const links = join(root, '.links')
  directory(links)
  const names = fs.readdirSync(links)
  assert(
    names.length === 1 && /^[a-f0-9]{40}$/.test(names[0]),
    'Unexpected Playwright cache metadata'
  )
  const link = bytes(join(links, names[0]))
  assert.equal(
    relative(join(stage, 'node_modules/playwright-core'), link.toString()),
    '',
    'Unexpected Playwright source'
  )
  removeKnown(links, { [names[0]]: hash(link) })
  for (const name of [...platform.builds.map(([part]) => part.split('/')[0]), 'winldd-1007']) {
    const folder = join(root, name)
    directory(folder)
    for (const marker of ['INSTALLATION_COMPLETE', 'DEPENDENCIES_VALIDATED']) {
      const path = join(folder, marker)
      if (!stat(path)) continue
      assert.equal(bytes(path).length, 0, 'Unexpected Playwright marker')
      fs.unlinkSync(path)
    }
  }
  removeKnown(join(root, 'winldd-1007'), {
    'PrintDeps.exe': '020bac54c953c65a0940b314c8afadd2854de2d83125e7b1393054fafd21f330'
  })
}

function download(stage, root, platform) {
  const env = { ...process.env }
  // Only the checked local CLI may choose URLs and browser builds.
  for (const key of Object.keys(env)) {
    if (/(?:^|_)playwright_|^node_options$|^node_tls_reject_unauthorized$/i.test(key))
      delete env[key]
  }
  env.PLAYWRIGHT_BROWSERS_PATH = root
  command(
    'Download Chromium Headless Shell and FFmpeg with Playwright',
    process.execPath,
    [
      join(stage, 'node_modules/playwright/cli.js'),
      'install',
      '--only-shell',
      '--no-remove',
      'chromium'
    ],
    { cwd: stage, env, timeout: 600000 }
  )
  step('Check browser download metadata')
  directory(root)
  removeDownloadMetadata(stage, root, platform)
}

// Windows can report ENOENT for existing executables with very long paths.
// Keep the private executable path short even during staged verification.
export function checkBrowserPath(stage) {
  const platform = platformBuild()
  const length = join(stage, 'browsers', platform.shellDir, platform.executable).length
  assert(length < 260, 'Browser path is too long. Choose a shorter local profile path.')
}

export function prepareBrowsers(stage, offline) {
  const platform = platformBuild()
  checkBrowserPath(stage)
  const target = join(stage, 'browsers')
  directory(stage)
  assert(!stat(target), 'Expected a new private browser folder')
  step('Check the standard Playwright cache for the pinned Shell and FFmpeg')
  const cached = cachedFiles(platform)
  if (offline && !cached)
    throw Error(
      'Offline setup requires the matching Headless Shell and FFmpeg in the standard Playwright cache.'
    )
  fs.mkdirSync(target)
  if (cached) {
    step('Copy verified Chromium Headless Shell and FFmpeg into the installation')
    for (const file of cached.files) {
      const source = join(cached.root, file)
      const out = join(target, file)
      directory(dirname(source))
      fs.mkdirSync(dirname(out), { recursive: true })
      directory(dirname(out))
      fs.copyFileSync(source, out, fs.constants.COPYFILE_EXCL)
    }
  } else download(stage, target, platform)
  // On Windows the shell can append debug.log beside its executable before
  // honoring logging switches. Reserve that name with an empty directory
  // so the fallback is the private launch cwd, even during parallel tests.
  const original = join(target, platform.builds[0][0])
  const binaryDirectory = join(target, platform.shellDir)
  directory(target)
  directory(dirname(original))
  renameDirectory(original, binaryDirectory)
  fs.rmdirSync(dirname(original))
  fs.mkdirSync(join(binaryDirectory, 'debug.log'))
  step('Verify the private browser and FFmpeg before any browser launch')
  verifyBrowsers(target, platform)
}

export async function prepareShell() {
  const platform = platformBuild()
  const cache = join(import.meta.dirname, '..', 'browsers')
  if (
    [
      'PWDEBUG',
      'PLAYWRIGHT_HOST_PLATFORM_OVERRIDE',
      'SELENIUM_REMOTE_URL',
      'PW_TEST_CONNECT_WS_ENDPOINT',
      'PW_CHROMIUM_ATTACH_TO_OTHER',
      'CHROME_LOG_FILE',
      'CHROME_USER_DATA_DIR'
    ].some((k) => process.env[k])
  )
    throw Error('Unsupported browser configuration')
  // Check the private packages before module resolution can fall back to a parent.
  dependencies(join(import.meta.dirname, '..', 'node_modules'))
  verifyBrowsers(cache, platform)
  // Select the private registry only in this runner. Never use an inherited
  // path, even for video encoding. Reject a previously imported wrong registry.
  process.env.PLAYWRIGHT_BROWSERS_PATH = cache
  const { chromium } = await import('../node_modules/playwright/index.mjs')
  if (relative(join(cache, platform.registryPath), chromium.executablePath()))
    throw Error('Playwright cache mismatch')
  return {
    chromium,
    path: join(cache, platform.shellDir, platform.executable),
    work: shellWorkdir()
  }
}

// Windows can supply an 8.3 TEMP path. Expand only verified aliases before
// creating anything. A junction or symlink must not redirect this directory.
function shellTempRoot() {
  const root = resolve(tmpdir())
  const full = fs.realpathSync.native(root)
  if (process.platform === 'win32' && root.toLowerCase() !== full.toLowerCase()) {
    const short = root.split('\\')
    const long = full.split('\\')
    const message = 'Unexpected Windows temporary directory alias'
    assert(
      /^[A-Za-z]:$/.test(short[0]) &&
        short[0].toLowerCase() === long[0].toLowerCase() &&
        short.length === long.length,
      message
    )
    for (let i = 1; i < short.length; i++) {
      if (short[i].toLowerCase() !== long[i].toLowerCase())
        assert(/^[^ .]{1,6}~\d+(?:\.[^ .]{1,3})?$/.test(short[i]), message)
      const a = fs.lstatSync(short.slice(0, i + 1).join('\\'), { bigint: true })
      const b = fs.lstatSync(long.slice(0, i + 1).join('\\'), { bigint: true })
      assert(
        a.isDirectory() && b.isDirectory() && a.ino !== 0n && a.ino === b.ino && a.dev === b.dev,
        message
      )
    }
    directory(full)
    return full
  }
  directory(root)
  return root
}

// Windows Shell can append debug.log in its inherited working directory.
// The runner is a single-use process. Restore cwd before opening a context.
export function shellWorkdir() {
  const dir = fs.mkdtempSync(join(shellTempRoot(), 'guard-shell-'))
  const first = fs.lstatSync(dir, { bigint: true })
  function check() {
    directory(dir)
    const now = fs.lstatSync(dir, { bigint: true })
    if (now.dev !== first.dev || now.ino !== first.ino) throw Error('Shell directory changed')
  }
  return {
    restored: false,
    async start(launch) {
      check()
      const cwd = process.cwd()
      process.chdir(dir)
      try {
        return await launch()
      } finally {
        // Never discard a live browser if the original directory disappeared.
        // Reject it before context creation and let withGuard close it.
        try {
          process.chdir(cwd)
          this.restored = true
        } catch {
          this.restored = false
        }
      }
    },
    remove() {
      check()
      const names = fs.readdirSync(dir)
      if (names.length === 1 && names[0] === 'debug.log') {
        const file = join(dir, 'debug.log')
        const entry = fs.lstatSync(file)
        if (!entry.isFile() || entry.nlink !== 1) throw Error('Unexpected browser log')
        fs.unlinkSync(file)
      }
      fs.rmdirSync(dir)
    }
  }
}
