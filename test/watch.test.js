import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { readState, sha256, writeLocalFile, writeState } from '../src/project.js'
import { watchDrafts } from '../src/watch.js'

const file = 'assets/theme.css'
const revision = 'a'.repeat(32)

function fixture(t, paths = [file]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paysum-watch-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const initial = Object.fromEntries(paths.map((path) => [path, sha256('base')]))
  writeState(root, initial)
  for (const path of paths) writeLocalFile(root, path, 'base')
  const remote = { ...initial }
  const client = {
    files: async () => ({ revision, files: Object.entries(remote).map(([path, sha256]) => ({ path, sha256 })) }),
    writeFiles: t.mock.fn(async () => {}),
  }
  let notify
  t.mock.method(fs, 'watch', (_dir, _options, callback) => {
    notify = callback
    return { close() {} }
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stop = watchDrafts(root, client)
  const save = (name, value) => {
    if (value === null) fs.unlinkSync(path.join(root, name))
    else writeLocalFile(root, name, value)
    notify('change', name)
  }
  const tick = async (ms) => {
    t.mock.timers.tick(ms)
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { root, initial, remote, writes: client.writeFiles.mock, save, tick, stop }
}

test('stopping before debounce drains saves and true deletions, skipping size and read failures', async (t) => {
  const big = 'assets/large.css'
  const bad = 'assets/unreadable.css'
  const gone = 'assets/deleted.css'
  const { root, initial, writes, save, stop } = fixture(t, [file, big, bad, gone])
  const css = 'x'.repeat(512 * 1024)
  save(file, css)
  save(big, css + 'x')
  save(bad, 'changed')
  save(gone, null)
  const lstat = fs.lstatSync
  t.mock.method(fs, 'lstatSync', (name, options) => {
    if (name === path.join(root, bad)) throw Object.assign(new Error('Read failed'), { code: 'EACCES' })
    return lstat(name, options)
  })
  assert.deepEqual(await stop(), [big, bad])
  assert.equal(writes.callCount(), 1)
  assert.deepEqual(writes.calls[0].arguments, [[{ path: file, content: css }], [gone], revision])
  assert.deepEqual(readState(root), { [file]: sha256(css), [big]: initial[big], [bad]: initial[bad] })
})

test('watch checks server edits and deletions, then keeps the prior state on a new conflict', async (t) => {
  const edited = 'assets/edited.css'
  const deleted = 'assets/deleted.css'
  const { root, initial, remote, writes, save, stop } = fixture(t, [file, edited, deleted])
  remote[edited] = sha256('theirs')
  delete remote[deleted]
  writes.mockImplementation(async () => { throw Object.assign(new Error('Draft changed'), { status: 409 }) })
  for (const name of [file, edited, deleted]) save(name, 'mine')
  assert.deepEqual(await stop(), [deleted, edited, file])
  assert.equal(writes.callCount(), 1)
  assert.deepEqual(writes.calls[0].arguments, [[{ path: file, content: 'mine' }], [], revision])
  assert.deepEqual(readState(root), initial)
})

test('a lost reply is reconciled from the fresh listing without repeating the write', async (t) => {
  const { root, initial, remote, writes, save, tick, stop } = fixture(t)
  writes.mockImplementation(async () => {
    remote[file] = sha256('new')
    throw new Error('Lost reply')
  })
  save(file, 'new')
  await tick(150)
  assert.deepEqual(readState(root), initial)
  await tick(1000)
  assert.deepEqual(readState(root), remote)
  assert.equal(writes.callCount(), 1)
  assert.deepEqual(await stop(), [])
})

test('a failed upload retries once and remains unsynced on shutdown', async (t) => {
  const { root, initial, writes, save, tick, stop } = fixture(t)
  writes.mockImplementation(async () => { throw new Error('Offline') })
  save(file, 'new')
  await tick(150)
  await tick(1000)
  assert.deepEqual(await stop(), [file])
  assert.equal(writes.callCount(), 2)
  assert.deepEqual(readState(root), initial)
})

test('shutdown waits for an in-flight save before syncing the following deletion', async (t) => {
  const { root, remote, writes, save, tick, stop } = fixture(t)
  let finish
  writes.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  save(file, 'new')
  await tick(150)
  save(file, null)
  const done = stop()
  remote[file] = sha256('new')
  finish()
  assert.deepEqual(await done, [])
  assert.deepEqual(writes.calls[1].arguments, [[], [file], revision])
  assert.deepEqual(readState(root), {})
})
