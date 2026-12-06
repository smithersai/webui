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

## CI

`.github/workflows/fuzz.yml` runs all three on every push and pull request with a fixed seed, and nightly at 20 times the size with a time-derived seed.
