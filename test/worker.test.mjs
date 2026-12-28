import { test } from "node:test"
import assert from "node:assert/strict"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { worker } from "../src/worker.mjs"

function withoutTiming({ elapsedMs, ...event }) {
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs >= 0)
  return event
}

test("HEAD preserves status and headers without a body on success or error", async () => {
  const route = (path, handle) => ({
    method: "HEAD",
    path,
    sections: [],
    raw: true,
    handle,
  })
  const events = []
  const app = worker([], [
    route("/ok", () =>
      Effect.succeed(new Response("ok", { headers: { "x-result": "ok" } })),
    ),
    route("/broken", () => Effect.die(new Error("broken"))),
  ], []).withObserver((event) => events.push(event))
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
    assert.deepEqual(withoutTiming(events.shift()), {
      type: "fetch",
      route: status === 200 || status === 500 ? "HEAD " + path : "unmatched",
      outcome: status === 500 ? "unhandled" : "declared",
      status,
    })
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

test("observers distinguish declared 500s from failures without exposing request or error data", async () => {
  const secret = "private-sentinel"
  const events = []
  const route = {
    method: "POST",
    path: "/items/:id",
    sections: [],
    errors: [{ type: "Expected", status: 500 }],
    handle: (request) => {
      const tag = request.headers.get("x-tag")
      if (tag === "throw") throw new Error(secret)
      return Effect.fail({ _tag: tag, detail: secret })
    },
  }
  const base = worker([], [route], [])
  const app = base.withObserver((event) => events.push(event))
  const send = (host, tag, path = "/items/") =>
    host.fetch(new Request("https://edge.test" + path + secret + "?q=" + secret, {
      method: "POST",
      headers: { "x-tag": tag, "x-owner": secret },
      body: secret,
    }), {})
  await send(base, "Expected")
  assert.equal(events.length, 0)
  for (const tag of ["Expected", secret, "throw"]) {
    const response = await send(app, tag)
    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), tag === "Expected"
      ? { _tag: tag, detail: secret }
      : { error: "Internal server error" })
  }
  await send(app, secret, "/missing/")
  assert.ok(!JSON.stringify(events).includes(secret))
  const expected = { type: "fetch", route: "POST /items/:id", status: 500 }
  assert.deepEqual(events.map(withoutTiming), [
    { ...expected, outcome: "declared" },
    { ...expected, outcome: "unhandled" },
    { ...expected, outcome: "unhandled" },
    { type: "fetch", route: "unmatched", status: 404, outcome: "declared" },
  ])
})

test("cancellation before headers is reported separately from defects", { timeout: 5000 }, async () => {
  const started = Promise.withResolvers()
  const controller = new AbortController()
  const events = []
  const app = worker([], [{
    method: "GET",
    path: "/wait",
    sections: [],
    handle: () => Effect.suspend(() => {
      started.resolve()
      return Effect.never
    }),
  }], []).withObserver((event) => events.push(event))
  const pending = app.fetch(new Request("http://edge.test/wait", {
    signal: controller.signal,
  }), {})
  await started.promise
  controller.abort()
  const response = await pending
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { error: "Internal server error" })
  assert.deepEqual(events.map(withoutTiming), [
    { type: "fetch", route: "GET /wait", outcome: "aborted", status: 500 },
  ])
})

test("observer errors cannot replace a stream or a scheduled failure", async () => {
  const failure = new Error("private-sentinel")
  const schedule = "0 * * * *"
  const response = new Response("stream", { headers: { "x-private": failure.message } })
  const base = worker([], [{
    method: "GET",
    path: "/stream",
    sections: [],
    raw: true,
    handle: () => Effect.succeed(response),
  }], [
    { schedule, handle: () => Effect.succeed(undefined) },
    { schedule: "* * * * *", handle: () => { throw failure } },
    { schedule: "0 0 * * *", handle: () => Effect.die(failure) },
  ])
  for (const fail of [
    () => { throw new Error("observer failed") },
    () => Promise.reject(new Error("observer rejected")),
    () => new Promise(() => {}),
  ]) {
    const events = []
    const app = base.withObserver((event) => {
      events.push(event)
      return fail()
    })
    assert.equal(await app.fetch(new Request("http://edge.test/stream"), {}), response)
    assert.equal(response.body.locked, false)
    await app.scheduled({ cron: failure.message }, {})
    await app.scheduled({ cron: schedule }, {})
    await assert.rejects(app.scheduled({ cron: "* * * * *" }, {}), (e) => e === failure)
    await assert.rejects(app.scheduled({ cron: "0 0 * * *" }, {}), /private-sentinel/)
    assert.deepEqual(events.map(withoutTiming), [
      { type: "fetch", route: "GET /stream", status: 200, outcome: "declared" },
      { type: "cron", schedule, outcome: "success" },
      { type: "cron", schedule: "* * * * *", outcome: "unhandled" },
      { type: "cron", schedule: "0 0 * * *", outcome: "unhandled" },
    ])
  }
  assert.equal(await response.text(), "stream")
})
