import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { compile } from "../src/build.mjs"

test("void routes return an empty success response", async () => {
  const temp = mkdtempSync(resolve("dist/void-test-"))
  try {
    await compile("test/fixtures/void-result.edge", temp)
    const { default: app } = await import(
      pathToFileURL(resolve(temp, "worker.js"))
    )
    const { memoryEnv } = await import(
      pathToFileURL(resolve(temp, "memory.mjs"))
    )
    const env = memoryEnv()
    for (const [name, status] of [
      ["default", 200],
      ["no-content", 204],
    ]) {
      await env.LOOKUP.put(name, "value")
      const response = await app.fetch(
        new Request("http://void.test/" + name, { method: "DELETE" }),
        env,
      )
      assert.equal(response.status, status)
      assert.equal(await response.text(), "")
      assert.equal(await env.LOOKUP.get(name), null)
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

