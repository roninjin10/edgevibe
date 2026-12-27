import ts from "typescript"
import { nodeLeaks, tokens, validCron } from "./syntax.mjs"

const methods = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
])
const shapes = { KV: "KV", R2: "R2", D1: "D1", Var: "Env", Cache: "Cache" }
const ident = /^[A-Za-z_$][\w$]*$/
const quote = JSON.stringify
// These tokens can introduce a record in the return type.
const typeContinues = new Set(["<", "|", "&", ",", ":", "?", "=>"])

// Replacements contain generated strings and [start,end] slices of the input.
// Only copied characters become VIP-84 segments, including inside signatures.
function render(source, edits, loc) {
  let code = "",
    cursor = 0,
    line = 1,
    column = 1
  const segments = []
  function append(value, origin) {
    for (const part of value.split(/(\r\n|\r|\n)/)) {
      if (!part) continue
      if (/^[\r\n]/.test(part)) {
        line++
        column = 1
      } else {
        if (origin !== undefined)
          segments.push({
            lowered: { line, column, length: part.length },
            source: { ...loc(origin), length: part.length },
          })
        column += part.length
      }
      if (origin !== undefined) origin += part.length
    }
    code += value
  }
  for (const [start, end, parts] of edits.sort((a, b) => a[0] - b[0])) {
    append(source.slice(cursor, start), cursor)
    for (const p of parts)
      Array.isArray(p) ? append(source.slice(...p), p[0]) : append(p)
    cursor = end
  }
  append(source.slice(cursor), cursor)
  return { code, segments }
}

function parameters(text) {
  const ast = ts.createSourceFile(
    "parameters.ts",
    "function route(" + text + ") {}",
    ts.ScriptTarget.Latest,
    true,
  )
  const fn = ast.statements[0]
  if (!ts.isFunctionDeclaration(fn) || ast.parseDiagnostics.length)
    return undefined
  return fn.parameters.map((p) => ({
    name: p.name.getText(ast),
    type: p.type?.getText(ast),
    fields:
      p.type && ts.isTypeLiteralNode(p.type)
        ? p.type.members.map((m) => m.name?.getText(ast))
        : undefined,
  }))
}

export function analyze({ fileName, source }) {
  const ast = ts.createSourceFile(
    "positions.ts",
    source,
    ts.ScriptTarget.Latest,
  )
  const loc = (pos) => {
    const p = ast.getLineAndCharacterOfPosition(pos)
    return { line: p.line + 1, column: p.character + 1 }
  }
  const list = tokens(source),
    at = (i) => list[i]?.text,
    string = (i) => list[i]?.kind === ts.SyntaxKind.StringLiteral
  const pairs = new Map(),
    stack = []
  for (const [i, t] of list.entries()) {
    if (["{", "(", "["].includes(t.text)) stack.push(i)
    if (["}", ")", "]"].includes(t.text) && stack.length) {
      const j = stack.pop()
      pairs.set(j, i)
    }
  }
  const recordFields = new Map()
  const diagnostics = [],
    edits = [],
    bindings = [],
    routes = [],
    crons = [],
    seen = new Set()
  let worker,
    close = -1
  const report = (i, code, message) =>
    diagnostics.push({ ...loc(list[i]?.start ?? source.length), code, message })
  const edit = (i, j, ...parts) => {
    if (!sameLine(i, j)) {
      report(i, "EV1000", "Keep the declaration header on one line")
      return
    }
    edits.push([list[i].start, list[j].end, parts])
  }
  const slice = (i, j) => [list[i].start, list[j].end]
  const text = (i, j) => source.slice(...slice(i, j))
  const sameLine = (i, j) =>
    list[i] && list[j] && loc(list[i].start).line === loc(list[j].start).line
  for (let i = 0; i < list.length; i++) {
    const word = at(i)
    if (i === close) {
      edit(i, i)
      continue
    }
    const start =
      i === 0 || !sameLine(i - 1, i) || [";", "}", "{"].includes(at(i - 1))
    if (
      start &&
      word === "worker" &&
      ident.test(at(i + 1) ?? "") &&
      at(i + 2) === "{"
    ) {
      if (worker)
        report(i, "EV1000", "One worker declaration is allowed per entry")
      worker = {
        name: at(i + 1),
        compatibilityDate: "2026-10-01",
        maxBundleKb: 250,
      }
      close = pairs.get(i + 2)
      if (close === undefined)
        report(i, "EV1000", "Unclosed worker declaration")
      edit(i, i + 2, 'import type * as __EV from "edgevibe/runtime";')
      i += 2
      continue
    }
    if (
      start &&
      i < close &&
      ["compatibilityDate", "maxBundleKb"].includes(word)
    ) {
      const v = list[i + 1]
      if (!v) {
        report(i, "EV1000", "Missing " + word)
        continue
      }
      if (word === "maxBundleKb") {
        worker.maxBundleKb = Number(v.text)
        if (!(worker.maxBundleKb > 0 && Number.isFinite(worker.maxBundleKb)))
          report(i, "EV1000", "Expected a positive size budget")
      } else {
        worker.compatibilityDate = v.value
        if (
          !string(i + 1) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(v.value) ||
          new Date(v.value + "T00:00Z").toJSON()?.slice(0, 10) !== v.value
        )
          report(i, "EV1000", "Expected a calendar date in YYYY-MM-DD format")
      }
      edit(i, i + 1)
      i++
      continue
    }
    if (
      start &&
      ((word === "binding" && ident.test(at(i + 1) ?? "")) ||
        (word === "env" && at(i + 2) === ":"))
    ) {
      const kind = word === "env" ? "Var" : at(i + 1),
        n = i + (word === "env" ? 1 : 2),
        name = at(n)
      let end = n
      if (!shapes[kind] || !ident.test(name ?? "")) {
        report(i, "EV1000", "Expected a binding kind and name")
        continue
      }
      if (bindings.some((b) => b.name === name))
        report(n, "EV1000", "Duplicate binding " + name)
      let schema
      if (kind === "D1" || kind === "Var") {
        if (
          at(n + 1) !== (kind === "D1" ? "schema" : ":") ||
          !ident.test(at(n + 2) ?? "") ||
          (kind === "Var" && at(n + 2) !== "string")
        ) {
          report(
            i,
            "EV1000",
            kind === "D1"
              ? "D1 requires schema DatabaseName"
              : "Var requires : string",
          )
          continue
        }
        end += 2
        if (kind === "D1") schema = at(end)
      }
      bindings.push({ kind, name, ...(schema ? { schema } : {}) })
      edit(
        i,
        end,
        "export service ",
        slice(n, n),
        ": __EV." + shapes[kind],
        ...(schema ? ["<typeof ", slice(end, end), ">"] : []),
        " { static readonly key = " +
          quote("edgevibe/" + (worker?.name ?? fileName) + "/" + name) +
          " }",
      )
      i = end
      continue
    }
    if (
      start &&
      word === "route" &&
      ident.test(at(i + 1) ?? "") &&
      string(i + 2)
    ) {
      const method = at(i + 1),
        path = list[i + 2].value,
        name = "route" + routes.length
      let j = i + 3,
        args = [],
        argsSpan
      if (
        !methods.has(method) ||
        !path.startsWith("/") ||
        path
          .split("/")
          .some((s) => s.includes(":") && !/^:[a-zA-Z_]\w*$/.test(s))
      )
        report(i, "EV1000", "Invalid HTTP method or route path")
      if (at(j) === "(" && pairs.has(j)) {
        const end = pairs.get(j)
        argsSpan = [list[j].end, list[end].start]
        args = parameters(source.slice(...argsSpan))
        if (
          !args ||
          args.some(
            (p) =>
              !["path", "query", "body", "headers"].includes(p.name) || !p.type,
          ) ||
          new Set(args.map((p) => p.name)).size !== args.length
        ) {
          report(
            j,
            "EV1000",
            "Expected path, query, headers or body with a schema",
          )
          args = []
        }
        j = end + 1
      }
      const pathNames = path
        .split("/")
        .filter((p) => p.startsWith(":"))
        .map((p) => p.slice(1))
        .sort()
      const pathArg = args.find((a) => a.name === "path")
      const declaredFields = pathArg?.fields ?? recordFields.get(pathArg?.type)
      if (
        (!pathArg || declaredFields) &&
        quote(pathNames) !== quote((declaredFields ?? []).sort())
      )
        report(i, "EV1002", "Path fields must match " + path)
      if (
        ["GET", "HEAD"].includes(method) &&
        args.some((a) => a.name === "body")
      )
        report(i, "EV1003", method + " cannot declare a body")
      const key = method + " " + path.replace(/:[\w]+/g, ":")
      if (seen.has(key))
        report(i, "EV1001", "Duplicate route " + method + " " + path)
      seen.add(key)
      if (at(j) !== "-" || at(j + 1) !== ">") {
        report(i, "EV1000", "Expected -> result")
        continue
      }
      const output = j + 2
      j = output
      while (sameLine(i, j) && !["!", "@"].includes(at(j))) {
        if (at(j) === "{" && j > output && !typeContinues.has(at(j - 1))) break
        j = (pairs.get(j) ?? j) + 1
      }
      if (j <= output || !sameLine(i, j)) {
        report(
          i,
          "EV1000",
          "Expected result and opening brace on the route header line",
        )
        continue
      }
      const result = text(output, j - 1),
        resultSpan = slice(output, j - 1)
      let status = 200
      if (at(j) === "@") {
        status = Number(at(j + 1))
        j += 2
      }
      const errors = []
      if (at(j) === "!") {
        do {
          const type = at(++j)
          j++
          let status = 500
          if (at(j) === "@") {
            status = Number(at(j + 1))
            j += 2
          }
          errors.push({ type, status })
        } while (at(j) === "|")
      }
      if (at(j) !== "{" || !pairs.has(j) || !sameLine(i, j)) {
        report(i, "EV1000", "Expected route implementation block")
        continue
      }
      if (
        status < 200 ||
        status > 599 ||
        !Number.isInteger(status) ||
        errors.some(
          (e) =>
            !Number.isInteger(e.status) || e.status < 400 || e.status > 599,
        )
      )
        report(i, "EV1000", "Invalid HTTP status")
      const raw = result === "Response",
        api = "EdgeApi" + routes.length
      const input = argsSpan ? ["(", argsSpan, ")"] : []
      const signature = [
        slice(i + 1, i + 2),
        " as ",
        name,
        " ",
        ...input,
        " -> ",
        raw ? "void" : resultSpan,
        " @ " + status,
        ...(errors.length
          ? [" ! " + errors.map((e) => e.type + " @ " + e.status).join(" | ")]
          : []),
      ]
      edit(
        i,
        j,
        "export api " + api + " { ",
        ...signature,
        "; } export effect function " + name + "(",
        ...(argsSpan ? [argsSpan] : []),
        args.length ? ", " : "",
        "request: Request): (",
        resultSpan,
        ")!",
        "(" + (errors.map((e) => e.type).join(" | ") || "never") + ")",
        "!__EdgeRequirements {",
      )
      routes.push({
        method,
        path,
        name,
        api,
        sections: args.map((a) => a.name),
        status,
        errors,
        raw,
        ...(result === "void" ? { empty: true } : {}),
      })
      i = pairs.get(j)
      continue
    }
    if (start && word === "cron" && string(i + 1)) {
      const schedule = list[i + 1].value,
        name = at(i + 3)
      if (!validCron(schedule))
        report(
          i,
          "EV1005",
          "Expected five UTC cron fields with valid ranges and steps",
        )
      if (
        at(i + 2) !== "as" ||
        !ident.test(name ?? "") ||
        at(i + 4) !== "{" ||
        !pairs.has(i + 4)
      ) {
        report(i, "EV1000", "Expected cron expression as name { ... }")
        continue
      }
      crons.push({ schedule, name })
      edit(
        i,
        i + 4,
        "export effect function ",
        slice(i + 3, i + 3),
        "(): void!never!__EdgeRequirements {",
      )
      i = pairs.get(i + 4)
      continue
    }
    if (
      word === "schema" &&
      ident.test(at(i + 1) ?? "") &&
      at(i + 2) === "{" &&
      pairs.has(i + 2)
    ) {
      const record = text(i + 2, pairs.get(i + 2))
      recordFields.set(at(i + 1), parameters("path: " + record)?.[0].fields)
    }
    if (pairs.has(i)) i = pairs.get(i)
  }
  if (!worker && (routes.length || bindings.length || crons.length))
    report(0, "EV1000", "This module needs a worker declaration")
  const localEnv = new Set()
  diagnostics.push(...nodeLeaks(source, fileName, { localEnv }))
  if (worker) {
    const names = bindings.map((b) => b.name)
    const pos = list.at(-1).end
    edits.push([
      pos,
      pos,
      [
        "; export type __EdgeRequirements = " +
          (names.join(" | ") || "never") +
          "; export const env = {" +
          names.join(",") +
          "}; export const __edgeDatabases = {" +
          bindings
            .filter((b) => b.schema)
            .map((b) => b.name + ":" + b.schema)
            .join(",") +
          "};",
      ],
    ])
    for (let i = 0; i < list.length; i++) {
      if (
        at(i) !== "env" ||
        [".", "?."].includes(at(i - 1)) ||
        localEnv.has(list[i].start)
      )
        continue
      const name = [".", "?."].includes(at(i + 1))
        ? at(i + 2)
        : at(i + 1) === "[" && string(i + 2)
          ? list[i + 2].value
          : undefined
      if (name && !names.includes(name))
        report(i, "EV1004", "Undeclared binding " + name)
    }
  }
  const { code, segments } = render(source, edits, loc)
  return { code, segments, diagnostics, worker, bindings, routes, crons }
}

export function lower(input) {
  const { code, segments, diagnostics } = analyze(input)
  return { code, diagnostics, segments }
}
