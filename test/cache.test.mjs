import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { convertV4MiniflareOptions, Miniflare } from "miniflare"
import { compile } from "../src/build.mjs"

test("compiled Cache service, header and query codecs run against Workers Cache API", async () => {
  const temp = mkdtempSync(resolve("dist/cache-test-"))
  let mf
  try {
    await compile("test/fixtures/cache.edge", temp)
    const { default: app } = await import(
      pathToFileURL(resolve(temp, "worker.js"))
    )
    const { memoryEnv } = await import(
      pathToFileURL(resolve(temp, "memory.mjs"))
    )
    const env = memoryEnv()
    mf = new Miniflare(convertV4MiniflareOptions({
      modules: true,
      scriptPath: resolve(temp, "worker.js"),
      compatibilityDate: "2026-10-01",
    }))
    const url = "http://cache.test/greeting?name=Alex"
    for (const get of [
      (headers) => app.fetch(new Request(url, { headers }), env),
      (headers) => mf.dispatchFetch(url, { headers }),
    ]) {
      const first = await get({ seed: "first" }),
        second = await get({ seed: "second" })
      assert.equal(first.status, 200)
      assert.equal(await first.json(), "Alex:first")
      assert.equal(await second.json(), "Alex:first")
      assert.equal(await (await get({ seed: "evict" })).json(), "removed")
      assert.equal(await (await get({ seed: "third" })).json(), "Alex:third")
    }
    // Each environment still owns a separate default cache.
    const fresh = await app.fetch(
      new Request(url, { headers: { seed: "fresh" } }),
      memoryEnv(),
    )
    assert.equal(await fresh.json(), "Alex:fresh")
    const empty = "http://cache.test/greeting?name="
    for (const get of [
      () => app.fetch(new Request(empty, { headers: { seed: "empty" } }), env),
      () => mf.dispatchFetch(empty, { headers: { seed: "empty" } }),
    ]) {
      const response = await get()
      assert.equal(response.status, 200)
      assert.equal(await response.json(), ":empty")
    }
  } finally {
    await mf?.dispose()
    rmSync(temp, { recursive: true, force: true })
  }
})
