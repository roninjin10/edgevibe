# Portability measurements

These four [JSON records](.) came from one 4-vCPU Cloudflare Sandbox. One build produced the two modules tested in every row. The harness hashes the file before each run and asserts status, headers, JSON payloads and downloaded bytes. In separate checks it seeds an expired analytics row, dispatches the cron and tampers with signed KV metadata.

| Worker | Raw bytes | Gzip bytes | SHA-256 |
| --- | ---: | ---: | --- |
| Shortlinks | 195,058 | 66,112 | `53e49388f0dac5b56dee21189a117f9a7fb2c589a66c78fe3d5f44e267533c96` |
| Asset Vault | 139,109 | 46,618 | `f6972704c1bf48785ad1af107cef44218cd3f6fd693a3ef2d48ba5a612eac93e` |

| Runtime | 12-request contract (ms) | GET /stats/manual p50 (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| [In-memory Effect layers](memory.json) | 46.711 | 0.764 | 0.984 |
| [Node 24.22.2 HTTP](node.json) | 96.759 | 2.161 | 2.736 |
| [Bun 1.4.4 HTTP](bun.json) | 78.825 | 1.933 | 3.404 |
| [Miniflare / workerd](workerd.json) | 130.309 | 7.534 | 11.736 |

Miniflare 4.20260730.0 ran workerd 1.20261203.1 with compatibility date 2026-10-01. Construction through first completed HTTP response took 437.152 ms for Shortlinks and 212.027 ms for Asset Vault. These cold timings include Miniflare startup, process launch and dispatch. Warm timings include the client boundary, two SQLite queries and response decoding. Percentiles are the 13th and 24th sorted observations out of 25. The memory contract excludes module loading, schema setup and test-runner startup.

Run `npm test`, then `node test/parity.mjs memory`, `node test/parity.mjs node`, `bun test/parity.mjs bun` and `node test/parity.mjs workerd`. Each invocation writes a fresh record in `dist/evidence/`. The CI artifact includes the exact modules measured on that runner. Latency varies with hardware and host load.
