#!/usr/bin/env bash
set -euo pipefail
project=$(mktemp -d)
trap 'rm -r "$project"' EXIT
npm pack --pack-destination "$project" --silent
cd "$project"
printf '{"private":true,"type":"module"}\n' >package.json
npm install --silent --no-audit --no-fund ./edgevibe-*.tgz
cli=./node_modules/.bin/edgevibe
cp node_modules/edgevibe/examples/asset-vault.edge .
"$cli" prompt | cmp - node_modules/edgevibe/SKILL.md
"$cli" lower asset-vault.edge > app.vibe
"$cli" check asset-vault.edge
"$cli" build asset-vault.edge
"$cli" inspect asset-vault.edge > report.json
node --input-type=module - <<'JS'
import assert from "node:assert/strict"
import fs from "node:fs"
import worker from "./dist/worker.js"
import { memoryEnv } from "./dist/memory.mjs"
const env=memoryEnv({vars:{SIGNING_KEY:"consumer-test"}})
const events=[]
const observed=worker.withObserver(event=>events.push(event))
const response=await observed.fetch(new Request("https://edge.test/assets/absent"),env)
assert.equal(response.status,404)
assert.equal(events.length,1)
assert.equal(events[0].route,"GET /assets/:digest")
assert.equal(events[0].outcome,"declared")
assert.deepEqual(JSON.parse(fs.readFileSync("report.json")).size,JSON.parse(fs.readFileSync("dist/manifest.json")).size)
JS
cat >consumer.ts <<'TS'
import worker from "./dist/worker.js"
import { Effect } from "effect"
export const observed = worker.withObserver(event=>{
  const label:string = event.type==="fetch" ? event.route : event.schedule
  console.log(label,event.outcome,event.elapsedMs)
})
const program = Effect.flatMap(worker.application.OBJECTS,bucket=>bucket.get("key"))
// @ts-expect-error R2 keys must be strings
export const invalid = Effect.flatMap(worker.application.OBJECTS,bucket=>bucket.get(123))
export {memoryLayer} from "./dist/memory.mjs"
export {serve} from "edgevibe/node"
export const lookup = (env:Record<string,unknown>)=>Effect.runPromise(Effect.provide(program,worker.fromCloudflareEnv(env)))
TS
node_modules/.bin/tsc --noEmit --strict --skipLibCheck --module nodenext --target es2022 consumer.ts
test -z "$(find . -maxdepth 1 -name '.edgevibe-*' -o -maxdepth 1 -name '.vibelang-sidecar-*')"
