import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { get } from "node:http"
import { text } from "node:stream/consumers"
import { serve } from "../src/node.mjs"

const worker = {
  fetch: async (request) => new Response(new URL(request.url).pathname),
}

test("serve preserves a request path that starts with two slashes", async () => {
  const server = await serve(worker, {})
  try {
    const [response] = await once(
      get({
        hostname: "127.0.0.1",
        port: new URL(server.url).port,
        path: "//foo/hello/a",
        agent: false,
      }),
      "response",
    )
    assert.equal(await text(response), "//foo/hello/a")
  } finally {
    await server.close()
  }
})

test("serve returns a usable URL for an IPv6 host", async (t) => {
  let server
  try {
    server = await serve(worker, {}, { hostname: "::1" })
  } catch (error) {
    if (!["EADDRNOTAVAIL", "EAFNOSUPPORT"].includes(error.code)) throw error
    t.skip("IPv6 loopback is unavailable")
    return
  }
  try {
    assert.equal(new URL(server.url).hostname, "[::1]")
    const response = await fetch(server.url + "/hello")
    assert.equal(await response.text(), "/hello")
  } finally {
    await server.close()
  }
})
