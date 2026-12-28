import { test } from "node:test"
import assert from "node:assert/strict"
import { analyze, lower } from "../src/compiler.mjs"
import { validCron, nodeLeaks, tokens } from "../src/syntax.mjs"
const run = (source) => lower({ fileName: "test.edge", source })
test("ordinary Vibe passes through byte-for-byte", () => {
  const source =
    'const route = "process.env"\r\nconst worker = { env: 1 }\r\n/*\r\nroute GET "/fake" -> void {\r\n*/\r\nconst text = ' +
    String.fromCharCode(96) +
    "hello\nworker Name {\n" +
    String.fromCharCode(96) +
    "\r\n"
  assert.equal(run(source).code, source)
  assert.deepEqual(run(source).diagnostics, [])
})
test("all VIP-84 ranges copy identical text at the original line", () => {
  const source =
    'worker Example { compatibilityDate "2026-10-01"; maxBundleKb 100; }\r\nbinding KV LINKS\r\nroute GET "/:id" (path: { id: string }) -> string {\r\n  return path.id\r\n}\r\n'
  const result = run(source)
  assert.deepEqual(result.diagnostics, [])
  const lines = source.split("\r\n"),
    lowered = result.code.split("\r\n")
  assert.equal(lowered.length, lines.length)
  for (const { source: s, lowered: l } of result.segments) {
    assert.equal(l.line, s.line)
    assert.equal(
      lines[s.line - 1].slice(s.column - 1, s.column - 1 + s.length),
      lowered[l.line - 1].slice(l.column - 1, l.column - 1 + l.length),
    )
  }
  assert.ok(result.segments.some((s) => s.source.line === 4))
})
test("cron bounds, ranges, lists and nonzero steps", () => {
  for (const expr of ["*/5 * * * *", "0 0 1,15 1-12/2 1"])
    assert.ok(validCron(expr))
  for (const expr of [
    "* * * *",
    "*/0 * * * *",
    "60 * * * *",
    "0 24 * * *",
    "0 0 0 1 1",
    "0 0 1 13 1",
    "0 0 1 1 8",
    "5-1 * * * *",
  ])
    assert.ok(!validCron(expr))
})
test("Node leak checks respect strings, properties, shadowing and interpolation", () => {
  assert.deepEqual(
    nodeLeaks(
      "function f(process: string) { return {process}; } const user = {Buffer: 1}; user.Buffer;",
    ),
    [],
  )
  assert.equal(
    nodeLeaks(
      'import("node:fs"); globalThis["Buffer"]; const a = ' +
        String.fromCharCode(96) +
        "p=\u0024{process.env.P}" +
        String.fromCharCode(96),
    ).length,
    3,
  )
})

test("local env identifiers and property chains retain ordinary Vibe semantics", () => {
  const source =
    'worker Outer {}\nfunction account(env: {NAME: string}) { return env.NAME }\nconst person={env:{name:"Ada"}}; person.env.name'
  assert.deepEqual(run(source).diagnostics, [])
})
test("path fields in a named local schema match the route", () => {
  const d = run(
    'worker Outer {}\nschema Params { wrong:string }\nroute GET "/:id" (path:Params) -> string {return "ok"}',
  ).diagnostics
  assert.ok(d.some((e) => e.code === "EV1002" && e.line === 3))
})
test("a broken header retains the original line count", () => {
  const source = "worker\n  Test {\n  maxBundleKb\n  20;\n}"
  const d = run(source)
  assert.equal(d.code.split("\n").length, source.split("\n").length)
  assert.ok(d.diagnostics.some((e) => e.code === "EV1000"))
})
test("inline records nested in a result type stay in the result", () => {
  for (const type of ["Array<{ id: string }>", "string | { id: string }"]) {
    const source =
      'worker Test {}\nroute GET "/items" -> ' + type + " @ 201 { return [] }"
    const result = analyze({ fileName: "test.edge", source })
    assert.deepEqual(result.diagnostics, [])
    assert.ok(result.code.includes(" -> " + type + " @ 201;"))
    assert.ok(result.code.includes("): (" + type + ")!"))
    assert.equal(result.routes.length, 1)
    assert.equal(result.routes[0].path, "/items")
    assert.equal(result.routes[0].status, 201)
  }
})
test("a regex after a conditional operator is one token", () => {
  assert.deepEqual(
    tokens("a ? /{/ : /x/").map((t) => t.text),
    ["a", "?", "/{/", ":", "/x/"],
  )
  assert.deepEqual(
    run(
      'worker Test {}\nroute GET "/" -> string {\n  const r = true ? /{/ : /x/\n  return r.source\n}',
    ).diagnostics,
    [],
  )
})
test("route braces ignore regex contents after expression operators", () => {
  for (const expression of [
    'true === /[{]/.test("{")',
    'false != /=[{]/.test("={")',
    'false || /[{]/.test("{")',
    '8 / 2 === 4',
  ]) {
    const source = 'worker Test {}\nroute GET "/" -> boolean { return ' + expression + " }"
    const result = analyze({ fileName: "test.edge", source })
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.routes.length, 1)
    assert.ok(result.code.includes(expression))
  }
})
test("host aliases and unresolved runtime imports are rejected", () => {
  assert.equal(
    nodeLeaks("const host=globalThis; const {process:p}=host; host.Buffer;")
      .length,
    2,
  )
  assert.match(
    nodeLeaks("const get=x=>import(x)", "worker.js", { standalone: true })[0]
      .message,
    /unresolved/,
  )
})
