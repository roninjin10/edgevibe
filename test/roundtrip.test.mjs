import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { convertV4MiniflareOptions, Miniflare } from "miniflare"
import { ddlPath } from "./contract.mjs"

const seed = Number(process.env.EDGEVIBE_SEED ?? 0x5eed) >>> 0
const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
const urlParts = ["a", "'", '"', "%2F", "%20", "?", "&x=1", "#", ";", "+", "//", "$1", "--"]
const hour = 3_600_000

// Mulberry32: every generated choice depends only on the seed.
let state = seed
function random(n) {
  state = (state + 0x6d2b79f5) | 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) % n
}
const pick = (items) => items[random(items.length)]
const times = (n, make) => Array.from({ length: n }, (_, i) => make(i))
const makeId = (length) => times(length, () => pick(alphabet)).join("")
const makeUrl = () =>
  pick(["http", "https"]) + "://example.org/" +
  times(1 + random(8), () => pick(urlParts)).join("")
const swapCase = (id) =>
  id.replace(/[a-z]/gi, (c) => (c < "a" ? c.toLowerCase() : c.toUpperCase()))
// Any character may be percent-encoded without changing which link is addressed.
const spell = (id) =>
  id.replace(/./g, (c) => (random(3) ? c : "%" + c.charCodeAt(0).toString(16)))

test("generated shortlink histories agree with a model across D1, KV and cron", async () => {
  const model = new Map()
  let step = "setup"
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      scriptPath: fileURLToPath(
        new URL("../dist/shortlinks/worker.js", import.meta.url),
      ),
      compatibilityDate: "2026-10-01",
      d1Databases: ["ANALYTICS"],
      kvNamespaces: ["LINKS"],
      cf: false, // Do not download request metadata.
    }),
  )
  try {
    const db = await mf.getD1Database("ANALYTICS")
    const kv = await mf.getKVNamespace("LINKS")
    const service = await mf.getWorker()
    for (const sql of readFileSync(ddlPath, "utf8").split(";"))
      if (sql.trim()) await db.prepare(sql).run()

    const get = (path) =>
      mf.dispatchFetch("http://edge.test" + path, { redirect: "manual" })
    const post = (link) =>
      mf.dispatchFetch("http://edge.test/links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(link),
      })
    async function expectJSON(response, status, value) {
      assert.equal(response.status, status)
      assert.deepEqual(await response.json(), value)
    }
    const expectClicks = async (id, clicks) =>
      expectJSON(await get("/stats/" + spell(id)), 200, { clicks })
    function unusedId() {
      let id
      do {
        id = model.size && random(2)
          ? swapCase(pick([...model.keys()]))
          : makeId(pick([1, 2, 17, 63, 64]))
      } while (model.has(id))
      return id
    }
    async function follow(id) {
      const link = model.get(id)
      const paths = times(1 + random(4), () => "/s/" + spell(id))
      for (const response of await Promise.all(paths.map(get))) {
        assert.equal(response.status, 302)
        assert.equal(response.headers.get("location"), link.url)
      }
      link.clicks += paths.length
      assert.equal(await kv.get(id), link.url)
      await expectClicks(id, link.clicks)
    }

    const operations = {
      async race(id = unusedId()) {
        const links = times(1 + random(4), (i) => ({ id, url: makeUrl() + i }))
        const results = await Promise.all(
          links.map(async (link) => {
            const response = await post(link)
            if (response.status === 201) {
              await expectJSON(response, 201, link)
              return link
            }
            await expectJSON(response, 409, { _tag: "Conflict", id })
          }),
        )
        const winners = results.filter(Boolean)
        assert.equal(winners.length, 1, "exactly one create must win")
        model.set(id, { url: winners[0].url, clicks: 0 })
        assert.equal(await kv.get(id), winners[0].url)
      },
      async duplicate(id = pick([...model.keys()])) {
        await expectJSON(await post({ id, url: makeUrl() }), 409, {
          _tag: "Conflict",
          id,
        })
        await follow(id)
      },
      async evicted(id = pick([...model.keys()])) {
        await kv.delete(id)
        await follow(id)
      },
      async missing(id = unusedId()) {
        for (const path of ["/s/", "/stats/"])
          await expectJSON(await get(path + spell(id)), 404, {
            _tag: "Missing",
            id,
          })
        assert.equal(await kv.get(id), null, "a miss must not be cached")
      },
      async rejected(id = pick([makeId(65), "", makeId(3) + "\n", "caf\u00e9"])) {
        const response = await post({ id, url: makeUrl() })
        assert.equal(response.status, 400)
        assert.equal((await response.json())._tag, "InvalidLink")
      },
      async cleanup(id = pick([...model.keys()])) {
        const link = model.get(id)
        const fresh = times(1 + random(3), () => random(23 * hour))
        const stale = times(1 + random(3), () => 25 * hour + random(99 * hour))
        const insert = db.prepare("INSERT INTO clicks (link, stamp) VALUES (?, ?)")
        const now = Date.now()
        await db.batch([...fresh, ...stale].map((age) => insert.bind(id, now - age)))
        link.clicks += fresh.length
        // An unrelated schedule keeps everything; cleanup drops only stale clicks.
        for (const [cron, extra] of [["0 0 1 1 *", stale.length], ["*/5 * * * *", 0]]) {
          assert.equal((await service.scheduled({ cron })).outcome, "ok")
          await expectClicks(id, link.clicks + extra)
        }
      },
    }

    // Every operation runs six times; the seed decides order and data.
    const pending = Object.keys(operations).flatMap((name) => Array(6).fill(name))
    for (let n = 1, name = "race"; name; n++) {
      step = "step " + n + " (" + name + ")"
      await operations[name]()
      name = pending.splice(random(pending.length || 1), 1)[0]
    }

    step = "final state"
    const { results } = await db.prepare("SELECT id, url FROM links").all()
    assert.deepEqual(
      new Map(results.map(({ id, url }) => [id, url])),
      new Map([...model].map(([id, { url }]) => [id, url])),
    )
    for (const [id, { clicks }] of model) await expectClicks(id, clicks)
  } catch (cause) {
    throw new Error(
      "Failed at " + step + ". Replay: npm run build && EDGEVIBE_SEED=" + seed +
        " node --test test/roundtrip.test.mjs\nModel: " + JSON.stringify([...model]),
      { cause },
    )
  } finally {
    await mf.dispose()
  }
})
