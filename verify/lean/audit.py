#!/usr/bin/env python3
"""Audit the Lean 4 suite: no escape hatches, and every theorem's axioms are standard.

Run from the repository root, after `lake build` in `verify/lean`:

    python3 verify/lean/audit.py            # exit 0 or 1
    python3 verify/lean/audit.py --json     # machine-readable summary

What this enforces
------------------
1. No `.lean` file under `verify/lean/` (outside `.lake/`) contains `sorry`,
   `admit`, `axiom`, `native_decide`, `unsafe`, `implemented_by`, or `opaque`
   outside comments and string literals. `partial` is allowed only in
   `Main.lean`, where the oracle's stdin loop is not part of any proof.
2. Every `theorem` is elaborated by `#print axioms`, and the axioms it depends
   on are a subset of Lean's three standard ones: `propext`, `Classical.choice`,
   `Quot.sound`. A `sorryAx`, or any other axiom, fails the audit.
3. The number of theorems audited equals the number of theorems declared, so a
   theorem cannot be skipped silently.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ALLOWED_AXIOMS = {"propext", "Classical.choice", "Quot.sound"}
FORBIDDEN = ("sorry", "admit", "axiom", "native_decide", "unsafe", "implemented_by", "opaque")
PROBE = HERE / "AxiomProbe.lean"


def strip(src: str) -> str:
    """Blank out nested block comments, line comments, and string literals, keeping line numbers."""
    out = []
    i, depth, n = 0, 0, len(src)
    in_string = False
    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if in_string:
            if ch == "\\":
                out.append("  ")
                i += 2
                continue
            if ch == '"':
                in_string = False
            out.append("\n" if ch == "\n" else " ")
            i += 1
            continue
        if ch == "/" and nxt == "-":
            depth += 1
            out.append("  ")
            i += 2
            continue
        if depth > 0 and ch == "-" and nxt == "/":
            depth -= 1
            out.append("  ")
            i += 2
            continue
        if depth > 0:
            out.append("\n" if ch == "\n" else " ")
            i += 1
            continue
        if ch == "-" and nxt == "-":
            while i < n and src[i] != "\n":
                out.append(" ")
                i += 1
            continue
        if ch == '"':
            in_string = True
            out.append(" ")
            i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def lean_files() -> list[Path]:
    return sorted(p for p in HERE.rglob("*.lean") if ".lake" not in p.parts and p != PROBE)


def scan(path: Path) -> tuple[list[str], list[str]]:
    """Return (qualified theorem names, violations) for one file."""
    code = strip(path.read_text(encoding="utf-8"))
    rel = path.relative_to(HERE)
    violations = []
    for lineno, line in enumerate(code.split("\n"), 1):
        for word in FORBIDDEN:
            if re.search(rf"(?<![\w.]){word}(?![\w'])", line):
                violations.append(f"{rel}:{lineno}: forbidden `{word}`")
        if re.search(r"(?<![\w.])partial(?![\w'])", line) and rel.name != "Main.lean":
            violations.append(f"{rel}:{lineno}: `partial` outside Main.lean")
    names = []
    namespace: list[str] = []
    for line in code.split("\n"):
        m = re.match(r"\s*namespace\s+(\S+)", line)
        if m:
            namespace.append(m.group(1))
            continue
        m = re.match(r"\s*end\s+(\S+)\s*$", line)
        if m and namespace and namespace[-1] == m.group(1):
            namespace.pop()
            continue
        m = re.match(r"\s*(?:private\s+|protected\s+)?(?:theorem|lemma)\s+(\S+)", line)
        if m:
            names.append(".".join(namespace + [m.group(1)]))
    declared = len(re.findall(r"(?<![\w.])(?:theorem|lemma)(?![\w'])", code))
    if declared != len(names):
        violations.append(f"{rel}: {declared} theorems declared but {len(names)} found; start each one on its own line")
    return names, violations


def print_axioms(names: list[str]) -> dict[str, list[str]]:
    """Ask Lean which axioms each theorem depends on."""
    PROBE.write_text("import WebuiVerify\n" + "".join(f"#print axioms {n}\n" for n in names), encoding="utf-8")
    try:
        proc = subprocess.run(
            ["lake", "env", "lean", PROBE.name], cwd=HERE, capture_output=True, text=True, timeout=900
        )
    finally:
        PROBE.unlink(missing_ok=True)
    text = proc.stdout + proc.stderr
    if proc.returncode != 0:
        raise SystemExit(f"lean axiom probe failed (exit {proc.returncode}):\n{text[-2000:]}")
    found: dict[str, list[str]] = {}
    flat = re.sub(r"\s+", " ", text)
    for m in re.finditer(r"'([^']+)' depends on axioms: \[([^\]]*)\]", flat):
        found[m.group(1)] = [a.strip() for a in m.group(2).split(",") if a.strip()]
    for m in re.finditer(r"'([^']+)' does not depend on any axioms", flat):
        found[m.group(1)] = []
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description="Lean 4 axiom and escape-hatch audit (fail closed)")
    parser.add_argument("--json", action="store_true", help="print a machine-readable summary")
    args = parser.parse_args()

    files = lean_files()
    names: list[str] = []
    violations: list[str] = []
    modules = 0
    for path in files:
        found, bad = scan(path)
        names += found
        violations += bad
        if path.parent.name == "WebuiVerify":
            modules += 1

    if len(set(names)) != len(names):
        violations.append("duplicate theorem names")
    if not names:
        violations.append("no theorems found")

    axioms = print_axioms(names) if names and not violations else {}
    used: dict[str, int] = {}
    if not violations:
        for name in names:
            if name not in axioms:
                violations.append(f"{name}: `#print axioms` produced no result")
                continue
            for axiom in axioms[name]:
                used[axiom] = used.get(axiom, 0) + 1
                if axiom not in ALLOWED_AXIOMS:
                    violations.append(f"{name}: depends on non-standard axiom `{axiom}`")
        if len(axioms) != len(names):
            violations.append(f"audited {len(axioms)} theorems but {len(names)} are declared")

    axiom_free = sum(1 for n in names if axioms.get(n) == [])
    summary = {
        "modules": modules,
        "files": len(files),
        "theorems": len(names),
        "axiom_free_theorems": axiom_free,
        "axioms_used": dict(sorted(used.items())),
        "violations": violations,
    }
    if args.json:
        print(json.dumps(summary, indent=2))
    else:
        for v in violations:
            print(f"FAIL {v}")
        print(
            f"Lean audit: {len(names)} theorems in {modules} modules, 0 sorry, "
            f"{axiom_free} axiom-free, axioms used: {sorted(used) or 'none'}, {len(violations)} violations"
        )
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
