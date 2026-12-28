import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { fromCloudflareEnv } from "./bindings.mjs"

const hex = (bytes) =>
  Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")
const encoder = new TextEncoder()
export const sha256 = (bytes) =>
  Effect.promise(async () => hex(await crypto.subtle.digest("SHA-256", bytes)))
const hmacKey = (secret, op) =>
  crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [op],
  )
export const signMetadata = (secret, text) =>
  Effect.promise(async () =>
    hex(
      await crypto.subtle.sign(
        "HMAC",
        await hmacKey(secret, "sign"),
        encoder.encode(text),
      ),
    ),
  )
export const verifyMetadata = (secret, text, signature) =>
  Effect.promise(async () => {
    if (!/^[a-f0-9]{64}$/.test(signature)) return false
    const bytes = Uint8Array.from(signature.match(/../g), (h) =>
      parseInt(h, 16),
    )
    return crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret, "verify"),
      bytes,
      encoder.encode(text),
    )
  })
export const streamResponse = (body, headers) =>
  Effect.sync(() => new Response(body, { headers }))
export const redirect = (url) =>
  Effect.sync(
    () => new Response(null, { status: 302, headers: { location: url } }),
  )

// Stop after the application limit even for chunked bodies without Content-Length.
export const readBytes = (request, limit) =>
  Effect.promise(async () => {
    if (Number(request.headers.get("content-length")) > limit) return null
    const reader = request.body?.getReader()
    if (!reader) return new Uint8Array()
    let size = 0
    const parts = []
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > limit) {
          await reader.cancel()
          return null
        }
        parts.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const result = new Uint8Array(size)
    let offset = 0
    for (const part of parts) {
      result.set(part, offset)
      offset += part.length
    }
    return result
  })

function routeMatcher(route) {
  const parts = route.path.split("/")
  return {
    ...route,
    parts,
    staticCount: parts.filter((p) => !p.startsWith(":")).length,
  }
}
function match(parts, segments) {
  if (parts.length !== segments.length) return
  const params = Object.create(null)
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(":")) params[parts[i].slice(1)] = segments[i]
    else if (parts[i] !== segments[i]) return
  }
  return params
}
const json = (value, status) => Response.json(value, { status })

function internalError(event) {
  if (event) event.outcome = "unhandled"
  return json({ error: "Internal server error" }, 500)
}

// Observers are best effort. Never wait on delivery or replace a handler failure.
async function notify(observe, event) {
  try {
    await observe(event)
  } catch {}
}

export function worker(bindings, routes, crons, application, observe) {
  const table = routes
    .map(routeMatcher)
    .sort((a, b) => b.staticCount - a.staticCount)

  async function dispatch(request, env, event) {
    const url = new URL(request.url)
    let segments
    try {
      segments = url.pathname.split("/").map(decodeURIComponent)
    } catch {
      return json({ error: "Invalid URL encoding" }, 400)
    }
    for (const route of table) {
      if (route.method !== request.method) continue
      const path = match(route.parts, segments)
      if (!path) continue
      if (event) event.route = route.method + " " + route.path
      const endpoint = route.endpoint
      const args = []
      try {
        for (const section of route.sections) {
          let value, schema
          if (section === "path") {
            value = path
            schema = endpoint.params
          }
          if (section === "headers") {
            value = Object.fromEntries(request.headers)
            schema = endpoint.headers
          }
          if (section === "query") {
            value = Object.fromEntries(url.searchParams)
            schema = endpoint.query
          }
          if (section === "body") {
            const media = request.headers
              .get("content-type")
              ?.split(";")[0]
              .trim()
              .toLowerCase()
            const payload = endpoint.payload.get(media)
            if (!payload)
              return json({ error: "Unsupported media type" }, 415)
            value = await request.json()
            schema = payload.schemas[0]
          }
          args.push(Schema.decodeUnknownSync(schema)(value))
        }
      } catch {
        return json({ error: "Invalid request" }, 400)
      }
      const handled = Effect.match(route.handle(...args, request), {
        onSuccess: (value) => {
          if (route.raw) return value
          if (route.empty || [204, 205, 304].includes(route.status))
            return new Response(null, { status: route.status })
          const schema = [...endpoint.success][0]
          return json(Schema.encodeSync(schema)(value), route.status)
        },
        onFailure: (error) => {
          const entry = route.errors.find((e) => e.type === error._tag)
          if (!entry) return internalError(event)
          return json(error, entry.status)
        },
      })
      return Effect.runPromise(
        Effect.provide(handled, fromCloudflareEnv(bindings, env)),
        { signal: request.signal },
      )
    }
    return json({ error: "Not found" }, 404)
  }

  return {
    application,
    bindings,
    fromCloudflareEnv: (env) => fromCloudflareEnv(bindings, env),
    withObserver: (callback) =>
      worker(bindings, routes, crons, application, callback),
    async fetch(request, env) {
      const start = observe && performance.now()
      const event = observe && {
        type: "fetch",
        route: "unmatched",
        outcome: "declared",
      }
      let response
      try {
        response = await dispatch(request, env, event)
      } catch {
        response = internalError(event)
      }
      if (event) {
        if (request.signal?.aborted) event.outcome = "aborted"
        event.status = response.status
        event.elapsedMs = performance.now() - start
        void notify(observe, event)
      }
      if (request.method !== "HEAD") return response
      // A streaming producer may take arbitrarily long to finish cleanup.
      // The headers are ready even if the stream is already locked or errored.
      void response.body?.cancel().catch(() => {})
      return new Response(null, response)
    },
    async scheduled(controller, env) {
      const matching = crons.filter((cron) => cron.schedule === controller.cron)
      const start = observe && performance.now()
      let outcome = "unhandled"
      try {
        const layer = fromCloudflareEnv(bindings, env)
        for (const cron of matching)
          await Effect.runPromise(Effect.provide(cron.handle(), layer))
        outcome = "success"
      } finally {
        if (observe && matching.length)
          void notify(observe, {
            type: "cron",
            schedule: matching[0].schedule,
            outcome,
            elapsedMs: performance.now() - start,
          })
      }
    },
  }
}
