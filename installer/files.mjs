import * as fs from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

export const hash = (b) => (b === null ? null : createHash('sha256').update(b).digest('hex'))
export const stat = (p) => fs.lstatSync(p, { throwIfNoEntry: false })
// Browser executables can be hundreds of MiB. Avoid loading one into memory
// every time the installer checks its inventory or retires an installation.
export function fileHash(p) {
  const s = stat(p)
  assert(s?.isFile() && s.nlink === 1, 'Expected a regular, unlinked file: ' + p)
  if (s.size <= 1024 * 1024) return hash(fs.readFileSync(p))
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const digest = createHash('sha256')
  const fd = fs.openSync(p, 'r')
  try {
    let count
    while ((count = fs.readSync(fd, buffer)) > 0) digest.update(buffer.subarray(0, count))
    return digest.digest('hex')
  } finally {
    fs.closeSync(fd)
  }
}
export function bytes(p) {
  const s = stat(p)
  assert(s?.isFile() && s.nlink === 1, 'Expected a regular, unlinked file: ' + p)
  return fs.readFileSync(p)
}
export const read = (p) => (stat(p) ? bytes(p) : null)
export function directory(p) {
  assert(
    stat(p)?.isDirectory() && fs.realpathSync.native(p).toLowerCase() === resolve(p).toLowerCase(),
    'Expected a local directory without links: ' + p
  )
}
// Windows may briefly hold a handle to a newly populated directory.
// Retry only moves to a still unused destination, never an overwrite.
export function renameDirectory(from, to) {
  for (let delay = 30; ; delay *= 2) {
    directory(from)
    assert(!stat(to), 'Another folder appeared. Preserve both copies for review.')
    try {
      return fs.renameSync(from, to)
    } catch (error) {
      if (delay > 480 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay)
    }
  }
}
export function write(p, data, flush = false) {
  fs.mkdirSync(dirname(p), { recursive: true })
  fs.writeFileSync(p, data, { flag: 'wx', flush })
  assert.equal(hash(bytes(p)), hash(data), 'Write verification failed')
}
export function replace(p, expected, data, id = randomUUID()) {
  const check = () =>
    assert.equal(hash(read(p)), hash(expected), 'Concurrent instruction edit. No overwrite.')
  check()
  if (data === null) fs.unlinkSync(p)
  else if (expected === null) write(p, data, true)
  else {
    const temp = p + '.' + id
    assert(!stat(temp), 'Review the existing temporary instruction file.')
    try {
      write(temp, data, true)
      check()
      fs.renameSync(temp, p)
    } finally {
      if (stat(temp) && hash(bytes(temp)) === hash(data)) fs.unlinkSync(temp)
    }
  }
}
export function inventory(root) {
  directory(root)
  const items = new Map()
  function visit(dir, prefix) {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = join(dir, name)
      if (stat(p).isDirectory()) {
        directory(p)
        items.set(prefix + name + '/', null)
        visit(p, prefix + name + '/')
      } else items.set(prefix + name, fileHash(p))
    }
  }
  visit(root, '')
  return Object.fromEntries(items)
}

// Derive deletion paths from the current tree, never from a restore file.
export function removeKnown(root, expected) {
  const current = inventory(root)
  assert.deepEqual(current, expected, 'Directory changed. Preserving it for review: ' + root)
  for (const [name, digest] of Object.entries(current).reverse()) {
    const p = join(root, name)
    if (digest === null) fs.rmdirSync(p)
    else {
      assert.equal(fileHash(p), digest, 'File changed: ' + name)
      fs.unlinkSync(p)
    }
  }
  fs.rmdirSync(root)
}
