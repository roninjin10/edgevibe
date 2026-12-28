# EdgeVibe

[![CI](https://github.com/roninjin10/edgevibe/actions/workflows/ci.yml/badge.svg)](https://github.com/roninjin10/edgevibe/actions/workflows/ci.yml)

Write a Cloudflare Worker in a `.edge` file. EdgeVibe checks the route contract, storage bindings, platform dependencies and bundle budget, then emits one Fetch module that runs on workerd, Node 26.15.1 and Bun. Its request handlers are Effect 4 programs. Socket-free tests supply the same services from memory.

```vibe
worker Greetings {
  compatibilityDate "2026-10-01";
  maxBundleKb 250;
}
binding KV MESSAGES
schema error Missing { id: string }

route GET "/hello/:id" (path: { id: string }) -> string ! Missing @ 404 {
  const text = try (try env.MESSAGES).get(path.id)
  if (text === null) throw new Missing({ id: path.id })
  return text
}
```

## Run the examples

From the repository root with Node 26.15.1 and Bun 1.4.5 installed, run the following commands.

```sh
npm ci
npm test
node test/parity.mjs memory
node test/parity.mjs node
bun test/parity.mjs bun
node test/parity.mjs workerd
node test/summarize.mjs
```

`npm test` builds both examples. The four contract runners each dispatch 15 requests against those same bytes. The summary checks each runtime name, request count, current Worker digest and the median of the seven fresh in-memory runs. The archived sandbox measurements cover the earlier 12-request contract. The workerd run launches Miniflare, initializes D1, writes KV entries and R2 objects, streams binary data back and dispatches a scheduled event. All test data and credentials are local fixtures.

| Example | Requests and storage |
| --- | --- |
| [Shortlinks](examples/shortlinks.edge) | Create a link, follow a redirect and read click counts. A D1 primary key enforces uniqueness. KV caches the destination. A cron removes analytics older than one day. |
| [Asset Vault](examples/asset-vault.edge) | Upload up to 64 KiB, address R2 bytes by SHA-256, sign KV metadata with HMAC-SHA256 and stream the verified object. |

## CLI

```sh
node bin/edgevibe.mjs lower examples/shortlinks.edge
node bin/edgevibe.mjs check examples/*.edge
node bin/edgevibe.mjs build examples/asset-vault.edge
node bin/edgevibe.mjs inspect examples/asset-vault.edge
node bin/edgevibe.mjs prompt
```

A single entry builds to `dist/worker.js`. Multiple entries build into `dist/<stem>/`. Each directory contains the Worker, its type declarations, Wrangler configuration, memory adapter and a manifest with raw size, gzip size and SHA-256. The package can be installed from an `npm pack` tarball.

See the [language guide](docs/language.md), [sandbox measurements](docs/evidence/README.md) and [coding-agent skill](SKILL.md).

## Tested diagnostic

<!-- smithers:examples -->
- A handler cannot use an undeclared binding. The compiler reports `EV1004`. [Test](https://github.com/roninjin10/edgevibe/blob/main/test/docs.test.mjs#L23)
<!-- tests e9c5df9bc714388b8360cc6ae212b524507eeb8099f6fb3788a101cbe51e35b9 -->
<!-- /smithers:examples -->

[Refresh this example](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing the test.
