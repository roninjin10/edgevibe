import { test } from "node:test"
import assert from "node:assert/strict"
import * as Effect from "effect/Effect"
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
