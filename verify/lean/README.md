# Lean 4 suite

Machine-checked models of the pure security core, on Lean `4.35.0` with no dependencies beyond core Lean.

Run all three commands from the repository root with the [pinned Lean toolchain](lean-toolchain), Python 3 and Bun available. The subshell keeps the working directory at the root for the audit and comparison.

```sh
(cd verify/lean && lake build --wfail)
python3 verify/lean/audit.py
bun fuzz/differential.ts
```

The build checks the proofs and creates the oracle. The [audit](audit.py) checks the axioms used by the proofs. The [comparison](../../fuzz/differential.ts) checks the TypeScript results against that oracle.

| Module | Models | What is proved |
| --- | --- | --- |
| `Digits` | the digit loop shared by `parseIndex` and `parseEdge` | Accepted input is digits only; the value is bounded by the digit count |
| `Escape` | `escapeHtml`, `HTML_ENTITIES` | Output has no `<`, `>`, `"`, `'`; escaping is injective; growth is at most sixfold |
| `Token` | `tokensEqual` | The full-length accumulator loop accepts exactly the identical token; the accumulator fits in 16 bits |
| `Host` | `asciiLower`, `isRebindSafeName`, `isAllowedHost`, `isAllowedOrigin`, `displayHost` | A DNS-rebinding `Host` is refused; the port must match; a cross-site `Origin` is refused; the printed URL never names a wildcard |
| `Route` | `parseIndex`, `resolvePath`, `classifyRoute` | Path confinement: only seven fixed paths or a canonical module index below the count are served; methods are gated per route |
| `Liveness` | `livenessStep` | An invariant holds in every reachable state; `closed` latches only when the last window leaves |
| `Waiters` | `createSignalQueue().wait` | Resolved and pending IDs partition registrations in order. A successful push wakes all waiters and a refused push preserves them. |
| `SignalQueue` | `createSignalQueue` | All accepted signals arrive in FIFO order within capacity. A stopped reader drains the remaining signals before EOF. Late bodies leave the queue unchanged. |
| `WindowSize` | `parseWindowSize`, `parseEdge` | Accepted sizes are two integers in 100..16384 made of digits around one `x` |
| `Session` | `authorize` composed with the three checks, as `startServer` wires them | A signal or liveness socket is accepted only with the exact token, an allowed `Host`, and a same-origin or absent `Origin` |

## How the models stay tied to the code

The Lean definitions are hand-written from the TypeScript. Two mechanisms keep them honest:

1. **Differential oracle.** `Main.lean` compiles the same definitions into `webui-lean-ref`, which answers queries on stdin. `fuzz/differential.ts` sends each vector to both the oracle and the function in `src/` and fails on any disagreement.
2. **Concrete theorems.** Each module ends with theorems proved by `decide` on real inputs (`</title><script>`, `evil.com:8080`, `/__mdx__/../0.js`), so a model that drifted into vacuity would fail to build.

## Audit

`audit.py` rejects `sorry`, `admit`, `axiom`, `native_decide`, `unsafe`, `implemented_by`, and `opaque` anywhere in the suite, allows `partial` only for the oracle's stdin loop in `Main.lean`, and runs `#print axioms` on every theorem. Only Lean's three standard axioms (`propext`, `Classical.choice`, `Quot.sound`) are accepted.
