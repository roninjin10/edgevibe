# Portability measurements

Each runner verified the SHA-256 of each Worker before executing the shared HTTP contract. A second set of assertions dispatched the cleanup cron and rejected tampered asset metadata. The workerd runner used Miniflare 5.20261216.0 with real local KV, R2 and D1 bindings.

| Worker | Raw bytes | Gzip bytes | SHA-256 |
| --- | ---: | ---: | --- |
| shortlinks | 195998 | 66562 | 16ab27b172a04ef278ec3791650aef02a89f6115b7cf4574250936c8ccc8e6a5 |
| asset-vault | 139781 | 46893 | 62d619503d2907c850cacebae9008e5e80cc2b66db1a8ad30fcfd605c2a4ecfa |

| Runtime | Engine | 12 requests (ms) | Warm p50 (ms) | Warm p95 (ms) |
| --- | --- | ---: | ---: | ---: |
| [memory](memory.json) | v26.15.1 | 39.987 | 0.622 | 0.884 |
| [node](node.json) | v26.15.1 | 68.706 | 1.548 | 2.436 |
| [bun](bun.json) | 1.4.5 | 40.809 | 1.132 | 2.204 |
| [workerd](workerd.json) | 1.20261217.1 | 102.386 | 4.32 | 6.677 |

| workerd timing (ms) | Miniflare ready | First dispatch after ready | Launch through first response |
| --- | ---: | ---: | ---: |
| shortlinks | 236.136 | 24.592 | 260.748 |
| asset-vault | 158.073 | 5.274 | 163.369 |

Seven further in-process contracts each started with fresh KV, R2 and SQLite stores in the initialized process. Median for all 12 requests was 5.355 ms. The memory JSON includes every sample.

Startup is measured from Miniflare construction. First dispatch measures one HTTP round trip to an unmatched path after the runtime reports ready. Both measurements include host overhead. Warm latency measures GET /stats/manual through response decoding, including two SQLite queries. The reported p50 and p95 are the 13th and 24th sorted observations out of 25. Memory contract time excludes module loading, schema setup and test-runner startup.

The checked-in records were produced inside a 4-vCPU Cloudflare Sandbox. Reproduce with npm test, then run node test/parity.mjs for memory, node and workerd, and bun test/parity.mjs bun. Run node test/summarize.mjs to compare the hashes and write this table to dist/evidence. GitHub Actions uploads the binaries alongside its own measurements.
