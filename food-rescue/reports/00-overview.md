# Ahaar backend: reports

Generated 2026-12-01T05:34:33.424Z on Node v24.15.0 (commit 9821340). Everything below is produced by `npm run report` from the code as it is now: tests are run, a live server is probed and benchmarked, and the demo rescue is replayed to pull the product's own reports. Re-run it after any change.

## Scoreboard

| Measure | Result |
|---|---|
| Automated tests | 60 of 60 pass (node-engine.test.mjs: 3, server.test.mjs: 11, local-backend.test.mjs: 6, hardening.test.mjs: 25, live.test.mjs: 7, security.test.mjs: 8) |
| Engine checks inside the browser suite | 44 |
| Code coverage (server and shared engine) | 92.8% of lines, 80.1% of branches, 86.6% of functions |
| Live security probes | 54 of 54 behave as designed |
| Sign-in cost (scrypt, deliberate) | 91 ms average |
| State poll that finds nothing new | 4,377 requests per second, p95 8.9 ms (24 concurrent callers) |
| Full state snapshot (ops, the largest) | 0.49 ms to build, 24 KB (3.7 KB gzipped) |
| Save of the whole state | 1.12 ms at demo size; 813 ms at 4,001 listings |
| Audit chain check after one new entry | 0.03 ms at 72,033 entries (was 469 ms) |


## The reports

| Report | What it answers |
|---|---|
| [Design](#design) | What was built: architecture, modules, request lifecycle, data model, state and clock, persistence, accounts, audit |
| [Improvements](#improvements) | What changed in this hardening pass, how each problem was found, what it fixed, which test proves it |
| [Tests](#tests) | Every automated test, coverage by file, the engine checks |
| [Security](#security) | Control matrix, live probe results, and the risks that remain |
| [Performance](#performance) | Latency, throughput, sizes, how costs grow with history, and where the limits are |
| [API](#api) | Every endpoint with its roles, plus the error format |
| [Operations](#operations) | Operations product reports from a replayed rescue (ESG, Schedule II, audit), and the runbook |
| [Roadmap](#roadmap) | What to do next, in order, and what is deliberately not solved |


Raw data behind these pages is in `reports/data/`: `overview.json`, `esg.json`, `schedule-ii.csv`, `audit-export.json`, `metrics-sample.json`, `bench.json`, `summary.json`.

> The numbers describe this machine (Intel(R) Core(TM) i5-14450HX, 16 threads, 23.6 GB, Windows_NT 10.0.26300) running client and server in one process over loopback. They are a baseline to compare future changes against, not a promise about any host.
