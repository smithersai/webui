#!/usr/bin/env python3
"""Enforce complete, up-to-date safety audit coverage in SAFETY.md.

Run from the repository root:

    python3 scripts/check-safety-audit.py             # exit 0 or 1
    python3 scripts/check-safety-audit.py --stats     # coverage and proof-tier summary
    python3 scripts/check-safety-audit.py --dump-json # machine-readable scan output
    python3 scripts/check-safety-audit.py --self-test # embedded regression tests

What this linter enforces
-------------------------
1. Every production TypeScript file under `src/` (tests excluded) is lexed.
   Comments are dropped; string and template literal text is kept apart from
   code, so a `fetch(` inside the browser bootstrap template is classified as
   emitted browser code, not as a server-side call.
2. Every security-relevant operation is extracted and grouped by
   `(file, enclosing function)` with an exact, sorted operation-count signature
   such as `net:response:2, parse:json:1`. The operations are listed in
   `CODE_SINKS` (server side) and `TEMPLATE_SINKS` (text the server emits).
3. Every scanned `(file, function)` must appear in `SAFETY.md` between
   `<!-- SAFETY_AUDIT_REGISTRY_START -->` and `<!-- SAFETY_AUDIT_REGISTRY_END -->`
   with:
     - an exactly matching signature, so adding even one new sink inside an
       audited function fails CI,
     - no stale or duplicate entries,
     - a tier: `[FV]` (machine-checked proof), `[FUZZ]`, `[TEST]`, or `[ARG]`,
     - evidence that resolves on disk: `lean:<theorem>` must be a theorem in
       `verify/lean/`, `smt:<name>` a file in `verify/smt/proofs/`,
       `test:<file>#<test name>` a test title in that file, `fuzz:<file>` a
       fuzz target. `[FV]` needs a `lean:` or `smt:` reference, `[FUZZ]` a
       `fuzz:` reference, `[TEST]` a `test:` reference,
     - a substantive argument (at least 25 characters).
"""

from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys
import tempfile
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
SAFETY_MD = "SAFETY.md"
REGISTRY_START = "<!-- SAFETY_AUDIT_REGISTRY_START -->"
REGISTRY_END = "<!-- SAFETY_AUDIT_REGISTRY_END -->"
SCAN_DIR = "src"
EXCLUDED_SUFFIXES = (".test.ts", ".test.tsx", ".test-d.ts", ".d.ts")
TIERS = ("FV", "FUZZ", "TEST", "ARG")
MIN_ARGUMENT = 25

# Server-side operations, matched against code with literals and comments removed.
CODE_SINKS: tuple[tuple[str, str], ...] = (
    ("net:listen", r"\bBun\.serve\s*\("),
    ("net:response", r"\bnew\s+Response\s*\("),
    ("net:ws-upgrade", r"\.upgrade\s*\("),
    ("net:server-stop", r"\bserver\.stop\s*\("),
    ("input:header", r"\.headers\.get\s*\("),
    ("input:query", r"\.searchParams\.get\s*\("),
    ("input:body", r"\breq\.(?:arrayBuffer|json|text|formData|blob)\s*\(\s*\)"),
    ("input:cli", r"\bc\.options\.[A-Za-z]+"),
    ("input:stdin", r"\b(?:Bun\.stdin|process\.stdin)\b"),
    ("parse:json", r"\bJSON\.parse\s*\("),
    ("parse:url", r"\bnew\s+URL\s*\("),
    ("parse:regex", r"\x00R\x00"),
    ("fs:read", r"\b(?:readFile|readFileSync|Bun\.file)\s*\("),
    ("fs:path", r"\bresolvePath\s*\((?=[^)]*\bopts\b)"),
    ("proc:spawn", r"\b(?:Bun\.spawn|spawn)\s*\("),
    ("proc:signal", r"\bprocess\.(?:on|once|off)\s*\("),
    ("code:bundle", r"\bBun\.build\s*\("),
    ("code:mdx-compile", r"\bmdxCompile\s*\("),
    ("code:transpile", r"\bnew\s+Bun\.Transpiler\s*\("),
    ("code:dynamic-import", r"\bimport\s*\("),
    ("code:eval", r"\b(?:eval|Function)\s*\("),
    ("crypto:random", r"\bcrypto\.getRandomValues\s*\("),
    ("time:timer", r"\b(?:setTimeout|setInterval)\s*\("),
    ("state:queue", r"\b(?:items|waiters)\.(?:push|shift|splice)\s*\("),
    ("state:liveness", r"(?<!let )(?<!const )\bliveness\s*=(?!=)"),
)

# Operations inside text the server emits (HTML shell, browser modules).
TEMPLATE_SINKS: tuple[tuple[str, str], ...] = (
    ("emit:interpolation", r"\x00INTERP\x00"),
    ("emit:script-tag", r"<script\b"),
    ("browser:fetch", r"\bfetch\s*\("),
    ("browser:websocket", r"\bnew\s+WebSocket\s*\("),
    ("browser:html-sink", r"\b(?:innerHTML|outerHTML|dangerouslySetInnerHTML|document\.write|insertAdjacentHTML)\b"),
    ("browser:eval", r"\b(?:eval|Function)\s*\("),
    ("browser:global", r"\bwindow\.__\w+__\s*="),
)

KEYWORDS = {
    "if", "for", "while", "switch", "catch", "function", "return", "else", "do", "try", "finally",
    "with", "new", "typeof", "await", "yield", "throw", "case", "in", "of",
}
REGEX_PRECEDERS = set("(,=:[!&|?{};+-*%<>~^")
REGEX_PRECEDER_WORDS = ("return", "typeof", "case", "void", "in", "of")


def lex(src: str) -> tuple[str, list[tuple[int, str]]]:
    """Split TypeScript into code and template text.

    Returns `(code, templates)`. `code` has the same length and line breaks as
    `src`, with comments and literal contents blanked and one `\\x00R\\x00`
    marker per regex literal. `templates` is a list of `(offset, text)` for
    each template literal, where every `${...}` is replaced by `\\x00INTERP\\x00`.
    """
    out: list[str] = []
    templates: list[tuple[int, str]] = []
    n = len(src)
    i = 0
    if src.startswith("#!"):
        i = src.find("\n") if "\n" in src else n
        out.append(" " * i)

    def last_code() -> str:
        j = len(out) - 1
        while j >= 0 and out[j] in " \n\t":
            j -= 1
        return out[j] if j >= 0 else ""

    def last_word() -> str:
        text = "".join(out).rstrip()
        m = re.search(r"([A-Za-z_$][\w$]*)$", text)
        return m.group(1) if m else ""

    def blank(text: str) -> str:
        return "".join("\n" if c == "\n" else " " for c in text)

    def template(start: int) -> int:
        """Lex a template literal starting at the backtick; return the index after it."""
        j = start + 1
        text: list[str] = []
        out.append(" ")
        while j < n:
            c = src[j]
            if c == "\\":
                text.append(src[j : j + 2])
                out.append(blank(src[j : j + 2]))
                j += 2
                continue
            if c == "`":
                out.append(" ")
                templates.append((start, "".join(text)))
                return j + 1
            if c == "$" and j + 1 < n and src[j + 1] == "{":
                text.append("\x00INTERP\x00")
                out.append("  ")
                j += 2
                depth = 1
                while j < n and depth > 0:
                    c2 = src[j]
                    if c2 == "`":
                        j = template(j)
                        continue
                    if c2 in "'\"":
                        k = j + 1
                        while k < n and src[k] != c2:
                            k += 2 if src[k] == "\\" else 1
                        out.append(blank(src[j : k + 1]))
                        j = k + 1
                        continue
                    if c2 == "{":
                        depth += 1
                    elif c2 == "}":
                        depth -= 1
                        if depth == 0:
                            out.append(" ")
                            j += 1
                            break
                    out.append(c2)
                    j += 1
                continue
            text.append(c)
            out.append("\n" if c == "\n" else " ")
            j += 1
        raise ValueError("unterminated template literal")

    while i < n:
        c = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            while i < n and src[i] != "\n":
                out.append(" ")
                i += 1
            continue
        if c == "/" and nxt == "*":
            end = src.find("*/", i + 2)
            end = n if end < 0 else end + 2
            out.append(blank(src[i:end]))
            i = end
            continue
        if c in "'\"":
            k = i + 1
            while k < n and src[k] != c and src[k] != "\n":
                k += 2 if src[k] == "\\" else 1
            out.append(c + blank(src[i + 1 : k]) + c)
            i = k + 1
            continue
        if c == "`":
            i = template(i)
            continue
        if c == "/":
            prev = last_code()
            if prev == "" or prev in REGEX_PRECEDERS or last_word() in REGEX_PRECEDER_WORDS:
                k = i + 1
                in_class = False
                while k < n and src[k] != "\n":
                    if src[k] == "\\":
                        k += 2
                        continue
                    if src[k] == "[":
                        in_class = True
                    elif src[k] == "]":
                        in_class = False
                    elif src[k] == "/" and not in_class:
                        break
                    k += 1
                if k < n and src[k] == "/":
                    k += 1
                    while k < n and src[k].isalpha():
                        k += 1
                    # As short as the shortest regex, `/a/`: a longer marker shifts all later code.
                    marker = "\x00R\x00"
                    out.append(marker + " " * max(0, k - i - len(marker)))
                    i = k
                    continue
        out.append(c)
        i += 1
    return "".join(out), templates


def scope_name(header: str) -> str | None:
    """Name the function a `{` opens, from the code since the previous statement boundary."""
    header = header.strip()
    m = re.search(r"\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(", header)
    if m:
        return m.group(1)
    m = re.search(r"\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>\s*$", header)
    if m:
        return m.group(1)
    m = re.search(r"(?:^|[,{;\s])(?:async\s+)?\*?\s*([A-Za-z_$][\w$]*)\s*\([^()]*\)\s*(?::\s*[^{};]+)?$", header)
    if m and m.group(1) not in KEYWORDS:
        return m.group(1)
    m = re.search(r"(?:^|[,{;\s])([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?\([^()]*\)\s*(?::[^=]+)?=>\s*$", header)
    if m:
        return m.group(1)
    return None


def scopes_by_offset(code: str) -> list[str]:
    """Map every character offset of `code` to its qualified enclosing function name.

    A `{` met inside parentheses (a parameter type literal, an object argument)
    opens an anonymous scope and does not end the statement it sits in, so
    `function f(opts: { a: string }): T {` is still named `f` at its body.
    """
    # Each frame: [name, paren_depth_inside, boundary_offset, opened_inside_parens]
    frames: list[list] = [[None, 0, 0, False]]
    result: list[str] = []
    current = "<module>"

    def qualified() -> str:
        named = [f[0] for f in frames if f[0]]
        return ".".join(named) if named else "<module>"

    for i, c in enumerate(code):
        top = frames[-1]
        if c == "(":
            top[1] += 1
        elif c == ")":
            top[1] = max(0, top[1] - 1)
        elif c == "{":
            in_parens = top[1] > 0
            name = None if in_parens else scope_name(code[top[2] : i])
            frames.append([name, 0, i + 1, in_parens])
            current = qualified()
        elif c == "}":
            if len(frames) > 1:
                closed = frames.pop()
                if not closed[3]:
                    frames[-1][2] = i + 1
            current = qualified()
        elif c == ";" and top[1] == 0:
            top[2] = i + 1
        result.append(current)
    return result


def scan_source(src: str) -> dict[str, collections.Counter]:
    """Return `{scope: Counter({kind: n})}` for one file's source text."""
    code, templates = lex(src)
    scopes = scopes_by_offset(code)
    found: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for kind, pattern in CODE_SINKS:
        for m in re.finditer(pattern, code):
            found[scopes[m.start()]][kind] += 1
    for offset, text in templates:
        scope = scopes[offset]
        for kind, pattern in TEMPLATE_SINKS:
            for _ in re.finditer(pattern, text):
                found[scope][kind] += 1
    return found


def signature(counter: collections.Counter) -> str:
    return ", ".join(f"{k}:{v}" for k, v in sorted(counter.items()))


def production_files(root: pathlib.Path) -> list[pathlib.Path]:
    base = root / SCAN_DIR
    files = [p for p in base.rglob("*.ts")] + [p for p in base.rglob("*.tsx")]
    return sorted(p for p in files if not p.name.endswith(EXCLUDED_SUFFIXES))


def scan_repo(root: pathlib.Path) -> dict[str, str]:
    """Return `{"<file>::<scope>": signature}` for every scope that has at least one sink."""
    result: dict[str, str] = {}
    for path in production_files(root):
        rel = path.relative_to(root).as_posix()
        for scope, counter in scan_source(path.read_text(encoding="utf-8")).items():
            result[f"{rel}::{scope}"] = signature(counter)
    return result


def parse_registry(text: str) -> tuple[list[dict[str, str]], list[str]]:
    """Parse the registry table. Returns (rows, errors)."""
    errors: list[str] = []
    if REGISTRY_START not in text or REGISTRY_END not in text:
        return [], [f"{SAFETY_MD}: registry markers not found"]
    body = text.split(REGISTRY_START, 1)[1].split(REGISTRY_END, 1)[0]
    rows: list[dict[str, str]] = []
    for line in body.split("\n"):
        line = line.strip()
        if not line.startswith("|") or re.match(r"^\|\s*-", line) or line.startswith("| Site"):
            continue
        cells = [c.strip() for c in re.split(r"(?<!\\)\|", line.strip("|"))]
        if len(cells) != 5:
            errors.append(f"registry row does not have 5 cells: {line[:80]}")
            continue
        site, sig, tier, evidence, argument = cells
        rows.append(
            {
                "site": site.strip("`"),
                "signature": sig.strip("`"),
                "tier": tier.strip("[]"),
                "evidence": evidence,
                "argument": argument,
            }
        )
    return rows, errors


def lean_theorems(root: pathlib.Path) -> set[str]:
    names: set[str] = set()
    base = root / "verify" / "lean"
    if not base.is_dir():
        return names
    for path in base.rglob("*.lean"):
        if ".lake" in path.parts:
            continue
        namespace: list[str] = []
        for line in path.read_text(encoding="utf-8").split("\n"):
            m = re.match(r"\s*namespace\s+(\S+)", line)
            if m:
                namespace.append(m.group(1))
                continue
            m = re.match(r"\s*end\s+(\S+)\s*$", line)
            if m and namespace and namespace[-1] == m.group(1):
                namespace.pop()
                continue
            m = re.match(r"\s*theorem\s+(\S+)", line)
            if m:
                names.add(".".join(namespace + [m.group(1)]))
    return names


def check_evidence(root: pathlib.Path, row: dict[str, str], theorems: set[str]) -> list[str]:
    errors: list[str] = []
    site = row["site"]
    refs = re.findall(r"`((?:lean|smt|test|fuzz):[^`]+)`", row["evidence"])
    kinds = {r.split(":", 1)[0] for r in refs}
    for ref in refs:
        kind, target = ref.split(":", 1)
        if kind == "lean":
            if target not in theorems:
                errors.append(f"{site}: Lean theorem `{target}` not found in verify/lean")
        elif kind == "smt":
            if not (root / "verify" / "smt" / "proofs" / f"{target}.smt2").is_file():
                errors.append(f"{site}: SMT proof `{target}` not found in verify/smt/proofs")
        elif kind == "test":
            path, _, title = target.partition("#")
            file = root / path
            if not file.is_file():
                errors.append(f"{site}: test file `{path}` not found")
            elif not title or title not in file.read_text(encoding="utf-8"):
                errors.append(f"{site}: test title `{title}` not found in {path}")
        elif kind == "fuzz":
            if not (root / target).is_file():
                errors.append(f"{site}: fuzz target `{target}` not found")
    tier = row["tier"]
    if tier == "FV" and not kinds & {"lean", "smt"}:
        errors.append(f"{site}: [FV] needs a `lean:` or `smt:` reference")
    if tier == "FUZZ" and "fuzz" not in kinds:
        errors.append(f"{site}: [FUZZ] needs a `fuzz:` reference")
    if tier == "TEST" and "test" not in kinds:
        errors.append(f"{site}: [TEST] needs a `test:` reference")
    return errors


def check(root: pathlib.Path) -> tuple[list[str], dict[str, object]]:
    scanned = scan_repo(root)
    doc = root / SAFETY_MD
    if not doc.is_file():
        return [f"{SAFETY_MD} is missing"], {"sites": len(scanned)}
    rows, errors = parse_registry(doc.read_text(encoding="utf-8"))
    theorems = lean_theorems(root)
    seen: set[str] = set()
    tiers: collections.Counter = collections.Counter()
    for row in rows:
        site = row["site"]
        if site in seen:
            errors.append(f"{site}: duplicate registry entry")
            continue
        seen.add(site)
        if site not in scanned:
            errors.append(f"{site}: stale entry, no such audited site in {SCAN_DIR}/")
            continue
        if row["signature"] != scanned[site]:
            errors.append(f"{site}: signature drift, SAFETY.md has `{row['signature']}`, code has `{scanned[site]}`")
        if row["tier"] not in TIERS:
            errors.append(f"{site}: unknown tier `{row['tier']}`")
        else:
            tiers[row["tier"]] += 1
        if len(row["argument"]) < MIN_ARGUMENT:
            errors.append(f"{site}: safety argument is shorter than {MIN_ARGUMENT} characters")
        errors += check_evidence(root, row, theorems)
    for site in sorted(set(scanned) - seen):
        errors.append(f"{site}: not audited in {SAFETY_MD} (signature `{scanned[site]}`)")
    operations = sum(int(part.rsplit(":", 1)[1]) for sig in scanned.values() for part in sig.split(", "))
    stats = {
        "files": len(production_files(root)),
        "sites": len(scanned),
        "entries": len(rows),
        "operations": operations,
        "tiers": {t: tiers.get(t, 0) for t in TIERS},
    }
    return errors, stats


class SelfTest(unittest.TestCase):
    def test_template_text_is_not_code(self) -> None:
        found = scan_source("function emit() { return `fetch('/x')` }\n")
        self.assertEqual(signature(found["emit"]), "browser:fetch:1")

    def test_interpolation_and_script_tag(self) -> None:
        found = scan_source("function shell(t: string) { return `<script>${t}</script>` }\n")
        self.assertEqual(signature(found["shell"]), "emit:interpolation:1, emit:script-tag:1")

    def test_nested_scopes_are_qualified(self) -> None:
        src = "export async function start() {\n  function inner(req: Request) { return new Response(req.headers.get('x')) }\n  const s = Bun.serve({ fetch(req) { return new Response('a') } })\n}\n"
        found = scan_source(src)
        self.assertEqual(signature(found["start.inner"]), "input:header:1, net:response:1")
        self.assertEqual(signature(found["start.fetch"]), "net:response:1")
        self.assertEqual(signature(found["start"]), "net:listen:1")

    def test_comments_and_strings_are_ignored(self) -> None:
        src = "// Bun.serve(\n/* JSON.parse( */\nfunction f() { const s = 'new Response('; return s }\n"
        self.assertEqual(scan_source(src), {})

    def test_regex_literal_is_a_sink_but_division_is_not(self) -> None:
        found = scan_source("function f(a: number, s: string) { const q = a / 2 / 3; return s.replace(/[&<>]/g, '') }\n")
        self.assertEqual(signature(found["f"]), "parse:regex:1")

    def test_control_flow_braces_do_not_rename_scope(self) -> None:
        src = "function f(x: string) {\n  if (x) {\n    for (const c of x) { JSON.parse(c) }\n  }\n}\n"
        self.assertEqual(list(scan_source(src)), ["f"])

    def test_drift_is_detected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            (root / "src").mkdir()
            (root / "src" / "a.ts").write_text("export function f(s: string) { return JSON.parse(s) }\n")
            row = "| `src/a.ts::f` | `parse:json:1` | [ARG] | none | The caller passes trusted configuration text only. |"
            table = f"{REGISTRY_START}\n| Site | Signature | Tier | Evidence | Argument |\n| --- | --- | --- | --- | --- |\n{row}\n{REGISTRY_END}\n"
            (root / SAFETY_MD).write_text(table)
            self.assertEqual(check(root)[0], [])
            (root / "src" / "a.ts").write_text("export function f(s: string) { JSON.parse(s); return JSON.parse(s) }\n")
            self.assertTrue(any("signature drift" in e for e in check(root)[0]))
            (root / "src" / "a.ts").write_text("export function g(s: string) { return JSON.parse(s) }\n")
            errors = check(root)[0]
            self.assertTrue(any("stale entry" in e for e in errors))
            self.assertTrue(any("not audited" in e for e in errors))

    def test_evidence_must_resolve(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            (root / "src").mkdir()
            (root / "src" / "a.ts").write_text("export function f(s: string) { return JSON.parse(s) }\n")
            row = "| `src/a.ts::f` | `parse:json:1` | [FV] | `lean:No.Such.theorem` | The caller passes trusted configuration text only. |"
            table = f"{REGISTRY_START}\n| Site | Signature | Tier | Evidence | Argument |\n| --- | --- | --- | --- | --- |\n{row}\n{REGISTRY_END}\n"
            (root / SAFETY_MD).write_text(table)
            self.assertTrue(any("Lean theorem" in e for e in check(root)[0]))
            (root / SAFETY_MD).write_text(table.replace("`lean:No.Such.theorem`", "none"))
            self.assertTrue(any("[FV] needs" in e for e in check(root)[0]))

    def test_short_argument_and_missing_doc(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            (root / "src").mkdir()
            (root / "src" / "a.ts").write_text("export function f(s: string) { return JSON.parse(s) }\n")
            self.assertEqual(check(root)[0], [f"{SAFETY_MD} is missing"])
            row = "| `src/a.ts::f` | `parse:json:1` | [ARG] | none | fine |"
            (root / SAFETY_MD).write_text(f"{REGISTRY_START}\n{row}\n{REGISTRY_END}\n")
            self.assertTrue(any("shorter than" in e for e in check(root)[0]))


def main() -> int:
    parser = argparse.ArgumentParser(description="SAFETY.md zero-drift audit linter")
    parser.add_argument("--stats", action="store_true", help="print coverage and tier counts")
    parser.add_argument("--dump-json", action="store_true", help="print the scanned sites as JSON")
    parser.add_argument("--self-test", action="store_true", help="run embedded regression tests")
    args = parser.parse_args()

    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(SelfTest)
        result = unittest.TextTestRunner(verbosity=1).run(suite)
        return 0 if result.wasSuccessful() else 1
    if args.dump_json:
        print(json.dumps(scan_repo(REPO_ROOT), indent=2, sort_keys=True))
        return 0

    errors, stats = check(REPO_ROOT)
    for e in errors:
        print(f"DRIFT {e}")
    tiers = stats.get("tiers", {})
    tier_text = ", ".join(f"[{t}] {tiers.get(t, 0)}" for t in TIERS) if tiers else "no tiers"
    print(
        f"Safety audit: {stats.get('entries', 0)} entries cover {stats.get('sites', 0)} sites "
        f"({stats.get('operations', 0)} operations in {stats.get('files', 0)} files); {tier_text}; {len(errors)} drift"
    )
    if args.stats:
        print(json.dumps(stats, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
