import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

export const kv = (store) => ({
  get: (key) => Effect.promise(() => store.get(key)),
  put: (key, value) => Effect.promise(() => store.put(key, value)),
  delete: (key) => Effect.promise(() => store.delete(key)),
})
export const r2 = (bucket) => ({
  get: (key) => Effect.promise(() => bucket.get(key)),
  put: (key, value) =>
    Effect.asVoid(Effect.promise(() => bucket.put(key, value))),
  delete: (key) => Effect.promise(() => bucket.delete(key)),
})
export function variable(value) {
  if (typeof value !== "string")
    throw new TypeError("Expected a string environment binding")
  return { value }
}
export const cache = (store) => ({
  match: (request) => Effect.promise(() => store.match(request)),
  put: (request, response) =>
    Effect.promise(() => store.put(request, response)),
  delete: (request) => Effect.promise(() => store.delete(request)),
})

// Read bindings per invocation. A Worker env can change across requests.
export function fromCloudflareEnv(bindings, env) {
  return bindings.reduce((layer, { name, tag, adapt, kind }) => {
    const value =
      kind === "Cache" ? (env[name] ?? globalThis.caches?.default) : env[name]
    if (value == null)
      throw new TypeError("Missing " + kind + " binding " + name)
    return Layer.merge(layer, Layer.succeed(tag, adapt(value)))
  }, Layer.empty)
}
