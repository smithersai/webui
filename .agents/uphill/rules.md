# Rules

Uphill writes these rules from each metric's `description`. Write code that meets them. `uphill` scores each metric against its target, and `uphill --compare HEAD --compact` lists what a change made worse.

## Safety

Trust-boundary discipline in the render server, from SAFETY.md and AGENTS.md.

- Keep SAFETY.md in step with src/. Every security-relevant operation has a registry row with a matching signature.
- Back SAFETY.md registry rows with a Lean theorem, an SMT proof, or a fuzz target instead of a test or a written argument. At least 60.
- Never use eval, new Function, innerHTML, outerHTML, document.write, or dangerouslySetInnerHTML in production src/.
- Remove `any` from production src/. Narrow unknown input with type guards instead. At most 0.

## Verification & Tests

Lean 4 proofs, pinned SMT proofs, fuzz targets, and unit and integration tests.

- Never commit sorry, admit, or axiom in verify/lean/**/*.lean. Close every proof.
- Add Lean 4 theorems in verify/lean/ for each pure function on a trust boundary. At least 150.
- Add pinned SMT-LIB2 proofs in verify/smt/proofs/ for bit-precise claims about src/. At least 60.
- Pin the source of every function an SMT model describes in verify/smt/model_pins.json. At least 30.
- Give every production module in src/ a sibling *.test.ts (AGENTS.md "Tests live next to source"). At least 100.
- Add unit and integration tests next to the source they cover. At least 150.
- Add a seeded fuzz target in fuzz/ for each parser or protocol surface. At least 4.

## Style & Footprint

AGENTS.md conventions and file size limits that keep the server auditable.

- Keep production files in src/ focused. Split a file before it passes 300 lines. At most 300.
- Keep production lines in src/ at or below 120 characters.
- Resolve TODO, FIXME, XXX, and HACK markers in production src/ instead of deferring work.
- Put a JSDoc block on every public export in src/ (AGENTS.md "JSDoc on every public export"). At least 100.
- Use `type` instead of `interface` and `as const` objects instead of `enum` in src/.

## Documentation

Link integrity across the Markdown files that are the project's contract.

- Fix broken relative links in README.md, SAFETY.md, SKILL.md, AGENTS.md, and the README files under verify/, bench/, and fuzz/.
