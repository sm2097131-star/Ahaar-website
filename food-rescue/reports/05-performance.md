# Performance report

Measured by `npm run bench` (also run as part of `npm run report`): the real server, started in demo mode with an in-memory database and rate limits switched off, driven over loopback HTTP by a client in the same process. Machine: Intel(R) Core(TM) i5-14450HX, 16 threads, 23.6 GB, Windows_NT 10.0.26300, Node v24.15.0.

## Latency and throughput

| Operation | Load | Throughput | avg ms | p50 | p95 | max |
|---|---|---|---|---|---|---|
| Sign-in (scrypt, deliberate cost) | 16 sequential | 10.9/s | 91.4 | 91.3 | 108.8 | 108.8 |
| State poll, nothing changed | 3,000 requests, 24 at once | 4,377/s | 5.45 | 4.88 | 8.93 | 22.2 |
| Mutation returning the ops snapshot | 300 requests, 8 at once | 257/s | 30.60 | 28.56 | 57.87 | 82.5 |
| Static file, compressed, cached | 1,000 requests, 16 at once | 1,203/s | 13.14 | 8.87 | 43.14 | 59.2 |


Reading it: a browser polls once a second, so at these rates one server thread could answer about **4 thousand idle clients** if polling were all it did. Real traffic is a mix, a real network adds latency, and here the client shares the machine with the server, so treat that as a ceiling for polling alone, not a capacity figure. Sign-in is slow on purpose: about 91 ms of scrypt per attempt is what makes password guessing expensive.

## State snapshots (what the browser receives when something changed)

| Role | Build + send ms (avg) | p95 ms | Raw size | Gzipped |
|---|---|---|---|---|
| donor | 0.59 | 1.16 | 9.1 KB | 2.3 KB |
| courier | 0.35 | 0.51 | 4.8 KB | 1.7 KB |
| hub | 0.36 | 0.59 | 5.8 KB | 1.7 KB |
| ops | 0.49 | 0.77 | 24 KB | 3.7 KB |


Snapshots are built per request from the live state and cut down to what the role may see. Lists are capped (150 listings and assignments for donors, couriers and hubs; the latest 300 audit entries and the live listings for ops), which is why a donor's poll stops growing past a point.

## Other server work

| Operation | avg ms | p95 | max | Note |
|---|---|---|---|---|
| Clock tick (runs every second) | 0.030 | 0.020 | 1.76 | at demo size |
| Save of the whole state | 1.79 | 4.76 | 7.15 | 37 KB state |
| Full audit-chain check | 1.86 | 5.04 | 6.98 | 18 entries |
| Backup (VACUUM INTO) | 1,694.3 | 2,633.9 | 2,633.9 | measured with a 43.8 MB state; includes saving it first |
| Whole demo rescue (scenario + 6 clock steps) | 204 |  |  | 7 HTTP calls, ends with the food delivered and the record locked |


## How costs grow with history

The state is one JSON document held in memory and written whole, so cost depends on how much history it holds. This table pads the state with copies of the finished rescue (each with its real, hash-chained audit entries; the copies are synthetic but size, not meaning, is what these costs depend on) and measures again.

| Extra listings | Audit entries | State | Save ms | Full chain check ms | Chain check after 1 new entry ms | Ops poll ms | Ops poll size |
|---|---|---|---|---|---|---|---|
| 0 | 18 | 0.0 MB | 1.1 | 1.5 | 0.12 | 5.0 | 36 KB |
| 250 | 4,523 | 2.8 MB | 53.9 | 159.2 | 0.11 | 80.0 | 1,113 KB |
| 1,000 | 18,028 | 10.9 MB | 229.2 | 651.3 | 0.14 | 105.4 | 1,303 KB |
| 4,000 | 72,033 | 43.8 MB | 813.4 | 2,921.5 | 0.03 | 365.7 | 1,303 KB |


What this means:

* **Saving costs about 18.5 ms per megabyte of state and blocks the event loop while it runs.** Up to roughly 1,000 listings (10.9 MB) a save is 229 ms every few seconds, which nobody will notice. At 4,001 listings (43.8 MB) it is 813 ms: the server now widens the gap between saves instead of stalling, but this is the first limit you will reach.
* **The audit-chain check no longer grows with history** in normal operation (0.03 ms after one new entry at 72,033 entries). The periodic full re-check still costs 2,922 ms at that size, once a minute at most.
* **Polls stay bounded** because snapshots are capped: the ops snapshot stops near 1,303 KB however long the history gets.
* **When to act:** a city cluster doing a few hundred rescues a day reaches 1,000 listings in days and 4,000 in weeks. Before then, move finished listings and old audit entries out of the live state into their own tables (the roadmap's first item). Until then, raw size is a monitoring question: watch `state.bytes` and the `persist` timer in `/api/admin/metrics`.

## Front-end weight

39 files (scripts, styles, the page): 434 KB raw, 143 KB gzipped. The Node host compresses each file once per version and serves it from memory; Vercel and other static hosts compress at their edge.

## Server's own view of the same run

| Measure | Value |
|---|---|
| Requests counted | 5,017 |
| Latency avg / p50 / p95 / p99 / max (server-side, ms) | 2.37 / 1 / 10 / 50 / 1868.22 |
| Process memory at the end of the run | 496.7 MB resident, 97 MB JavaScript heap, with a 43.8 MB state in memory. Resident memory is several times the state size (copies made while saving, compressing and building snapshots), so size the host for the state you expect to reach, not for the file size |


Percentiles from the server are upper bounds of fixed buckets (1, 2, 5, 10, 25, 50, 100, 250 ms and so on), so they read coarser than the client-side numbers above.
