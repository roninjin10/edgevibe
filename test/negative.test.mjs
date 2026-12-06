import { test } from "node:test"
import assert from "node:assert/strict"
import { compile } from "../src/build.mjs"

for (const [name, code, line] of [
  ["duplicate", "EV1001", 3],
  ["params", "EV1002", 2],
  ["get-body", "EV1003", 2],
  ["head-body", "EV1003", 2],
  ["binding", "EV1004", 3],
  ["cron-binding", "EV1004", 3],
  ["cron", "EV1005", 2],
  ["node-import", "EK4402", 1],
  ["process", "EK4402", 1],
  ["buffer", "EK4402", 1],
  ["throw", "EK0401", 2],
  ["type", "TS2322", 3],
  ["body-type", "TS2339", 3],
  ["sql", "EK8003", 4],
])
  test(name + " rejected at original .edge line", async () => {
    await assert.rejects(
      compile("test/fixtures/bad-" + name + ".edge"),
      (error) => {
        const lines = error.message.split("\n")
        assert.ok(
          lines.some(
            (s) =>
              s.includes("bad-" + name + ".edge(" + line + ",") &&
              s.includes(": error " + code + ":"),
          ),
          error.message,
        )
        if (code === "EK4402") assert.match(error.message, /: error EV1006:/)
        return true
      },
    )
  })
test("check enforces the measured raw budget", async () => {
  await assert.rejects(
    compile("test/fixtures/bad-budget.edge"),
    /EV1007: raw bundle \d+ bytes exceeds 1 KiB/,
  )
})
test("a Node global hidden in a local TS dependency fails before publication", async () => {
  await assert.rejects(
    compile("test/fixtures/bad-transitive.edge"),
    /host.ts.*EV1006/,
  )
})
