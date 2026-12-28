import assert from "node:assert/strict"
import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { Context, Effect } from "effect"
import shortlinks from "../dist/shortlinks/worker.js"
import {
  memoryEnv,
  memoryLayer,
  closeMemoryEnv,
} from "../dist/shortlinks/memory.mjs"
import { cache } from "../src/bindings.mjs"
import { memoryEnv as makeEnv, memoryLayer as makeLayer } from "../src/memory.mjs"

test("failed D1 initialization releases all acquired databases exactly once", (t) => {
  const close = t.mock.method(DatabaseSync.prototype, "close")
  const bindings = [
    { kind: "D1", name: "FIRST" },
    { kind: "D1", name: "SECOND" },
  ]
  assert.throws(
    () => makeEnv(bindings, { ddl: { SECOND: "CREATE TABLE" } }),
    /incomplete input/,
  )
  const closed = close.mock.calls.map((call) => call.this)
  assert.equal(closed.length, 2)
  assert.equal(new Set(closed).size, 2)
  assert.ok(closed.every((db) => !db.isOpen))
})

test("scoped credential-free Effect layer supplies the compiled Vibe service", async () => {
  const { LINKS } = shortlinks.application
  const program = Effect.gen(function* () {
    const kv = yield* LINKS
    yield* kv.put("a", "hello")
    return yield* kv.get("a")
  })
  assert.equal(
    await Effect.runPromise(Effect.provide(program, memoryLayer())),
    "hello",
  )
  assert.equal(
    await Effect.runPromise(
      Effect.provide(
        Effect.flatMap(LINKS, (s) => s.get("a")),
        memoryLayer(),
      ),
    ),
    null,
  )
})

test("a bound environment layer keeps state between invocations", async () => {
  const env = memoryEnv()
  try {
    const { LINKS } = shortlinks.application
    const provide = (program) =>
      Effect.runPromise(
        Effect.provide(program, shortlinks.fromCloudflareEnv(env)),
      )
    await provide(Effect.flatMap(LINKS, (kv) => kv.put("k", "persisted")))
    assert.equal(
      await provide(Effect.flatMap(LINKS, (kv) => kv.get("k"))),
      "persisted",
    )
  } finally {
    closeMemoryEnv(env)
  }
})

test("Cache layer stores independent readable responses and evicts entries", async () => {
  const tag = Context.Service("test/Cache"),
    bindings = [{ name: "CACHE", kind: "Cache", tag, adapt: cache }]
  const key = new Request("http://example.test/object")
  await Effect.runPromise(
    Effect.provide(
      Effect.gen(function* () {
        const store = yield* tag
        assert.equal(yield* store.match(key), undefined)
        yield* store.put(key, new Response("hello"))
        const first = yield* store.match(key),
          second = yield* store.match(key)
        assert.equal(yield* Effect.promise(() => first.text()), "hello")
        assert.equal(yield* Effect.promise(() => second.text()), "hello")
        assert.equal(yield* store.delete(key), true)
        assert.equal(yield* store.match(key), undefined)
      }),
      makeLayer(bindings),
    ),
  )
})
