import assert from "node:assert/strict"
import { createHash } from "node:crypto"

export const secret = "local-contract-key"
export const ddlPath = new URL(
  "../examples/migrations/0001_shortlinks.sql",
  import.meta.url,
)
const body = (method, value) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(value),
})
async function expectJSON(response, status, value) {
  assert.equal(response.status, status)
  assert.match(response.headers.get("content-type"), /^application\/json/)
  assert.deepEqual(await response.json(), value)
}

// Every backend receives the same requests and assertions, including actual
// binary bytes, response headers, typed failures and persistent state changes.
export async function contract(short, vault) {
  let requests = 0
  function call(client, path, options = {}) {
    requests++
    return client(new Request("http://edge.test" + path, options))
  }
  const link = { id: "manual", url: "https://example.org/guide" }
  await expectJSON(await call(short, "/s/missing"), 404, {
    _tag: "Missing",
    id: "missing",
  })
  // Split on literal slashes, then decode each parameter exactly once.
  for (const [encoded, id] of [["a%2Fb", "a/b"], ["a%252Fb", "a%2Fb"]]) {
    await expectJSON(await call(short, "/s/" + encoded), 404, {
      _tag: "Missing",
      id,
    })
  }
  await expectJSON(await call(short, "/s/%ZZ"), 400, {
    error: "Invalid URL encoding",
  })
  await expectJSON(await call(short, "/links", body("POST", link)), 201, link)
  await expectJSON(
    await call(
      short,
      "/links",
      {
        ...body("POST", { ...link, url: "https://example.org/other" }),
        headers: { "content-type": "Application/JSON; charset=utf-8" },
      },
    ),
    409,
    { _tag: "Conflict", id: link.id },
  )
  const response = await call(short, "/s/manual")
  assert.equal(response.status, 302)
  assert.equal(response.headers.get("location"), link.url)
  await expectJSON(await call(short, "/stats/manual"), 200, { clicks: 1 })
  await expectJSON(await call(short, "/links", body("POST", { id: 1 })), 400, {
    error: "Invalid request",
  })
  await expectJSON(
    await call(
      short,
      "/links",
      body("POST", { id: "x", url: "file:///tmp/guide" }),
    ),
    400,
    { _tag: "InvalidLink", reason: "Expected an HTTP(S) URL and a short ID" },
  )
  await expectJSON(await call(short, "/unused"), 404, { error: "Not found" })

  const bytes = new Uint8Array([0, 255, 13, 10, 72, 128, 240])
  const digest = createHash("sha256").update(bytes).digest("hex")
  const item = { digest, size: bytes.byteLength }
  await expectJSON(
    await call(vault, "/assets", { method: "POST", body: bytes }),
    201,
    item,
  )
  const downloaded = await call(vault, "/assets/" + digest)
  assert.equal(downloaded.status, 200)
  assert.equal(
    downloaded.headers.get("content-type"),
    "application/octet-stream",
  )
  assert.equal(downloaded.headers.get("etag"), '"' + digest + '"')
  assert.equal(
    downloaded.headers.get("content-length"),
    String(bytes.byteLength),
  )
  assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), bytes)
  await expectJSON(await call(vault, "/assets/unknown"), 404, {
    _tag: "MissingAsset",
    digest: "unknown",
  })
  await expectJSON(
    await call(vault, "/assets", {
      method: "POST",
      body: new Uint8Array(65537),
    }),
    413,
    { _tag: "TooLarge", limit: 65536 },
  )
  return { requests, digest }
}
