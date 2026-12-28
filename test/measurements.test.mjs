import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { checkMeasurements, runtimes } from "./measurements.mjs"

const bytes = (name) => readFileSync(`dist/${name}/worker.js`)
const bundles = Object.fromEntries(["shortlinks", "asset-vault"].map((name) =>
  [name, JSON.parse(readFileSync(`dist/${name}/manifest.json`, "utf8")).size],
))
const records = () => runtimes.map((runtime) => ({
  runtime, bundles, requests: 15,
  freshMemoryContractMs: [5, 2, 6, 1, 7, 4, 3],
  timingMs: { freshMemoryContractMedian: 4 },
}))

test("four matching records must refer to the current Worker bytes", () => {
  checkMeasurements(records(), bytes)
  assert.throws(() => checkMeasurements(records(), (name) => {
    const data = bytes(name)
    if (name === "asset-vault") data[0] ^= 1
    return data
  }), /asset-vault measurements belong to another build/)
})

test("missing requests, copied runtime files and stale medians invalidate the report", () => {
  const short = records()
  for (const record of short) record.requests = 12
  assert.throws(() => checkMeasurements(short, bytes), /HTTP contract changed/)
  const copied = records()
  copied[3] = copied[2]
  assert.throws(() => checkMeasurements(copied, bytes), /Mislabeled runtime/)
  const stale = records()
  stale[0].timingMs.freshMemoryContractMedian = 5
  assert.throws(() => checkMeasurements(stale, bytes), assert.AssertionError)
})
