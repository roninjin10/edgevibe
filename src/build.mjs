import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"
import esbuild from "esbuild"
import vibelang from "vibelang-unplugin/esbuild"
import { analyze } from "./compiler.mjs"
import { nodeLeaks } from "./syntax.mjs"

const pkgDir = dirname(
  fileURLToPath(import.meta.resolve("vibelang/package.json")),
)
const binary = join(pkgDir, "bin/vibelang")
const own = (name) => fileURLToPath(new URL(name, import.meta.url))
const json = JSON.stringify
export const read = (file) => readFileSync(file, "utf8")
export const inspect = (file) => analyze({ fileName: file, source: read(file) })
function format(file, d) {
  return (
    file +
    "(" +
    d.line +
    "," +
    (d.column ?? 1) +
    "): error " +
    d.code +
    ": " +
    d.message
  )
}

function remap(log, generated, file, segments) {
  return log
    .split("\n")
    .map((line) => {
      const m = /^(.*?)\((\d+),(\d+)\)(:.*)$/.exec(line)
      if (!m || resolve(m[1]) !== generated) return line
      const n = Number(m[2]),
        col = Number(m[3])
      const segment = segments.find(
        ({ lowered: l }) =>
          l.line === n && l.column <= col && col < l.column + l.length,
      )
      return (
        file +
        "(" +
        n +
        "," +
        (segment ? segment.source.column + col - segment.lowered.column : 1) +
        ")" +
        m[4]
      )
    })
    .join("\n")
}

function native(args, ctx) {
  try {
    return execFileSync(binary, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 << 20,
    })
  } catch (e) {
    const output = remap(
      String(e.stdout ?? "") + String(e.stderr ?? ""),
      ctx.generated,
      ctx.file,
      ctx.segments,
    )
    throw new Error(output.trim() || e.message)
  }
}
const adapters = {
  KV: "kv",
  R2: "r2",
  D1: "database",
  Cache: "cache",
  Var: "variable",
}
function entry(data, generated) {
  const bindings = data.bindings.map(({ name, kind, schema }) => {
    const adapt =
      adapters[kind] + (schema ? "(app.__edgeDatabases." + name + ")" : "")
    return (
      "{name:" +
      json(name) +
      ",kind:" +
      json(kind) +
      ",tag:app." +
      name +
      ",adapt:" +
      adapt +
      "}"
    )
  })
  const routes = data.routes.map(
    (r) =>
      "{..." +
      json(r) +
      ",endpoint:app." +
      r.api +
      ".groups." +
      r.api +
      ".endpoints." +
      r.name +
      ",handle:app." +
      r.name +
      "}",
  )
  const crons = data.crons.map(
    (c) => "{schedule:" + json(c.schedule) + ",handle:app." + c.name + "}",
  )
  return [
    "import * as app from " + json(generated),
    "import {worker} from " + json(own("./worker.mjs")),
    "import {kv,r2,cache,variable} from " + json(own("./bindings.mjs")),
    "import {database} from " + json(own("./database.mjs")),
    "export default worker([" +
      bindings +
      "],[" +
      routes +
      "],[" +
      crons +
      "],app);",
  ].join("\n")
}

function wrangler({ worker, bindings, crons }) {
  const slug = worker.name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
  const lines = [
    "name = " + json(slug),
    'main = "worker.js"',
    "compatibility_date = " + json(worker.compatibilityDate),
    "no_bundle = true",
  ]
  for (const { kind, name } of bindings) {
    const table = { KV: "kv_namespaces", D1: "d1_databases", R2: "r2_buckets" }[
      kind
    ]
    if (!table) continue
    lines.push("", "[[" + table + "]]", "binding = " + json(name))
    const resource = slug + "-" + name.toLowerCase().replaceAll("_", "-")
    if (kind === "R2") lines.push("bucket_name = " + json(resource))
    if (kind === "D1") lines.push("database_name = " + json(resource))
  }
  const vars = bindings.filter((b) => b.kind === "Var")
  if (vars.length)
    lines.push("", "[secrets]", "required = " + json(vars.map((b) => b.name)))
  if (crons.length)
    lines.push(
      "",
      "[triggers]",
      "crons = " + json([...new Set(crons.map((c) => c.schedule))]),
    )
  return lines.join("\n") + "\n"
}
function filesIn(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesIn(join(dir, e.name)) : [join(dir, e.name)],
  )
}
function guardImports() {
  return {
    name: "edgevibe-platform",
    setup(build) {
      build.onResolve({ filter: /^node:/ }, (args) => ({
        errors: [
          {
            text: "EV1006: Node import " + args.path + " from " + args.importer,
          },
        ],
      }))
      // Effect 4.2.0 probes optional Node capabilities even under workerd conditions.
      // Select its built-in web fallbacks only inside the two pinned upstream modules.
      const effectDist = dirname(
        fileURLToPath(import.meta.resolve("effect/Effect")),
      )
      const optionalHost = new Set([
        join(effectDist, "internal/effect.js"),
        join(effectDist, "ConfigProvider.js"),
      ])
      build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async ({ path }) => {
        if (path === join(effectDist, "internal/base64.js")) {
          // This module aliases globalThis. Disable its optional Buffer fast path
          // and retain Effect's Uint8Array and plain-JS codecs.
          const gate = 'typeof global.process?.versions?.node === "string"'
          return { contents: read(path).replace(gate, "false"), loader: "js" }
        }
        if (optionalHost.has(path)) {
          const source = await esbuild.transform(read(path), {
            loader: "js",
            define: { "globalThis.process": "undefined" },
            treeShaking: true,
          })
          return { contents: source.code, loader: "js" }
        }
        if (path.includes(sep + "node_modules" + sep)) return
        const errors = nodeLeaks(read(path), path)
        if (errors.length)
          return { errors: errors.map((d) => ({ text: format(path, d) })) }
      })
    },
  }
}
export async function compile(file, output) {
  file = resolve(file)
  if (!file.endsWith(".edge")) throw new Error("Expected a .edge source file")
  const data = inspect(file)
  const diagnostics = data.diagnostics.map((d) => format(file, d))
  if (diagnostics.length && data.diagnostics.some((d) => d.code !== "EV1006"))
    throw new Error(diagnostics.join("\n"))
  const temp = mkdtempSync(join(dirname(file), ".edgevibe-"))
  const generated = join(dirname(file), basename(temp) + ".vibe")
  try {
    writeFileSync(generated, data.code, { flag: "wx" })
    const config = join(temp, "tsconfig.json")
    const declarationDir = join(temp, "declarations")
    writeFileSync(
      config,
      json({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          lib: ["ESNext", "DOM", "DOM.Iterable"],
          types: ["node"],
          typeRoots: [
            dirname(
              dirname(
                fileURLToPath(import.meta.resolve("@types/node/package.json")),
              ),
            ),
          ],
          strict: true,
          skipLibCheck: true,
          rewriteRelativeImportExtensions: true,
          rootDir: resolve("/"),
        },
        vibe: { sidecarDir: join(temp, "sidecars") },
        files: [generated],
      }),
    )
    const ctx = { file, generated, segments: data.segments }
    try {
      native(["-p", config, "--noEmit", "--pretty", "false"], ctx)
    } catch (e) {
      diagnostics.push(e.message)
    }
    if (diagnostics.length) throw new Error(diagnostics.join("\n"))
    if (!data.worker) {
      if (output) throw new Error(file + " needs a worker declaration to build")
      return
    }
    const result = await esbuild.build({
      stdin: {
        contents: entry(data, generated),
        resolveDir: dirname(file),
        sourcefile: "edge-entry.mjs",
      },
      conditions: ["workerd", "worker"],
      platform: "browser",
      format: "esm",
      target: "es2022",
      bundle: true,
      minify: true,
      legalComments: "none",
      treeShaking: true,
      write: false,
      logLevel: "silent",
      metafile: true,
      plugins: [
        guardImports(),
        vibelang({ root: process.cwd(), project: config, compiler: binary }),
      ],
    })
    const contents = result.outputFiles[0].contents
    const leaks = nodeLeaks(result.outputFiles[0].text, "worker.js", {
      standalone: true,
    })
    if (leaks.length)
      throw new Error(
        "EV1006: bundled output contains " +
          leaks
            .slice(0, 5)
            .map((d) => d.message + " at " + d.line + ":" + d.column)
            .join(", "),
      )
    const size = {
      rawBytes: contents.byteLength,
      gzipBytes: gzipSync(contents, { level: 9 }).byteLength,
      sha256: createHash("sha256").update(contents).digest("hex"),
    }
    if (size.rawBytes > data.worker.maxBundleKb * 1024)
      throw new Error(
        "EV1007: raw bundle " +
          size.rawBytes +
          " bytes exceeds " +
          data.worker.maxBundleKb +
          " KiB",
      )
    if (!output) return size
    native(
      [
        "-p",
        config,
        "--declaration",
        "--declarationDir",
        declarationDir,
        "--emitDeclarationOnly",
        "--pretty",
        "false",
      ],
      ctx,
    )
    const declaration =
      filesIn(temp).find(
        (f) => basename(f) === basename(generated, ".vibe") + ".d.vibe.ts",
      ) ??
      (existsSync(generated.replace(/\.vibe$/, ".d.vibe.ts"))
        ? generated.replace(/\.vibe$/, ".d.vibe.ts")
        : undefined)
    if (!declaration) throw new Error("Vibe emitted no public declaration")
    mkdirSync(output, { recursive: true })
    const { worker, bindings, routes, crons } = data
    const appType =
      'typeof import("./' + basename(file, ".edge") + '.d.vibe.js")'
    const workerType = [
      'import type { Layer } from "effect"',
      'import type { __EdgeRequirements } from "./' +
        basename(file, ".edge") +
        '.d.vibe.js"',
      "export type WorkerEvent =",
      '  | { type: "fetch", route: string, outcome: "declared" | "unhandled" | "aborted", status: number, elapsedMs: number }',
      '  | { type: "cron", schedule: string, outcome: "success" | "unhandled", elapsedMs: number }',
      "declare const worker: {",
      "  application: " + appType,
      "  withObserver(callback: (event: WorkerEvent) => void): typeof worker",
      "  fromCloudflareEnv(env: Record<string,unknown>): Layer.Layer<__EdgeRequirements>",
      "  fetch(request: Request, env: Record<string,unknown>): Promise<Response>",
      "  scheduled(event: {cron:string}, env: Record<string,unknown>): Promise<void>",
      "}",
      "export default worker",
      "",
    ].join("\n")
    const memoryHost = [
      'import worker from "./worker.js"',
      'import { memoryEnv as makeEnv, memoryLayer as makeLayer, closeMemoryEnv } from "edgevibe/memory"',
      "export const memoryEnv = options => makeEnv(worker.bindings,options)",
      "export const memoryLayer = options => makeLayer(worker.bindings,options)",
      "export {closeMemoryEnv}",
      "",
    ].join("\n")
    const memoryType = [
      'import type { Layer } from "effect"',
      'import type { MemoryOptions } from "edgevibe/memory"',
      'import type { __EdgeRequirements } from "./' +
        basename(file, ".edge") +
        '.d.vibe.js"',
      "export declare function memoryEnv(options?:MemoryOptions): Record<string,unknown>",
      "export declare function memoryLayer(options?:MemoryOptions): Layer.Layer<__EdgeRequirements>",
      'export {closeMemoryEnv} from "edgevibe/memory"',
      "",
    ].join("\n")
    const artifacts = {
      "memory.d.mts": memoryType,
      "worker.js": contents,
      "worker.d.ts": workerType,
      "memory.mjs": memoryHost,
      "wrangler.toml": wrangler(data),
      "manifest.json":
        json({ worker, bindings, routes, crons, size }, null, 2) + "\n",
      [basename(file, ".edge") + ".d.vibe.ts"]: read(declaration),
    }
    for (const [name, value] of Object.entries(artifacts)) {
      const target = join(output, name),
        tmp = target + "." + randomUUID()
      try {
        writeFileSync(tmp, value)
        renameSync(tmp, target)
      } finally {
        rmSync(tmp, { force: true })
      }
    }
    return size
  } finally {
    for (const ext of [".vibe", ".d.vibe.ts", ".d.ts"])
      rmSync(generated.slice(0, -5) + ext, { force: true })
    rmSync(temp, { force: true, recursive: true })
  }
}
