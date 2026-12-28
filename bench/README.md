# Benchmarks

`bench/run.ts` measures the production code in `src/` and refuses to report a
time for an operation that returned the wrong answer.

```sh
bun bench/run.ts                    # 10 interleaved rounds
bun bench/run.ts --quick            # 3 rounds, for CI
bun bench/run.ts --rounds 25        # 1..1000
bun bench/run.ts --json out.json    # also write full results as JSON
bun bench/run.ts --self-test        # prove the parity gate is live (exits 0 when it is)
bun bench/run.ts --inject-mismatch  # corrupt one expectation; the run must exit 1
```

Exit status is `0` only when every parity check passed. No result file is
committed: numbers quoted in the root README come from a recorded run.

Run `bun --bun vitest run test/bench-plan.test.ts` to check the large MDX
fixture without starting the benchmark servers. The test reproduces the
`duplicate-layout` error from repeating the whole plan and verifies that
repeating its Markdown under a single layout compiles successfully.

## Benchmarks

| Name | Operation | Path |
| --- | --- | --- |
| `compile-mdx-small` | `compileMdx` on `examples/plan/plan.mdx` | warm |
| `compile-mdx-large` | `compileMdx` on one plan layout with its Markdown body repeated to at least 64 KiB | warm |
| `shell-render` | `renderShell` + `escapeHtml` on a hostile 4 KiB title | warm, batched |
| `route-authorize` | `classifyRoute` + `isAllowedHost` + `isAllowedOrigin` + `tokensEqual` + `authorize` over a fixed 32-request corpus | warm, batched |
| `server-startup-cold` | `startServer` → first `GET /` → `stop()` on a fresh server | cold |
| `http-get-shell-warm` | `GET /` on one long-lived server | warm |
| `signal-roundtrip` | authenticated `POST /__signal__` → `drainSignals()` | warm |
| `cli-cold-start` | spawn `bun src/bin.ts --help` to exit | cold process |

## Method

- **Warmup.** Each benchmark runs a fixed number of discarded samples before round 1.
- **Interleaved rounds.** Every round runs every benchmark. Round `r` starts at
  benchmark `r mod 8`, so slow drift (thermal, noisy neighbours, GC pressure)
  is spread across all benchmarks instead of landing on whichever ran last.
- **Cold and warm are separate benchmarks.** `server-startup-cold` and
  `cli-cold-start` build a new server or process per sample; the others reuse
  warmed state.
- **Batching.** Micro-benchmarks time a batch of operations per sample (the
  `Batch` column) and report time per operation. One `route-authorize`
  operation is one pass over the whole corpus.
- **Clock.** `Bun.nanoseconds()`.
- **Statistics.** Over all samples of all rounds: n, min, median, mean (JSON
  only), p95, p99, IQR (p75 − p25), max, and ops/s computed from the median.
  Percentiles are nearest-rank: the value at rank `ceil(p/100 · n)` of the
  sorted samples, so each one is an observed sample. Mean, IQR and ops/s are
  derived.

## Parity gate

Every measured operation's output is checked, outside the timed region,
against an expectation computed another way:

| Benchmark | Expectation |
| --- | --- |
| `compile-mdx-*` | byte-equal to a reference compile made at startup; contains `export default` |
| `shell-render` | `escapeHtml` equals an independent `switch`-based char loop; the shell holds exactly that escape inside `<title>`, three `<script` tags, one `</title>` |
| `route-authorize` | route and verdict for each request equal a hand-written table |
| `server-startup-cold`, `http-get-shell-warm` | status 200; body byte-equal to `renderShell` for that server's token |
| `signal-roundtrip` | status 200; exactly one signal drained, carrying the posted id and payload |
| `cli-cold-start` | exit code 0; stdout names the `render` command |

One mismatch prints `PARITY MISMATCH <benchmark>: <reason>` and the run exits
`1`. `--self-test` runs a child with one corrupted expectation and passes only
if that child exits `1` and names the mismatch.
