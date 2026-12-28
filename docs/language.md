# The .edge language

A file is a VibeLang module. Functions, expressions, types, schemas, errors and imports use VibeLang 0.0.16 syntax. Keep reusable logic in ordinary `.vibe` or `.ts` modules and import it by relative path. Build worker entries independently. Route signatures occupy one source line. Their implementations, SQL templates and regular Vibe code can span lines.

## Worker and environment

```vibe
worker Catalog {
  compatibilityDate "2026-10-01";
  maxBundleKb 250;
}
binding KV LOOKUP
binding R2 BLOBS
binding D1 DATABASE schema CatalogDb
binding Cache PAGES
binding Var GREETING: string
```

Worker metadata also accepts same-line semicolon-separated fields. The defaults are October 1, 2026 and 250 KiB. The size limit applies to the final minified, **uncompressed** ESM bytes. Gzip uses level 9 and is reported separately. Inspection performs a fresh compilation. A rejected bundle never replaces an existing Worker.

Each binding generates a named Vibe `service`. `env` holds its tags. Inside an effect, `const store = try env.LOOKUP` obtains the service and `try store.get(key)` executes a read. `env GREETING: string` is shorthand for a string binding.

| Binding | Service interface |
| --- | --- |
| KV | `get(key)` returns a string or null. `put(key, value)` and `delete(key)` return void. |
| R2 | `put(key, bytes)`, `delete(key)`, `get(key)`. A hit exposes a byte stream and a size. |
| D1 | `schema` carries the database declaration. `run(query)` provides the official Effect D1 client to a VIP-80 query. |
| Cache | `match(request)`, `put(request, response)`, `delete(request)`. All names share the Workers default cache unless a cache is supplied in the live environment. Memory environments each own one shared cache. Use distinct URL keys if separate names previously kept entries apart in tests. |
| Var | The service’s `value` is a string. Generated Wrangler configuration lists these bindings under required secrets, so the build contains their names only. |

KV, R2 and Cache methods return Effects. Rejected driver operations become defects and fail the HTTP request with 500. Model expected domain failures with tagged `schema error` declarations. The in-memory adapters implement the operations above. KV propagation delays, R2 consistency between regions and production limits require deployment-level testing.

### SQLite

```vibe
schema Item { id: string; title: string }
schema database CatalogDb (dialect: "sqlite") {
  table items: Item { primary key (id) }
}
binding D1 DATABASE schema CatalogDb

effect function titles(id: string) {
  const db = try env.DATABASE
  return try db.run(CatalogDb.sql`SELECT title FROM items WHERE id = ${id}`)
}
```

The Vibe compiler checks table names, columns, projections and interpolation types. The D1 driver binds values as SQL parameters. Apply DDL independently using the migration for your database. The shortlinks contract applies [the same migration](../examples/migrations/0001_shortlinks.sql) to Miniflare D1, Node’s in-memory SQLite and Bun’s in-memory SQLite.

## Routes and schedules

```vibe
route PUT "/items/:id" (path: { id: string }, query: { dry?: string }, body: Item) -> Item @ 201 ! Missing @ 404 | Conflict @ 409 {
  // A Vibe effect function body. path, query, body and request are in scope.
  return body
}

cron "*/5 * * * *" as cleanup {
  try (try env.LOOKUP).delete("expired")
}
```

The methods are GET, HEAD, POST, PUT, PATCH, DELETE and OPTIONS. HEAD preserves status and headers and requests cancellation of any returned body stream without waiting for cleanup. Sections are optional and named `path`, `query`, `headers` and `body`. Use path records with exactly the parameters present in the pattern. JSON bodies use the endpoint’s declared media type. Invalid inputs yield 400 and an unsupported request media type yields 415. A handler can read a raw upload from `request` when it omits the body section.

The lowerer generates a real VIP-78 `api` per route alongside a typed `effect function`. At runtime the dispatcher uses the emitted endpoint schemas for named inputs and JSON success encoding. Static segments take precedence over parameters. Tagged failures select the status declared after their error type. A raw `Response` bypasses JSON encoding and can redirect or stream bytes. Its generated VIP-78 success schema is `void` because the response sets its own media type and status. Consumers of the generated API should handle these endpoints as raw Fetch responses.

A `void` route sends an empty body with its declared status, which defaults to 200.

Cron uses five numeric UTC fields in minute, hour, day-of-month, month and day-of-week order. The supported grammar includes wildcards, lists, inclusive ranges and positive steps. Weekdays run from 1 (Sunday) to 7 (Saturday). The scheduled handler executes declarations whose schedule matches the dispatched trigger.

## Source locations and portability

`edgevibe/compiler` exports synchronous, pure `lower({fileName, source})`. The result contains `code`, `diagnostics` and VIP-84 `segments`. Coordinates are one-based. Each segment maps an exact copied span and preserves its source line. Errors in generated glue use the source declaration’s line. The CLI uses disposable compiler inputs and emits native `.d.vibe.ts` sidecars. VibeLang 0.0.16 reports `EK3007` for native `vibe.fileTypes` registration. Use the CLI to invoke the lowerer on this release.

| Code | Rejection |
| --- | --- |
| EV1000 | Malformed metadata, binding or declaration. |
| EV1001 | Same HTTP method and path shape, including renamed path parameters. |
| EV1002 | Different path parameters and path fields. |
| EV1003 | GET or HEAD declares a request body. |
| EV1004 | Reference to an undeclared binding. |
| EV1005 | Invalid five-field cron. |
| EV1006 | Node module import or ambient Node global. |
| EV1007 | Final raw Worker exceeds the declared KiB budget. |

The native checker runs with Node ambient types available so `node:fs`, `process.env` and `Buffer` produce Vibe’s own `EK4402`. A synchronous throw produces `EK0401`. The browser build resolves `workerd` and `worker` conditions through esbuild and `vibelang-unplugin/esbuild`. It scans local TS/JS dependencies and the final module. Three pinned Effect modules probe optional Node capabilities in the fiber runtime, configuration and base64 codecs. The bundler selects their web fallbacks before checking the output. The analysis covers statically visible imports and host references.

## Running one artifact

```js
import worker from "./dist/worker.js"
import { memoryEnv, closeMemoryEnv } from "./dist/memory.mjs"
import { serve } from "edgevibe/node"

const env = memoryEnv({ vars: { SIGNING_KEY: "local-test-key" } })
const server = await serve(worker, env)
try {
  const response = await fetch(server.url + "/assets/absent")
  console.log(response.status) // 404
} finally {
  await server.close()
  closeMemoryEnv(env)
}
```

Use a single-worker Asset Vault build for this example. `serve` also runs on Bun. In memory, call `worker.fetch(request, env)` directly. For a compiled Effect, import `memoryLayer` from the generated adapter and supply it with `Effect.provide`. Each acquired layer owns its SQLite resources. The Worker exposes compiled service tags and handlers on `worker.application` and adapts live bindings with `worker.fromCloudflareEnv(env)`.

The Node and Bun D1 adapters preserve SELECT order and duplicate columns in `raw()`. Use unique aliases for named results from `all()`. If a DDL statement fails during setup, the environment closes every database opened so far.

With Wrangler, point `--config` at the generated file. Set the account resource IDs for existing namespaces and databases or use Wrangler’s provisioning workflow. Provision the signing key as a secret and apply shortlinks DDL before serving traffic. Builds and tests require no Cloudflare account.

## Observing Worker outcomes

The generated Worker emits no events by default. To opt in, import it in a host module and pass the returned Worker to `serve` or export it as your entry point. The original Worker stays unchanged.

```js
import worker from "./dist/worker.js"

export default worker.withObserver((event) => {
  console.log(JSON.stringify(event))
})
```

Each `fetch` event contains `type`, `route`, `status`, `outcome` and `elapsedMs`. The route is a declared template such as `GET /assets/:digest` or `unmatched`. Timing ends when response headers are ready. Stream delivery and HEAD body cleanup are outside that interval.

- `declared` covers returned responses, tagged errors with declared statuses and normal routing or input rejections.
- `unhandled` identifies an undeclared failure or exception mapped to a generic 500. Count these separately from intentional 500 responses.
- `aborted` means the request signal was aborted by the time headers were ready. The status describes the response the Worker produced, even if the client disconnected.

Each matched scheduled dispatch emits one `cron` event with the declared `schedule`, `elapsedMs` and an `outcome` of `success` or `unhandled`. If any matching handler fails, the dispatch still rejects. Unmatched triggers emit nothing.

Events omit request URLs, parameter values, headers, bodies, environment values and error details. Keep the callback short. It runs inline and delivery is best effort. Throws and rejected promises are ignored, and the Worker does not wait for asynchronous delivery. To disable observation, use the original Worker.

## Tested diagnostic

<!-- smithers:examples -->
- A handler cannot use an undeclared binding. The compiler reports `EV1004`. [Test](https://github.com/roninjin10/edgevibe/blob/main/test/docs.test.mjs#L23)
<!-- tests e9c5df9bc714388b8360cc6ae212b524507eeb8099f6fb3788a101cbe51e35b9 -->
<!-- /smithers:examples -->
