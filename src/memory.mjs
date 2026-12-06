// This entry is imported by test/host code only. The Worker never imports it.
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import { fromCloudflareEnv } from "./bindings.mjs"
const sqlite =
  typeof Bun === "undefined"
    ? await import("node:sqlite")
    : await import("bun:sqlite")

function memoryDb(ddl) {
  const db = sqlite.DatabaseSync
    ? new sqlite.DatabaseSync(":memory:")
    : new sqlite.Database(":memory:")
  if (ddl) db.exec(ddl)
  function prepare(sql, params = []) {
    const statement = db.prepare(sql)
    return {
      bind: (...values) => prepare(sql, values),
      all: async () => ({ success: true, results: statement.all(...params) }),
      raw: async () => statement.all(...params).map(Object.values),
      run: async () => ({
        success: true,
        results: [],
        meta: statement.run(...params),
      }),
    }
  }
  return { prepare, exec: async (sql) => db.exec(sql), close: () => db.close() }
}

export function memoryEnv(bindings, { vars = {}, ddl = {} } = {}) {
  const env = Object.create(null)
  for (const { kind, name } of bindings) {
    const entries = new Map()
    if (kind === "Var") env[name] = vars[name]
    if (kind === "D1") env[name] = memoryDb(ddl[name])
    if (kind === "KV")
      env[name] = {
        get: async (key) => entries.get(key) ?? null,
        put: async (key, value) => {
          entries.set(key, value)
        },
        delete: async (key) => {
          entries.delete(key)
        },
      }
    if (kind === "R2")
      env[name] = {
        put: async (key, bytes) => {
          entries.set(key, new Blob([bytes]))
        },
        get: async (key) => {
          const blob = entries.get(key)
          return blob ? { body: blob.stream(), size: blob.size } : null
        },
        delete: async (key) => {
          entries.delete(key)
        },
      }
    if (kind === "Cache")
      env[name] = {
        match: async (request) => entries.get(request.url)?.clone(),
        put: async (request, response) => {
          entries.set(request.url, response.clone())
        },
        delete: async (request) => entries.delete(request.url),
      }
  }
  return env
}
export function closeMemoryEnv(env) {
  for (const service of Object.values(env)) service?.close?.()
}
export function memoryLayer(bindings, options) {
  const acquire = Effect.acquireRelease(
    Effect.sync(() => memoryEnv(bindings, options)),
    (env) => Effect.sync(() => closeMemoryEnv(env)),
  )
  return Layer.unwrap(
    Effect.map(acquire, (env) => fromCloudflareEnv(bindings, env)),
  )
}
