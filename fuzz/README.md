# Fuzzing

Three seeded fuzz targets. Each prints its seed, so a failure reproduces with `--seed`.

```sh
bun fuzz/differential.ts [--iterations N] [--seed S] [--oracle <path>]   # needs `lake build` in verify/lean
bun fuzz/protocol.ts     [--iterations N] [--seed S]
bun fuzz/mdx.ts          [--iterations N] [--seed S]
```

| Target | Input | Oracle | Fails when |
| --- | --- | --- | --- |
| `differential.ts` | Code-unit strings biased toward every branch boundary, plus mutations of valid hosts, paths, and sizes. `--iterations` is per function; 13 functions are covered. | `webui-lean-ref`, the executable built from the Lean definitions the theorems are about | TypeScript and Lean disagree on any vector |
| `protocol.ts` | Raw HTTP and WebSocket handshakes against a live server: forged `Host`, `Origin`, and token, hostile paths, wrong methods, malformed and oversized bodies, garbage framing | `predict`, a restatement of the contract in [SAFETY.md](../SAFETY.md) that imports nothing from `src/` | A status differs from the contract, a 5xx appears, the token leaks, a hardening header is missing, an unauthorized request yields a signal or moves liveness, or the server stops answering |
| `mdx.ts` | Adversarial MDX documents built from hostile fragments, truncated, repeated, and deeply nested | Structural properties | `compileMdx` returns a module that does not parse, a title leaves its element, a failed compile leaves a server behind, or `extractTitle` goes superlinear |

## What the differential target covers

`escapeHtml`, `tokensEqual`, `asciiLower`, `isRebindSafeName`, `displayHost`, `isAllowedHost`, `isAllowedOrigin`, `parseIndex`, `classifyRoute`, `authorize`, `livenessStep`, `createSignalQueue` (operation sequences), and `parseWindowSize`.

The Lean model works on lists of UTF-16 code units, which is what `charCodeAt` gives the TypeScript. Lone surrogates and non-ASCII units go through both sides unchanged.

## Signal waiters

Run `bun run verify:lean` and then `bun fuzz/differential.ts --iterations 1000 --seed 24301`. Two fixed schedules and one seeded schedule per 100 iterations (rounded up) each produce two `signalWaiters` vectors. The example runs 12 schedules and should report 24 waiter vectors with zero mismatches. Replay the printed schedule seed with `bun fuzz/differential.ts --iterations 1 --seed 24301`, replacing 24301 as needed. Both fixed schedules always run.

Each turn interleaves wait, push, shift and drain on two real queues. Lowercase `w p s d` acts on the first queue and uppercase on the second. A single microtask checkpoint after each turn observes callbacks without awaiting any waiter. Each queue's projected trace goes to Lean independently. The check compares the size, refusal count and ordered lists of resolved and pending registration IDs at every checkpoint. The existing queue target separately checks payload delivery.

The Lean invariant covers arbitrary finite traces for one queue. The paired schedules test isolation and promise timing in Bun. They do not prove scheduling fairness or bound how long a caller may wait without a successful push.

## CI

`.github/workflows/fuzz.yml` runs all three on every push and pull request with a fixed seed, and nightly at 20 times the size with a time-derived seed.
