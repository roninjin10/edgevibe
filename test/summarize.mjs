import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
const records = ["memory", "node", "bun", "workerd"].map((name) =>
  JSON.parse(readFileSync("dist/evidence/" + name + ".json", "utf8")),
)
const [memory, , , workerd] = records
for (const record of records) {
  assert.deepEqual(
    record.bundles,
    memory.bundles,
    "Every runtime must use the same Worker bytes",
  )
  assert.equal(record.requests, memory.requests)
}
const workerInfo = JSON.parse(
  readFileSync("node_modules/miniflare/package.json", "utf8"),
)
const lines = [
  "# Portability measurements",
  "",
  "Each runner verified the SHA-256 of each Worker before executing the shared HTTP contract. A second set of assertions dispatched the cleanup cron and rejected tampered asset metadata. The workerd runner used Miniflare " +
    workerInfo.version +
    " with real local KV, R2 and D1 bindings.",
  "",
  "| Worker | Raw bytes | Gzip bytes | SHA-256 |",
  "| --- | ---: | ---: | --- |",
  ...Object.entries(memory.bundles).map(
    ([name, b]) =>
      "| " +
      name +
      " | " +
      b.rawBytes +
      " | " +
      b.gzipBytes +
      " | " +
      b.sha256 +
      " |",
  ),
  "",
  "| Runtime | Engine | " +
    memory.requests +
    " requests (ms) | Warm p50 (ms) | Warm p95 (ms) |",
  "| --- | --- | ---: | ---: | ---: |",
  ...records.map(
    (r) =>
      "| [" +
      r.runtime +
      "](" +
      r.runtime +
      ".json) | " +
      r.engine +
      " | " +
      r.timingMs.contract +
      " | " +
      r.timingMs.statsP50 +
      " | " +
      r.timingMs.statsP95 +
      " |",
  ),
  "",
  "| workerd timing (ms) | Miniflare ready | First dispatch after ready | Launch through first response |",
  "| --- | ---: | ---: | ---: |",
  ...Object.keys(memory.bundles).map(
    (n) =>
      "| " +
      n +
      " | " +
      ["RuntimeReady", "FirstDispatch", "LaunchToFirstResponse"]
        .map((k) => workerd.timingMs[n + k])
        .join(" | ") +
      " |",
  ),
  "",
  "Seven further in-process contracts each started with fresh KV, R2 and SQLite stores in the initialized process. Median for all 12 requests was " +
    memory.timingMs.freshMemoryContractMedian +
    " ms. The memory JSON includes every sample.",
  "",
  "Startup is measured from Miniflare construction. First dispatch measures one HTTP round trip to an unmatched path after the runtime reports ready. Both measurements include host overhead. Warm latency measures GET /stats/manual through response decoding, including two SQLite queries. The reported p50 and p95 are the 13th and 24th sorted observations out of 25. Memory contract time excludes module loading, schema setup and test-runner startup.",
  "",
  "The checked-in records were produced inside a 4-vCPU Cloudflare Sandbox. Reproduce with npm test, then run node test/parity.mjs for memory, node and workerd, and bun test/parity.mjs bun. Run node test/summarize.mjs to compare the hashes and write this table to dist/evidence. GitHub Actions uploads the binaries alongside its own measurements.",
  "",
]
writeFileSync("dist/evidence/README.md", lines.join("\n"))
console.log(
  "All four runtimes verified the same " +
    Object.keys(memory.bundles).length +
    " bundles.",
)
