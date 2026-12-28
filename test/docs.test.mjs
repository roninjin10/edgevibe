import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { lower } from "../src/compiler.mjs";

test("the documented .edge examples lower to VibeLang without diagnostics", () => {
  const examples = readdirSync("examples").filter(name => name.endsWith(".edge"));
  const guide = readFileSync("README.md", "utf8");
  for (const file of ["asset-vault.edge", "shortlinks.edge"]) {
    assert.ok(guide.includes(file), "missing README example " + file);
    assert.ok(examples.includes(file), "missing example file " + file);
  }
  for (const name of examples) {
    const fileName = "examples/" + name;
    const source = readFileSync(fileName, "utf8");
    const result = lower({ fileName, source });
    assert.deepEqual(result.diagnostics, [], fileName);
    assert.ok(result.code.trim(), fileName);
    assert.notEqual(result.code, source, fileName);
  }
});

test("Docs: A handler cannot use an undeclared binding. The compiler reports `EV1004`.", () => {
  const fileName = "test/fixtures/bad-binding.edge";
  const source = readFileSync(fileName, "utf8");
  const { diagnostics } = lower({ fileName, source });
  assert.ok(diagnostics.some(d => d.code === "EV1004" && d.line === 3),
    JSON.stringify(diagnostics));
});
