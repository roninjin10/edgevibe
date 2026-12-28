import { test } from "node:test"
import assert from "node:assert/strict"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { worker } from "../src/worker.mjs"

test("HEAD preserves status and headers without a body on success or error", async () => {
  const route = (path, handle) => ({
    method: "HEAD",
    path,
    sections: [],
    raw: true,
    handle,
  })
  const app = worker([], [
    route("/ok", () =>
      Effect.succeed(new Response("ok", { headers: { "x-result": "ok" } })),
    ),
    route("/broken", () => Effect.die(new Error("broken"))),
  ], [])
  for (const [path, status] of [
    ["/ok", 200],
    ["/missing", 404],
    ["/%zz", 400],
    ["/broken", 500],
  ]) {
    const response = await app.fetch(
      new Request("http://edge.test" + path, { method: "HEAD" }),
      {},
    )
    assert.equal(response.status, status, path)
    assert.equal(response.body, null, path)
    if (status === 200) assert.equal(response.headers.get("x-result"), "ok")
    else assert.equal(response.headers.get("content-type"), "application/json")
  }
  const missing = await app.fetch(new Request("http://edge.test/missing"), {})
  assert.deepEqual(await missing.json(), { error: "Not found" })
})

test("HEAD cancels a discarded stream without waiting on its producer", async () => {
  let cancellations = 0
  const stream = new ReadableStream({
    cancel() {
      cancellations++
      return new Promise(() => {})
    },
  })
  const app = worker([], [{
    method: "HEAD",
    path: "/stream",
    sections: [],
    raw: true,
    handle: () => Effect.succeed(new Response(stream, { status: 206 })),
  }], [])
  const response = await app.fetch(
    new Request("http://edge.test/stream", { method: "HEAD" }),
    {},
  )
  assert.equal(response.status, 206)
  assert.equal(response.body, null)
  assert.equal(cancellations, 1)
})

test("PUT decodes route sections and maps typed failures to their status", async () => {
  const item = Schema.Struct({ name: Schema.String })
  const route = {
    method: "PUT",
    path: "/items/:id",
    sections: ["path", "query", "headers", "body"],
    endpoint: {
      params: Schema.Struct({ id: Schema.String }),
      query: Schema.Struct({ mode: Schema.String }),
      headers: Schema.Struct({ "x-owner": Schema.String }),
      payload: new Map([["application/json", { schemas: [item] }]]),
      success: [Schema.String],
    },
    status: 201,
    errors: [{ type: "Conflict", status: 409 }],
    handle: ({ id }, { mode }, headers, { name }) =>
      mode === "create"
        ? Effect.fail({ _tag: "Conflict", id })
        : Effect.succeed([id, mode, headers["x-owner"], name].join("/")),
  }
  const app = worker([], [route], [])
  async function put({
    query = "?mode=save+copy",
    owner = { "X-Owner": "sam" },
    media = "Application/JSON; charset=utf-8",
    body = '{"name":"book"}',
  } = {}) {
    const request = new Request("http://edge.test/items/a%20b" + query, {
      method: "PUT",
      headers: { "content-type": media, ...owner },
      body,
    })
    return app.fetch(request, {})
  }

  const saved = await put()
  assert.equal(saved.status, 201)
  assert.equal(await saved.json(), "a b/save copy/sam/book")
  const conflict = await put({ query: "?mode=create" })
  assert.equal(conflict.status, 409)
  assert.deepEqual(await conflict.json(), { _tag: "Conflict", id: "a b" })

  for (const input of [{ query: "" }, { owner: {} }, { body: "{" }, { body: "{}" }]) {
    const response = await put(input)
    assert.equal(response.status, 400, JSON.stringify(input))
    assert.deepEqual(await response.json(), { error: "Invalid request" })
  }
  const unsupported = await put({ media: "text/plain" })
  assert.equal(unsupported.status, 415)
  assert.deepEqual(await unsupported.json(), { error: "Unsupported media type" })
})

test("scheduled dispatch runs only the matching cron", async () => {
  const calls = []
  const cron = (schedule) => ({
    schedule,
    handle: () => Effect.sync(() => calls.push(schedule)),
  })
  const app = worker([], [], [cron("0 * * * *"), cron("0 0 * * *")])
  await app.scheduled({ cron: "0 0 * * *" }, {})
  assert.deepEqual(calls, ["0 0 * * *"])
})
