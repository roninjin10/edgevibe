---
name: edgevibe
description: Write and verify portable .edge Cloudflare Workers with typed Effect services, VIP-78 routes, D1 SQLite queries, local Miniflare and Node or Bun HTTP adapters.
---

# EdgeVibe

Use Node 26.15.1 and VibeLang 0.0.16. In this checkout run `npm ci` and `node bin/edgevibe.mjs`. In a consuming ESM package use the installed `edgevibe` command.

1. Start from [shortlinks](examples/shortlinks.edge) for D1 and KV or [asset-vault](examples/asset-vault.edge) for binary uploads and streaming R2 downloads. Give each Worker its own entry and put schemas and errors above the routes that use them.
2. Declare each capability once. Obtain its service with `try env.NAME`. Pass a `Db.sql` template to the declared D1 service’s `run` method. Apply the corresponding DDL migration to your database.
3. Put wire types and tagged failures on the route header. Use the built-in `request` for streaming input. Bound binary reads before storage. A `Response` result owns its HTTP status and headers.
4. Run `edgevibe check file.edge` after editing. Fix errors at the reported source line. Keep host-only imports in the server or test harness.
5. Build once and import the same `worker.js` on each runtime. Use the neighboring `memory.mjs` for isolated bytes, key/value storage and SQLite. Provide `memoryLayer()` to a compiled Effect for a socket-free unit test.
6. For a change to HTTP behavior, add one assertion to the shared contract and exercise memory, Node, Bun and workerd. Use `edgevibe inspect file.edge` for the measured raw-byte budget and bundle SHA-256.

See the [language reference](docs/language.md) for grammar, service methods and deployment configuration.

## Tested diagnostic

<!-- smithers:examples -->
- A handler cannot use an undeclared binding. The compiler reports `EV1004`. [Test](https://github.com/roninjin10/edgevibe/blob/main/test/docs.test.mjs#L23)
<!-- tests e9c5df9bc714388b8360cc6ae212b524507eeb8099f6fb3788a101cbe51e35b9 -->
<!-- /smithers:examples -->
