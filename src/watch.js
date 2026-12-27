import fs from 'node:fs'
import path from 'node:path'
import { isThemePath, planPush, readLocalFile, readState, remoteHashes, writeState } from './project.js'
import * as ui from './ui.js'

export function watchDrafts(root, client, { force = false } = {}) {
  const unsynced = new Set()
  let pending = new Map()
  let timer
  let running = Promise.resolve()
  let stopped = false

  const schedule = (delay) => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      running = running.then(flush)
    }, delay)
  }

  const flush = async () => {
    if (!pending.size) return
    const batch = pending
    pending = new Map()
    const failed = (file, transient) => {
      unsynced.add(file)
      // Retry once, unless a newer save already queued a fresh read of this path.
      if (transient && !batch.get(file) && !pending.has(file)) pending.set(file, true)
    }
    const state = readState(root)
    const previous = {}
    const local = {}
    for (const file of batch.keys()) {
      unsynced.delete(file)
      try {
        const current = readLocalFile(root, file)
        if (current?.hash === state[file]) continue
        previous[file] = state[file]
        if (current) local[file] = current
      } catch (error) {
        ui.warn(error.message)
        failed(file, error.code)
      }
    }

    const changed = Object.keys(previous)
    if (changed.length) {
      try {
        const theme = await client.files(false)
        const remote = remoteHashes(theme.files)
        const plan = planPush(local, previous, force ? null : remote)
        for (const file of plan.conflicts) {
          ui.warn(`${file} changed on the server. Review both edits before pushing.`)
          failed(file, false)
        }
        // A previous attempt may have succeeded even if its response was lost.
        const upload = plan.upload.filter(file => remote[file] !== local[file].hash)
        const remove = plan.remove.filter(file => remote[file])
        const started = Date.now()
        if (upload.length || remove.length) {
          await client.writeFiles(
            upload.map(file => ({ path: file, content: local[file].content })),
            remove,
            theme.revision,
          )
        }
        const synced = changed.filter(file => !unsynced.has(file))
        if (synced.length) {
          const next = readState(root)
          for (const file of synced) {
            if (local[file]) next[file] = local[file].hash
            else delete next[file]
          }
          writeState(root, next)
          const took = ui.c.gray(`${Date.now() - started}ms`)
          for (const file of upload) ui.line(`${ui.time()}  ${ui.symbols.up} ${file}  ${took}`)
          for (const file of remove) ui.line(`${ui.time()}  ${ui.symbols.remove} ${file}  ${took}`)
        }
      } catch (error) {
        ui.line(`${ui.time()}  ${ui.symbols.fail} ${error.message}`)
        for (const file of changed) {
          if (!unsynced.has(file)) failed(file, !error.status || error.status >= 500)
        }
      }
    }
    if (!stopped && pending.size && !timer) schedule(1000)
  }

  const watcher = fs.watch(root, { recursive: true }, (_event, name) => {
    if (!name || stopped) return
    const relative = name === '.env' ? 'config/theme.json' : name.split(path.sep).join('/')
    if (!isThemePath(relative)) return
    pending.set(relative, false)
    schedule(150)
  })

  return async () => {
    stopped = true
    watcher.close()
    clearTimeout(timer)
    await running
    await flush()
    return [...unsynced].sort()
  }
}
