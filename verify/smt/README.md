# SMT suite

Z3 proofs about the pure security core of the render server: `src/security.ts`, `src/route.ts`, `src/liveness.ts`, `src/signals.ts`, and the two closures in `src/server.ts` that call them (`receiveSignal`, `onSocket`).

```sh
python3 verify/smt/run_smt_suite.py              # pins + on-disk drift + solve everything
python3 verify/smt/run_smt_suite.py --check      # pins + on-disk drift only, no solver
python3 verify/smt/run_smt_suite.py --self-test  # negative controls
python3 verify/smt/run_smt_suite.py --list       # every claim in plain English
z3 verify/smt/proofs/tokens_equal_iff_all_units_equal.smt2   # replay one proof by hand
```

Requirements: Python 3 standard library and `z3` on `PATH`. Last verified with Z3 4.8.12 and Python 3.11.

## What a run checks

| Check | Count | Expected |
| --- | --- | --- |
| Theorems in `proofs/*.smt2` (hypotheses plus the negated claim) | 54 | `unsat` |
| Vacuity checks in `proofs/vacuity/*.smt2` (hypotheses only) | 42 | `sat` |
| Source pins in `model_pins.json` | 25 | hash match |
| Negative controls (`--self-test`): known-false models | 4 | `sat` |

The 12 theorems without a vacuity file have no hypotheses.

## What is proved

| Area | Production code | Claims |
| --- | --- | --- |
| Token comparison | `tokensEqual` | The fold is zero exactly when all 64 code units match; the int32 accumulator never leaves 16 bits; a mismatch cannot be cancelled later. |
| HTML escaping | `escapeHtml`, `HTML_ENTITIES`, `renderShell` | No emitted unit is `<`, `>`, `"`, or `'`; `&` only starts a table entity; entities are well-formed; the encoding is prefix-free, so injective. |
| Case folding | `asciiLower` | Idempotent; no A-Z in the output; only ASCII letters change; no non-ASCII unit folds onto an ASCII letter. |
| Host names | `isRebindSafeName`, `isDottedDigits`, `isBracketedIpv6`, `isAllowedHost`, `isAllowedOrigin` | An accepted non-`localhost` name of up to 16 units has no g-z, A-Z, `-`, or `_`; the three accepted classes are disjoint; brackets appear only at the ends; an `https` or `null` origin never matches. |
| MDX index | `parseIndex`, `resolvePath` | Accepted indices are ASCII digits only, exact in float64, below 10^6, injective, and a served index is a valid array position. |
| Window size | `parseEdge`, `parseWindowSize` | An accepted edge is digits only and within `windowMin`..`windowMax`, so it cannot carry an extra browser flag. |
| Liveness | `livenessStep`, `onSocket` | An inductive invariant holds; `closed` and `ever` never reset; `closed` fires only when the last socket leaves. |
| Signal queue | `push`, `shift`, `drain`, `receiveSignal` | Length stays within capacity; accepted minus delivered equals buffered; refusal happens only when full; buffered bytes are bounded. After shutdown a late body cannot refill the queue. |
| Request gate | `authorize`, `classifyRoute`, `receiveSignal`, `normalizeSignalName` | A signal is accepted only for a POST with an allowed Host, a same-origin Origin, and the session token; a foreign origin cannot probe the token; the body and name limits hold. |

## Drift guards

The suite fails closed. Each of these exits 1:

- **Source pin mismatch.** `model_pins.json` maps `src/<file>.ts::<name>` to the first 16 hex digits of the SHA-256 of that function's or constant's exact source text. Any edit inside a pinned span, including whitespace, fails the suite.
- **Model no longer matches the source.** The generator parses limits, the entity table, character-code bounds, and control-flow shapes out of the pinned spans. If an expected pattern is gone, generation stops.
- **Proof file drift.** The committed `.smt2` files must byte-match the generator output. Missing, extra, and edited files all fail.
- **Solver.** A missing `z3`, a timeout, `unknown`, `sat` for a theorem, or anything but `sat` for a vacuity check.
- **Pin file.** A missing pin file, a missing key, or a stale key.

## After changing a pinned function

1. Read the claims that cite the function (`--list`) and decide whether each still describes the code.
2. Update the model or the patterns in `run_smt_suite.py` if the code shape changed.
3. Run `python3 verify/smt/run_smt_suite.py --write` to regenerate `proofs/`.
4. Run `python3 verify/smt/run_smt_suite.py --update-pins` to record the new hashes.
5. Run the full suite and `--self-test`.

## Scope

The models cover one code unit, one transition, or one bounded string at a time. Bounds: token length 64 units, host names up to 16 units, index and edge strings up to their digit limits. Unbounded-length statements about the same functions are proved in `verify/lean/`. The SMT models are hand-written from the source, not extracted from compiled code; the pins and parsed constants are what tie them to it.
