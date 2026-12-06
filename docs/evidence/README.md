# Portability measurements

Each runner verified the SHA-256 of each Worker before executing the shared HTTP contract. A second set of assertions dispatched the cleanup cron and rejected tampered asset metadata. The workerd runner used Miniflare 4.20260730.0 with real local KV, R2 and D1 bindings.

| Worker | Raw bytes | Gzip bytes | SHA-256 |
| --- | ---: | ---: | --- |
| shortlinks | 194963 | 66081 | 56936be451ac79d7a1a01c8122c0d29fea168a3316e321466b41a991b2228a35 |
| asset-vault | 139014 | 46584 | 135304e0fe8364bb7d7266a96d34ee96887863624b3297f897d46bfbe6124fd7 |

| Runtime | Engine | 12 requests (ms) | Warm p50 (ms) | Warm p95 (ms) |
| --- | --- | ---: | ---: | ---: |
| [memory](memory.json) | v24.22.2 | 55.579 | 0.844 | 1.216 |
| [node](node.json) | v24.22.2 | 70.754 | 1.686 | 2.146 |
| [bun](bun.json) | 1.4.4 | 42.724 | 1.183 | 1.897 |
| [workerd](workerd.json) | 1.20261203.1 | 88.636 | 3.676 | 8.346 |

| workerd timing (ms) | Miniflare ready | First dispatch after ready | Launch through first response |
| --- | ---: | ---: | ---: |
| shortlinks | 265.664 | 20.405 | 286.093 |
| asset-vault | 162.862 | 6.09 | 168.983 |

Startup is measured from Miniflare construction. First dispatch measures one HTTP round trip to an unmatched path after the runtime reports ready. Both measurements include host overhead. Warm latency measures GET /stats/manual through response decoding, including two SQLite queries. The reported p50 and p95 are the 13th and 24th sorted observations out of 25. Memory contract time excludes module loading, schema setup and test-runner startup.

The checked-in records were produced inside a 4-vCPU Cloudflare Sandbox. Reproduce with npm test, then run node test/parity.mjs for memory, node and workerd, and bun test/parity.mjs bun. Run node test/summarize.mjs to compare the hashes and write this table to dist/evidence. GitHub Actions uploads the binaries alongside its own measurements.
