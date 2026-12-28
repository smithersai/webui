# smithers-webui — Project Conventions

Follow the [Uphill rules](.agents/uphill/rules.md), which `uphill rules --write` rewrites from each metric's description: @.agents/uphill/rules.md

> Update this file when a correction or convention emerges during development.

## Stack

- **Bun** runtime — `Bun.serve`, `Bun.build`, `Bun.spawn`. Don't reach for Node `http`/`fs` if Bun has it.
- **TypeScript strict** — `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`.
- **incur** for the CLI surface — schemas + MCP + skill discovery for free.
- **Vitest** for tests.

## TypeScript Conventions

- `type` over `interface`.
- No `enum` — use `as const` objects.
- No `readonly` on type properties.
- `exactOptionalPropertyTypes` is on. `foo?: string | undefined`, not `foo?: string`.
- Classes only for errors; everything else is factory functions.
- `const` generic modifier on Zod-schema-accepting functions to preserve literal types.
- camelCase generics (`<const args extends z.ZodObject<any>>`), not `<T>`.
- Short variable names — `options` not `serveOptions`, `fn` not `callbackFunction`.
- No redundant type annotations — let the return type carry it.
- Skip braces for single-statement `if`/`for`.
- Destructure when reading multiple properties.

## Documentation

- README is the contract. Update it before / alongside implementation, not after.
- SKILL.md is for agents. Treat it as a runtime artifact — it ships in the published package.
- JSDoc on every public export.

## Testing

- Vitest. Snapshot tests for deterministic outputs (TOON, MDX → HTML).
- Tests live next to source as `*.test.ts`.
- Type tests in `*.test-d.ts` using `expectTypeOf`.

## Layout

```
bin.mjs                    ← npm bin shim (`#!/usr/bin/env bun` → `./src/bin.ts`)
src/
├── bin.ts                 ← CLI entry, calls Cli.serve(); wires SIGINT / SIGTERM to an abort signal
├── index.ts               ← public API exports
├── types.ts               ← RenderOptions, RenderEvent, BrowserChoice, Platform
├── render.ts              ← render command event generator
├── server.ts              ← Bun.serve wiring: gate → route → handler
├── security.ts            ← pure security primitives: escapeHtml, token, Host / Origin checks, LIMITS
├── route.ts               ← classifyRoute, parseIndex, authorize (the closed route set and the gate)
├── liveness.ts            ← livenessStep, the window-liveness state machine
├── signals.ts             ← createSignalQueue, the bounded FIFO between the handler and the stream
├── shell.ts               ← renderShell, renderClient, and the browser-side module sources
├── bundle.ts              ← MDX compile, title extraction, and layout bundling
├── browser.ts             ← open browser in app mode
└── runtime/
    ├── index.ts           ← signal(name, payload?) browser-to-agent callback
    └── ui/                ← shadcn-style components (Badge.tsx, Button.tsx, Card.tsx, index.ts)
test/raw.ts                ← raw-socket HTTP client for tests and fuzzers (forges Host / Origin)
verify/lean/               ← Lean 4 models + proofs, `Main.lean` oracle, `audit.py`
verify/smt/                ← `run_smt_suite.py`, `proofs/*.smt2`, `model_pins.json`
fuzz/                      ← differential.ts, protocol.ts, mdx.ts
bench/run.ts               ← benchmarks with a parity gate
scripts/                   ← check-safety-audit.py, gates.sh, publish.mjs
SAFETY.md                  ← the safety audit registry
```

## Verification commands

```sh
bun run check:types        # tsc --noEmit
bun run test:run           # vitest run, under Bun (`bun --bun`), so no integration test is skipped
bun run example:plan       # render examples/plan/plan.mdx
bun run check:safety       # SAFETY.md zero-drift audit
bun run verify:smt         # pinned SMT suite (needs z3)
bun run verify:lean        # Lean proofs + axiom audit (needs elan)
bun run gates              # every gate, as CI runs them
```

## Security-relevant changes

- `src/security.ts`, `src/route.ts`, `src/liveness.ts`, and `src/signals.ts` are pure, synchronous, and free of I/O. Keep them that way: each function has a Lean model, an SMT model, and a differential fuzz target.
- A change to a pinned function fails `verify/smt` until the models are re-reviewed and re-pinned. Follow `verify/smt/README.md`; never re-pin without reading the claims.
- A change that adds, removes, or moves a security-relevant operation fails `scripts/check-safety-audit.py`. Update the row in `SAFETY.md` and point it at evidence that covers the change.
- A change to a modelled function's behavior must change the Lean definition in the same commit, or `fuzz/differential.ts` fails.
- Every response goes through `respond` in `src/server.ts`, so it carries the hardening headers. Never add a CORS header.
- Parse untrusted strings with a loop over `charCodeAt` or a single-character pattern. No regular expression with a nested or adjacent quantifier may touch untrusted input.

## Content vs. layout

- All user-visible prose goes in `.mdx`. Never inline content into `.tsx`.
- This is a contract enforced by the skill — code in this repo should follow it too in examples.

## Long-running commands

- `render` is a long-running streaming command. Use `async *run` from incur.
- Yield `RenderEvent` objects (`served`, `opened` / `open_failed`, `signal`, `closed`) so agents can parse with `--format jsonl`.

## Background-friendliness

- Always log structured events to stdout. The skill spawns us with `> /tmp/log 2>&1 &`, so anything stderr goes the same place.
- Handle SIGINT / SIGTERM cleanly — close the server, let the browser process detach.

## Stdin is the primary input

- The canonical agent pattern is `… | smithers-webui render` (or a heredoc). Agents pay for tool calls; piping keeps render to one Bash call and avoids leaving a temp `.mdx` file behind.
- `--content <path>` exists only for MDX that was already on disk before the agent ran.
- The CLI auto-detects a piped stdin (`!process.stdin.isTTY`) and reads it. If neither stdin nor `--content` is provided, render emits a clear error event and exits.
- When updating SKILL.md or examples, lead with the stdin form. The `--content` form is a fallback; never the headline.
