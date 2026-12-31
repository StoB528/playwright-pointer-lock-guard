import assert from 'node:assert/strict'
import { once } from 'node:events'
import * as fs from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { report, step } from './diagnostics.mjs'
import {
  bytes,
  hash,
  inventory,
  read,
  removeKnown,
  renameDirectory,
  stat,
  write
} from './files.mjs'

const identity = (path) => hash(resolve(path).toLowerCase())
const entries = (files) => Object.entries(files).map((pair) => hash(JSON.stringify(pair)))

// Local Windows named pipes serve only as exclusive handles. Windows releases
// both handles if the installer exits unexpectedly. No data is exchanged.
export async function exclusively(base, home, work) {
  const locks = []
  try {
    for (const key of new Set([identity(base), identity(home)])) {
      const server = createServer((socket) => socket.destroy())
      try {
        server.listen('\\\\.\\pipe\\playwright-pointer-lock-guard-' + key)
        await once(server, 'listening')
        locks.push(server)
      } catch (cause) {
        throw Error('Cannot lock the profile. Close other guard installers and retry.', { cause })
      }
    }
    return await work()
  } finally {
    for (const server of locks) server.close()
  }
}

export function checkLocation(source, dest) {
  if (stat(join(source, 'restore.json')) || !stat(join(source, 'Install.cmd'))) {
    assert(
      identity(source) === identity(dest),
      'This installed copy belongs to another location. Use the extracted release with the original --profile-root and CODEX_HOME.'
    )
  }
}

// Keep the record beside the installation so neither directory rename can
// hide it. Record hashes only. Derive every file operation from local paths.
export function transaction(dest, file, version) {
  const pending = dest + '.pending.json'
  let marker

  function begin(operation, id, { plain, next, files, madeHome }) {
    const record = {
      version,
      profile: identity(file),
      operation,
      id,
      plain: hash(plain),
      size: plain?.length,
      temporary: hash(next),
      tree: entries(files),
      madeHome
    }
    marker = JSON.stringify({ record, checksum: hash(JSON.stringify(record)) })
    write(pending, marker, true)
  }

  function finish() {
    assert.equal(
      hash(bytes(pending)),
      hash(marker),
      'Pending record changed. Review the installation.'
    )
    fs.unlinkSync(pending)
  }

  function retire(other, files, plainHash, madeHome) {
    const unchanged = () => hash(read(file)) === plainHash
    assert(unchanged(), 'Concurrent instruction edit. Preserving installation and backup.')
    if (stat(dest)) {
      renameDirectory(dest, other)
      if (!unchanged()) {
        renameDirectory(other, dest)
        throw Error('Concurrent instruction edit. Preserving installation and backup.')
      }
    }
    if (files) removeKnown(other, files)
    const home = dirname(file)
    if (madeHome && stat(home) && !fs.readdirSync(home).length) fs.rmdirSync(home)
    assert(!stat(dest) && unchanged(), 'Review changes made during cleanup.')
    finish()
  }

  function recover(action, snapshot) {
    if (!stat(pending)) return false
    step('Check for interrupted installation or removal')
    report(
      'Pending change. Use the same profile and extracted release to rerun Install.cmd or Uninstall.cmd. Verify.cmd only inspects the current state.'
    )
    marker = bytes(pending)
    let data
    try {
      data = JSON.parse(marker)
    } catch {
      throw Error(
        'Unreadable pending record. Preserve the installation and backup for manual review.'
      )
    }
    const { record, checksum } = data ?? {}
    assert(
      record && checksum === hash(JSON.stringify(record)),
      'Damaged pending record. Preserve the installation and backup for manual review.'
    )
    const { operation, id, plain, size, tree, madeHome } = record
    assert(
      record.version === version && record.profile === identity(file),
      'Use the original version and CODEX_HOME.'
    )
    assert(
      ['install', 'uninstall'].includes(operation) &&
        typeof id === 'string' &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) &&
        typeof madeHome === 'boolean',
      'Invalid pending record. Preserve it and the backup for manual review.'
    )
    const temp = file + '.' + id
    if (stat(temp)) {
      assert.equal(
        hash(bytes(temp)),
        record.temporary,
        'Changed temporary instruction file. Back it up and move it aside before retrying.'
      )
      if (action !== 'verify') fs.unlinkSync(temp)
    }
    if (action === 'verify') return false
    const other = dest + (operation === 'install' ? '.stage-' : '.retired-') + id
    const current = read(file)
    // An append after restoration is safe only if the original bytes are a
    // complete prefix and no guard markers remain. Keep the appended bytes.
    const appended =
      size > 0 &&
      current?.length > size &&
      !current.includes('pointer-lock-guard:') &&
      hash(current.subarray(0, size)) === plain
    if (hash(current) !== plain && !appended) {
      // The edit may include new user text around the complete guard block.
      // Accept only a working installation. Never rewrite ambiguous edits.
      assert(
        stat(dest) && !stat(other),
        'Instructions changed. Back up AGENTS.md and check it against original.bin before retrying.'
      )
      snapshot(dest, file, current)
      finish()
      return false
    }
    assert(
      !current?.includes('pointer-lock-guard:'),
      'Review remaining guard instructions before cleanup.'
    )
    const installed = stat(dest)
    const root = installed ? dest : other
    const files = stat(root) && inventory(root)
    if (files) {
      // Cleanup may already have removed some files from the renamed tree.
      // Never accept a partial live installation or any added or edited entry.
      const expected = new Set(tree)
      const actual = entries(files)
      assert(
        (!installed || actual.length === expected.size) && actual.every((key) => expected.has(key)),
        'Pending files changed. Back up the directory and compare it with restore.json before retrying.'
      )
    }
    retire(other, files, hash(current), madeHome)
    report('Confirmed restored instructions and completed interrupted cleanup.')
    return true
  }
  return { begin, finish, retire, recover }
}
