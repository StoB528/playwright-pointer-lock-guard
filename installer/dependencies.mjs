import { join, dirname } from 'node:path'
import { createRequire } from 'node:module'
import { command, step } from './diagnostics.mjs'
import assert from 'node:assert/strict'
import { bytes, directory, hash, inventory, stat, write } from './files.mjs'

// SHA-256 of the sorted relative names and file digests in the two
// extracted Windows packages. The same check applies to offline copies.
const version = createRequire(import.meta.url)('../package.json').peerDependencies.playwright
const expected = {
  playwright: '4ec4c15baab428f8fc9ef54b1a380b7f743792e7e110ff487d0c62df81c5fb91',
  'playwright-core': '230948f8cd06d45185694f6314fdc6a9dc6a1f08b74435ff5253a55d6bdcdf18'
}
export function fingerprint(files) {
  const keys = Object.keys(files)
    .filter((k) => files[k])
    .sort()
  return hash(keys.map((k) => k + '\0' + files[k]).join(''))
}

export function dependencies(modules) {
  const verified = []
  for (const [name, digest] of Object.entries(expected)) {
    const root = join(modules, name)
    const files = inventory(root)
    assert.equal(
      fingerprint(files),
      digest,
      'Unexpected package contents. Expected ' + name + ' ' + version + '.'
    )
    assert.equal(
      JSON.parse(bytes(join(root, 'package.json'))).version,
      version,
      'Dependency version mismatch'
    )
    verified.push({ name, root, files })
  }
  // Keep the verified names and hashes, never a second inventory of the source.
  // Check the actual bytes again before writing and verify the staged tree below.
  function copy(destination) {
    for (const { name, root, files } of verified) {
      directory(root)
      for (const [key, digest] of Object.entries(files)) {
        if (digest === null) {
          directory(join(root, key))
          continue
        }
        const data = bytes(join(root, key))
        assert.equal(hash(data), digest, 'Offline dependency changed during setup')
        write(join(destination, name, key), data)
      }
    }
  }
  return copy
}

export function prepare(stage, offline, copyOffline) {
  const modules = join(stage, 'node_modules')
  if (offline) {
    step('Copy pinned offline dependencies')
    const copy = copyOffline ?? dependencies(offline)
    copy(modules)
  } else {
    const cli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    assert(
      stat(cli)?.isFile(),
      'Install Node.js with bundled npm from https://nodejs.org/en/download'
    )
    // Only a new staging directory is passed to npm ci.
    assert(!stat(modules), 'Staging directory is not empty')
    command(
      'Fetch pinned dependencies with npm ci',
      process.execPath,
      [
        cli,
        'ci',
        '--prefix',
        stage,
        '--ignore-scripts',
        '--omit=dev',
        '--include=peer',
        '--no-audit',
        '--no-fund',
        '--no-bin-links',
        '--no-workspaces',
        '--registry=https://registry.npmjs.org/',
        '--fetch-retries=1'
      ],
      { cwd: stage }
    )
  }
  step('Verify Playwright and Playwright Core ' + version + ' contents')
  for (const name of ['typescript', 'prettier', '@types/node', 'undici-types'])
    assert(
      !stat(join(modules, name)),
      'Unexpected development dependencies. Check npm include settings.'
    )
  dependencies(modules)
}
