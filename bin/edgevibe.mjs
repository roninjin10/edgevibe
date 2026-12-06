#!/usr/bin/env node
import { basename, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { compile, inspect, read } from "../src/build.mjs"

const [cmd, ...files] = process.argv.slice(2)
try {
  if (cmd === "prompt")
    process.stdout.write(
      read(fileURLToPath(new URL("../SKILL.md", import.meta.url))),
    )
  else if (["help", "--help", "-h", undefined].includes(cmd))
    console.log(
      "edgevibe lower|check|build|inspect <file.edge> [files...]  ·  edgevibe prompt",
    )
  else {
    if (!files.length || !["lower", "check", "build", "inspect"].includes(cmd))
      throw new Error(
        "Expected lower, check, build, inspect or prompt. See --help.",
      )
    const stems = files.map((f) => basename(f, ".edge"))
    if (cmd === "build" && new Set(stems).size !== stems.length)
      throw new Error("Worker entry filenames must have distinct stems")
    for (const file of files) {
      if (cmd === "lower") {
        const d = inspect(file)
        if (d.diagnostics.length)
          throw new Error(
            d.diagnostics
              .map(
                (e) => file + "(" + e.line + "): " + e.code + " " + e.message,
              )
              .join("\n"),
          )
        process.stdout.write(d.code)
      } else {
        const out =
          cmd === "build"
            ? resolve("dist", files.length > 1 ? basename(file, ".edge") : "")
            : undefined
        const size = await compile(file, out)
        if (cmd === "inspect") {
          const { worker, bindings, routes, crons } = inspect(file)
          console.log(
            JSON.stringify({ worker, bindings, routes, crons, size }, null, 2),
          )
        } else
          console.log(
            [
              file,
              out,
              size && size.rawBytes + " B raw, " + size.gzipBytes + " B gzip",
            ]
              .filter(Boolean)
              .join("  "),
          )
      }
    }
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
