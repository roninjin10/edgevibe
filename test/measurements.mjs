import assert from "node:assert/strict"
import { createHash } from "node:crypto"

export const runtimes = ["memory", "node", "bun", "workerd"]

export function checkMeasurements(records, readWorker) {
  assert.equal(records.length, runtimes.length)
  const [memory] = records
  for (const [index, record] of records.entries()) {
    assert.equal(record.runtime, runtimes[index], "Mislabeled runtime measurement")
    assert.equal(record.requests, 15, record.runtime + " HTTP contract changed")
    assert.deepEqual(
      record.bundles,
      memory.bundles,
      "Every runtime must use the same Worker bytes",
    )
  }
  for (const name of ["shortlinks", "asset-vault"]) {
    const bytes = readWorker(name)
    const bundle = memory.bundles[name]
    assert.equal(bundle.rawBytes, bytes.length, name + " size changed")
    assert.equal(
      bundle.sha256,
      createHash("sha256").update(bytes).digest("hex"),
      name + " measurements belong to another build",
    )
  }
  const samples = memory.freshMemoryContractMs
  assert.equal(samples.length, 7)
  assert.ok(samples.every((ms) => Number.isFinite(ms) && ms >= 0))
  assert.equal(memory.timingMs.freshMemoryContractMedian, samples.toSorted((a, b) => a - b)[3])
}
