import { test } from "node:test"
import assert from "node:assert/strict"
import { lower, analyze } from "../src/compiler.mjs"
import { validCron, nodeLeaks } from "../src/syntax.mjs"
const run=source=>lower({fileName:"test.edge",source})
test("ordinary Vibe passes through byte-for-byte",()=>{
  const source='const route = "process.env"\r\nconst worker = { env: 1 }\r\n/*\r\nroute GET "/fake" -> void {\r\n*/\r\nconst text = '+String.fromCharCode(96)+'hello\nworker Name {\n'+String.fromCharCode(96)+'\r\n'
  assert.equal(run(source).code,source)
  assert.deepEqual(run(source).diagnostics,[])
})
test("all VIP-84 ranges copy identical text at the original line",()=>{
  const source='worker Example { compatibilityDate "2026-10-01"; maxBundleKb 100; }\r\nbinding KV LINKS\r\nroute GET "/:id" (path: { id: string }) -> string {\r\n  return path.id\r\n}\r\n'
  const result=run(source)
  assert.deepEqual(result.diagnostics,[])
  const lines=source.split("\r\n"), lowered=result.code.split("\r\n")
  assert.equal(lowered.length,lines.length)
  for (const {source:s,lowered:l} of result.segments) {
    assert.equal(l.line,s.line)
    assert.equal(lines[s.line-1].slice(s.column-1,s.column-1+s.length),lowered[l.line-1].slice(l.column-1,l.column-1+l.length))
  }
  assert.ok(result.segments.some(s=>s.source.line===4))
})
test("cron bounds, ranges, lists and nonzero steps",()=>{
  for (const expr of ["*/5 * * * *","0 0 1,15 1-12/2 1"]) assert.ok(validCron(expr))
  for (const expr of ["* * * *","*/0 * * * *","60 * * * *","0 24 * * *","0 0 0 1 1","0 0 1 13 1","0 0 1 1 8","5-1 * * * *"]) assert.ok(!validCron(expr))
})
test("Node leak checks respect strings, properties, shadowing and interpolation",()=>{
  assert.deepEqual(nodeLeaks('function f(process: string) { return {process}; } const user = {Buffer: 1}; user.Buffer;'),[])
  assert.equal(nodeLeaks('import("node:fs"); globalThis["Buffer"]; const a = '+String.fromCharCode(96)+'p=\u0024{process.env.P}'+String.fromCharCode(96)).length,3)
})
