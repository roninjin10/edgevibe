import assert from "node:assert/strict"
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { createHash } from "node:crypto"
import { contract, ddlPath, secret } from "./contract.mjs"
import { serve } from "../src/node.mjs"

function readFileVersion(pkg) {
  return JSON.parse(
    readFileSync(new URL(import.meta.resolve(pkg + "/package.json")), "utf8"),
  ).version
}
const mode = process.argv[2]
const names = ["shortlinks", "asset-vault"],
  ddl = readFileSync(ddlPath, "utf8")
if (!["memory", "node", "bun", "workerd"].includes(mode))
  throw new Error("Expected memory, node, bun or workerd")
const measurements = {
  runtime: mode,
  engine:
    mode === "workerd"
      ? readFileVersion("workerd")
      : (globalThis.Bun?.version ?? process.version),
  bundles: {},
  timingMs: {},
}
const cleanups = [],
  clients = [],
  envs = [],
  handlers = []
const ms = (t) => Math.round((performance.now() - t) * 1000) / 1000
const read = (path) => JSON.parse(readFileSync(path, "utf8"))
try {
  for (const name of names) {
    const dir = resolve("dist", name),
      file = resolve(dir, "worker.js")
    const { bindings, worker, size } = read(resolve(dir, "manifest.json"))
    assert.equal(
      createHash("sha256").update(readFileSync(file)).digest("hex"),
      size.sha256,
    )
    measurements.bundles[name] = size
    if (mode === "workerd") {
      const { convertV4MiniflareOptions, Miniflare } = await import("miniflare")
      const byKind = (kind) =>
        bindings.filter((b) => b.kind === kind).map((b) => b.name)
      const start = performance.now()
      const mf = new Miniflare(convertV4MiniflareOptions({
        modules: true,
        scriptPath: file,
        compatibilityDate: worker.compatibilityDate,
        kvNamespaces: byKind("KV"),
        r2Buckets: byKind("R2"),
        d1Databases: byKind("D1"),
        bindings: { SIGNING_KEY: secret },
      }))
      cleanups.push(() => mf.dispose())
      await mf.ready
      measurements.timingMs[name + "RuntimeReady"] = ms(start)
      const first = performance.now()
      const cold = await mf.dispatchFetch("http://edge.test/_cold")
      assert.equal(cold.status, 404)
      await cold.arrayBuffer()
      measurements.timingMs[name + "FirstDispatch"] = ms(first)
      measurements.timingMs[name + "LaunchToFirstResponse"] = ms(start)
      if (name === "shortlinks")
        await (await mf.getD1Database("ANALYTICS")).exec(ddl.trim())
      // dispatchFetch accepts the Miniflare Request class or URL + RequestInit.
      clients.push((req) =>
        mf.dispatchFetch(req.url, {
          method: req.method,
          headers: Array.from(req.headers),
          body: req.body,
          duplex: "half",
          redirect: "manual",
        }),
      )
      envs.push(mf)
    } else {
      const { default: worker } = await import(pathToFileURL(file))
      const { memoryEnv, closeMemoryEnv } = await import(
        pathToFileURL(resolve(dir, "memory.mjs"))
      )
      const env = memoryEnv({
        vars: { SIGNING_KEY: secret },
        ddl: { ANALYTICS: ddl },
      })
      cleanups.push(() => closeMemoryEnv(env))
      if (name === "shortlinks") {
        // Exercise both SQLite drivers, including raw() followed by all().
        for (const sql of [
          'SELECT ? AS "2", ? AS "1"',
          'SELECT ? AS "same", ? AS "same"',
        ]) {
          const statement = env.ANALYTICS.prepare(sql).bind(10, 20)
          assert.deepEqual(await statement.raw(), [[10, 20]])
          const { results } = await statement.all()
          assert.equal(Array.isArray(results[0]), false)
        }
      }
      envs.push(env)
      handlers.push(worker)
      if (mode === "memory") clients.push((req) => worker.fetch(req, env))
      else {
        const server = await serve(worker, env)
        cleanups.push(() => server.close())
        clients.push((req) =>
          fetch(
            server.url + new URL(req.url).pathname + new URL(req.url).search,
            {
              method: req.method,
              headers: req.headers,
              body: req.body,
              duplex: "half",
              redirect: "manual",
            },
          ),
        )
      }
    }
  }
  // Initialize Fetch classes before measuring the in-process application.
  new Response(null)
  new Request("http://edge.test")
  const start = performance.now()
  const { requests, digest } = await contract(...clients)
  measurements.timingMs.contract = ms(start)
  measurements.requests = requests
  const d1 =
    mode === "workerd"
      ? await envs[0].getD1Database("ANALYTICS")
      : envs[0].ANALYTICS
  await d1
    .prepare("INSERT INTO clicks (link,stamp) VALUES (?,?)")
    .bind("manual", 0)
    .run()
  if (mode === "workerd")
    await (await envs[0].getWorker()).scheduled({ cron: "*/5 * * * *" })
  else await handlers[0].scheduled({ cron: "*/5 * * * *" }, envs[0])
  const result = await d1.prepare("SELECT COUNT(*) AS n FROM clicks").all()
  assert.equal(result.results[0].n, 1)
  const meta =
    mode === "workerd"
      ? await envs[1].getKVNamespace("METADATA")
      : envs[1].METADATA
  await meta.put(digest, "7." + "0".repeat(64))
  const tampered = await clients[1](
    new Request("http://edge.test/assets/" + digest),
  )
  assert.equal(tampered.status, 404)
  const samples = []
  for (let i = 0; i < 25; i++) {
    const t = performance.now(),
      res = await clients[0](new Request("http://edge.test/stats/manual"))
    assert.deepEqual(await res.json(), { clicks: 1 })
    samples.push(ms(t))
  }
  samples.sort((a, b) => a - b)
  measurements.timingMs.statsP50 = samples[12]
  measurements.timingMs.statsP95 = samples[23]
  if (mode === "memory") {
    const adapters = await Promise.all(
      names.map(
        (name) => import(pathToFileURL(resolve("dist", name, "memory.mjs"))),
      ),
    )
    const times = []
    for (let i = 0; i < 7; i++) {
      const fresh = adapters.map((adapter) =>
        adapter.memoryEnv({
          vars: { SIGNING_KEY: secret },
          ddl: { ANALYTICS: ddl },
        }),
      )
      try {
        const clients = handlers.map(
          (handler, index) => (request) => handler.fetch(request, fresh[index]),
        )
        const t = performance.now()
        await contract(...clients)
        times.push(ms(t))
      } finally {
        adapters.forEach((adapter, index) =>
          adapter.closeMemoryEnv(fresh[index]),
        )
      }
    }
    measurements.freshMemoryContractMs = times
    measurements.timingMs.freshMemoryContractMedian = [...times].sort(
      (a, b) => a - b,
    )[3]
  }
  console.log(JSON.stringify(measurements, null, 2))
  mkdirSync("dist/evidence", { recursive: true })
  writeFileSync(
    "dist/evidence/" + mode + ".json",
    JSON.stringify(measurements, null, 2) + "\n",
  )
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup()
}
