#!/usr/bin/env python3
"""
smithers-webui standalone SMT-LIB2 verification suite.

Generates one self-contained, human-readable `.smt2` file per claim into
`verify/smt/proofs/` and solves each with Z3. The claims are about the pure
security core of the local render server: `src/security.ts`, `src/route.ts`,
`src/liveness.ts`, `src/signals.ts`, and the two stateful closures in
`src/server.ts` that call them.

Every theorem file asserts its hypotheses and the NEGATION of its claim, so the
expected answer is `unsat` (no counterexample exists). Every theorem with
hypotheses also gets a vacuity file in `proofs/vacuity/` that asserts only the
hypotheses; its expected answer is `sat`, which proves the hypotheses are not
contradictory (a contradictory hypothesis set would make any claim vacuously
`unsat`).

Replay any proof by hand:
    z3 verify/smt/proofs/tokens_equal_iff_all_units_equal.smt2

Model drift guard, three layers, all fail closed:
  1. Source pins. The TypeScript source text of every modelled function and
     constant is hashed and compared with `verify/smt/model_pins.json`. A
     changed function fails the suite until a human re-reviews the SMT model
     and runs `--update-pins`. A missing pin file also fails; only
     `--update-pins` creates it.
  2. Parsed constants. Limits, the HTML entity table, and character-code
     bounds are parsed out of the pinned source spans, never hard-coded. If a
     pattern the model depends on is no longer present, generation fails.
  3. Proof files. The committed `.smt2` files must byte-match what the
     generator emits from the current source. Run `--write` to regenerate.

Modes:
    run_smt_suite.py                 pins + on-disk drift + solve everything
    run_smt_suite.py --check         pins + on-disk drift only (no solver)
    run_smt_suite.py --write         regenerate verify/smt/proofs/
    run_smt_suite.py --update-pins   rewrite model_pins.json after review
    run_smt_suite.py --pins <path>   use an alternate pin file
    run_smt_suite.py --self-test     negative controls: known-false models must be sat
    run_smt_suite.py --list          list claims

Dependencies: Python 3 standard library, `z3` on PATH.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import dataclasses
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PROOFS = HERE / "proofs"
VACUITY = PROOFS / "vacuity"
PINS_FILE = HERE / "model_pins.json"

SECURITY = "src/security.ts"
ROUTE = "src/route.ts"
LIVENESS = "src/liveness.ts"
SIGNALS = "src/signals.ts"
SERVER = "src/server.ts"
SHELL = "src/shell.ts"

# Every pinned source span: (file, name, kind). `fn` is a `function NAME(...) {...}`
# declaration (top-level or nested); `const` is `export const NAME = {...} as const`.
PINNED: Tuple[Tuple[str, str, str], ...] = (
    (SECURITY, "LIMITS", "const"),
    (SECURITY, "HTML_ENTITIES", "const"),
    (SECURITY, "escapeHtml", "fn"),
    (SECURITY, "tokensEqual", "fn"),
    (SECURITY, "asciiLower", "fn"),
    (SECURITY, "isDottedDigits", "fn"),
    (SECURITY, "isBracketedIpv6", "fn"),
    (SECURITY, "isRebindSafeName", "fn"),
    (SECURITY, "displayHost", "fn"),
    (SECURITY, "isAllowedHost", "fn"),
    (SECURITY, "isAllowedOrigin", "fn"),
    (SECURITY, "parseWindowSize", "fn"),
    (SECURITY, "parseEdge", "fn"),
    (SECURITY, "normalizeSignalName", "fn"),
    (ROUTE, "parseIndex", "fn"),
    (ROUTE, "classifyRoute", "fn"),
    (ROUTE, "resolvePath", "fn"),
    (ROUTE, "authorize", "fn"),
    (LIVENESS, "livenessStep", "fn"),
    (SIGNALS, "push", "fn"),
    (SIGNALS, "shift", "fn"),
    (SIGNALS, "drain", "fn"),
    (SERVER, "receiveSignal", "fn"),
    (SERVER, "onSocket", "fn"),
    (SHELL, "renderShell", "fn"),
)

MAX_SAFE_INTEGER = 9007199254740991  # 2^53 - 1: largest integer float64 holds exactly
Z3_TIMEOUT_S = 60


class SuiteError(Exception):
    """A fail-closed condition: the suite must exit non-zero."""


# ---------------------------------------------------------------------------
# TypeScript source extraction (read-only)
# ---------------------------------------------------------------------------

_source_cache: Dict[str, str] = {}
_REGEX_PRECEDERS = set("(,=:[!&|?{};+-*%<>~^\n")


def read_source(rel: str) -> str:
    if rel not in _source_cache:
        path = REPO / rel
        if not path.is_file():
            raise SuiteError(f"source file missing: {rel}")
        _source_cache[rel] = path.read_text(encoding="utf-8")
    return _source_cache[rel]


def _skip_quoted(src: str, i: int) -> int:
    """`src[i]` is ' or ". Return the index just past the closing quote."""
    quote = src[i]
    i += 1
    while i < len(src):
        if src[i] == "\\":
            i += 2
            continue
        if src[i] == quote:
            return i + 1
        i += 1
    raise SuiteError("unterminated string literal")


def _skip_template(src: str, i: int) -> int:
    """`src[i]` is a backtick. Return the index just past the closing backtick."""
    i += 1
    while i < len(src):
        ch = src[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "`":
            return i + 1
        if ch == "$" and src[i + 1 : i + 2] == "{":
            i = _match_brace(src, i + 1) + 1
            continue
        i += 1
    raise SuiteError("unterminated template literal")


def _skip_regex(src: str, i: int) -> int:
    """`src[i]` is the opening / of a regex literal. Return the index past its closing /."""
    i += 1
    in_class = False
    while i < len(src):
        ch = src[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "\n":
            raise SuiteError("unterminated regex literal")
        if ch == "[":
            in_class = True
        elif ch == "]":
            in_class = False
        elif ch == "/" and not in_class:
            return i + 1
        i += 1
    raise SuiteError("unterminated regex literal")


def _prev_significant(src: str, i: int) -> str:
    j = i - 1
    while j >= 0 and src[j] in " \t":
        j -= 1
    return src[j] if j >= 0 else "\n"


def _skip_trivia(src: str, i: int) -> Optional[int]:
    """If a string, template, comment, or regex literal starts at `i`, return the index past it."""
    ch = src[i]
    if ch in "'\"":
        return _skip_quoted(src, i)
    if ch == "`":
        return _skip_template(src, i)
    if ch == "/":
        nxt = src[i + 1 : i + 2]
        if nxt == "/":
            end = src.find("\n", i)
            return len(src) if end < 0 else end
        if nxt == "*":
            end = src.find("*/", i + 2)
            if end < 0:
                raise SuiteError("unterminated block comment")
            return end + 2
        prev = _prev_significant(src, i)
        if prev in _REGEX_PRECEDERS or src[max(0, i - 7) : i].rstrip().endswith("return"):
            return _skip_regex(src, i)
    return None


def _match(src: str, i: int, open_ch: str, close_ch: str) -> int:
    """`src[i]` is `open_ch`. Return the index of the matching `close_ch`."""
    if src[i] != open_ch:
        raise SuiteError(f"expected {open_ch!r} at offset {i}")
    depth = 0
    while i < len(src):
        skipped = _skip_trivia(src, i)
        if skipped is not None:
            i = skipped
            continue
        ch = src[i]
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise SuiteError(f"unbalanced {open_ch!r}")


def _match_brace(src: str, i: int) -> int:
    return _match(src, i, "{", "}")


def extract_function(rel: str, name: str) -> str:
    """Return the exact text of `function NAME(...) ... { ... }` from a source file."""
    src = read_source(rel)
    found = list(re.finditer(r"\bfunction\s+" + re.escape(name) + r"\s*\(", src))
    if len(found) != 1:
        raise SuiteError(f"{rel}::{name}: expected exactly 1 function declaration, found {len(found)}")
    start = found[0].start()
    i = _match(src, found[0].end() - 1, "(", ")") + 1
    # Walk the return-type annotation. A `{` that follows a type operator opens
    # an object type (`): { w: number } | null {`); any other `{` opens the body.
    while True:
        while i < len(src) and src[i] != "{":
            if src[i] in ";=" and src[i : i + 2] != "=>":
                raise SuiteError(f"{rel}::{name}: no function body found")
            i += 1
        if i >= len(src):
            raise SuiteError(f"{rel}::{name}: no function body found")
        prev = _prev_significant(src, i)
        if prev in ":|&<,(" or src[max(0, i - 3) : i].rstrip().endswith("=>"):
            i = _match_brace(src, i) + 1
            continue
        break
    end = _match_brace(src, i)
    text = src[start : end + 1]
    # Sanity check for formatted code: the closing brace is indented like the opening line.
    line_start = src.rfind("\n", 0, start) + 1
    indent = re.match(r"[ \t]*", src[line_start:start]).group(0)  # type: ignore[union-attr]
    close_line_start = src.rfind("\n", 0, end) + 1
    if src[close_line_start:end] != indent:
        raise SuiteError(f"{rel}::{name}: closing brace is not aligned with the declaration; extractor is unsure")
    return text


def extract_const(rel: str, name: str) -> str:
    """Return the exact text of `export const NAME = { ... } as const`."""
    src = read_source(rel)
    found = list(re.finditer(r"\bexport const " + re.escape(name) + r" = \{", src))
    if len(found) != 1:
        raise SuiteError(f"{rel}::{name}: expected exactly 1 const declaration, found {len(found)}")
    end = _match_brace(src, found[0].end() - 1)
    tail = " as const"
    stop = end + 1 + len(tail) if src[end + 1 : end + 1 + len(tail)] == tail else end + 1
    return src[found[0].start() : stop]


def span(rel: str, name: str) -> str:
    for file, pinned, kind in PINNED:
        if file == rel and pinned == name:
            return extract_const(rel, name) if kind == "const" else extract_function(rel, name)
    raise SuiteError(f"{rel}::{name} is modelled but not listed in PINNED")


def pin_key(rel: str, name: str) -> str:
    return f"{rel}::{name}"


def compute_pins() -> Dict[str, str]:
    pins: Dict[str, str] = {}
    for rel, name, _kind in PINNED:
        text = span(rel, name)
        pins[pin_key(rel, name)] = hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
    return pins


def check_pins(path: Path) -> List[str]:
    """Return a list of failures (empty when every pin matches)."""
    current = compute_pins()
    if not path.is_file():
        return [f"pin file missing: {path} (only --update-pins creates it)"]
    try:
        recorded = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as err:
        return [f"pin file is not valid JSON: {err}"]
    if not isinstance(recorded, dict):
        return ["pin file must be a JSON object"]
    failures: List[str] = []
    for key in sorted(set(current) - set(recorded)):
        failures.append(f"pin missing for modelled source: {key}")
    for key in sorted(set(recorded) - set(current)):
        failures.append(f"stale pin with no modelled source: {key}")
    for key in sorted(set(current) & set(recorded)):
        if recorded[key] != current[key]:
            failures.append(
                f"source drift: {key} hashes to {current[key]}, pinned {recorded[key]} "
                "(re-review the SMT model, then --update-pins)"
            )
    return failures


def need(rel: str, name: str, pattern: str, what: str) -> "re.Match[str]":
    """Find `pattern` inside a pinned span, or fail: the model depends on that code shape."""
    found = re.search(pattern, span(rel, name), re.S)
    if not found:
        raise SuiteError(f"{rel}::{name}: cannot find {what}; the SMT model no longer matches the source")
    return found


def forbid(rel: str, name: str, pattern: str, what: str) -> None:
    if re.search(pattern, span(rel, name), re.S):
        raise SuiteError(f"{rel}::{name}: found {what}; the SMT model no longer matches the source")


# ---------------------------------------------------------------------------
# Constants parsed from production source
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class Digits:
    """Shape of a decimal-parsing loop (`parseIndex`, `parseEdge`)."""

    max_len: int
    zero: int
    lo: int
    hi: int
    base: int
    leading_zero: Optional[int]


@dataclasses.dataclass(frozen=True)
class Facts:
    limits: Dict[str, int]
    entities: Dict[int, List[int]]
    lower: Tuple[int, int, int]
    dotted: Tuple[int, int, int]
    v6_ranges: Tuple[Tuple[int, int], Tuple[int, int]]
    v6_singles: Tuple[int, int]
    v6_open: int
    v6_close: int
    v6_min_len: int
    localhost: List[int]
    scheme: List[int]
    index: Digits
    edge: Digits
    kinds: List[str]
    verdicts: List[str]
    gated: List[str]


def parse_facts() -> Facts:
    limits = {m.group(1): int(m.group(2)) for m in re.finditer(r"^\s*(\w+): (\d+),\s*$", span(SECURITY, "LIMITS"), re.M)}
    for key in (
        "signalBodyBytes",
        "signalNameLength",
        "signalQueue",
        "mdxIndexDigits",
        "windowMin",
        "windowMax",
        "windowDigits",
        "tokenBytes",
    ):
        if key not in limits:
            raise SuiteError(f"{SECURITY}::LIMITS: cannot find `{key}`")

    entities: Dict[int, List[int]] = {}
    for m in re.finditer(r"""(?:'(.)'|"(.)"): '([^']+)',""", span(SECURITY, "HTML_ENTITIES")):
        entities[ord(m.group(1) or m.group(2))] = [ord(ch) for ch in m.group(3)]
    if not entities:
        raise SuiteError(f"{SECURITY}::HTML_ENTITIES: cannot parse the entity table")
    char_class = need(SECURITY, "escapeHtml", r"s\.replace\(/\[([^\]]+)\]/g,", "the escape character class").group(1)
    if sorted(ord(ch) for ch in char_class) != sorted(entities):
        raise SuiteError(f"{SECURITY}::escapeHtml: character class {char_class!r} does not equal the HTML_ENTITIES keys")
    need(SECURITY, "escapeHtml", r"=> HTML_ENTITIES\[c as keyof typeof HTML_ENTITIES\]", "the entity-table lookup")

    m = need(SECURITY, "asciiLower", r"c >= (\d+) && c <= (\d+) \? c \+ (\d+) : c", "the A-Z fold")
    lower = (int(m.group(1)), int(m.group(2)), int(m.group(3)))

    m = need(SECURITY, "isDottedDigits", r"!\(\(c >= (\d+) && c <= (\d+)\) \|\| c === (\d+)\)\) return false", "the digit/dot class")
    dotted = (int(m.group(1)), int(m.group(2)), int(m.group(3)))
    need(SECURITY, "isDottedDigits", r"if \(s\.length === 0\) return false", "the empty-string rejection")

    m = need(
        SECURITY,
        "isBracketedIpv6",
        r"!\(\(c >= (\d+) && c <= (\d+)\) \|\| \(c >= (\d+) && c <= (\d+)\) \|\| c === (\d+) \|\| c === (\d+)\)\) return false",
        "the hex/colon/dot class",
    )
    v6_ranges = ((int(m.group(1)), int(m.group(2))), (int(m.group(3)), int(m.group(4))))
    v6_singles = (int(m.group(5)), int(m.group(6)))
    m = need(
        SECURITY,
        "isBracketedIpv6",
        r"s\.charCodeAt\(0\) !== (\d+) \|\| s\.charCodeAt\(s\.length - 1\) !== (\d+)\) return false",
        "the bracket check",
    )
    v6_open, v6_close = int(m.group(1)), int(m.group(2))
    v6_min_len = int(need(SECURITY, "isBracketedIpv6", r"if \(s\.length < (\d+)\) return false", "the minimum length").group(1))
    need(SECURITY, "isBracketedIpv6", r"for \(let i = 1; i < s\.length - 1; i\+\+\)", "the interior loop bounds")

    m = need(
        SECURITY,
        "isRebindSafeName",
        r"if \(name === '([a-z]+)'\) return true\s+if \(isDottedDigits\(name\)\) return true\s+return isBracketedIpv6\(name\)",
        "the three accepted name classes",
    )
    localhost = [ord(ch) for ch in m.group(1)]

    m = need(SECURITY, "isAllowedOrigin", r"return asciiLower\(origin\) === `([a-z]+://)\$\{asciiLower\(host\)\}`", "the origin comparison")
    scheme = [ord(ch) for ch in m.group(1)]
    need(SECURITY, "isAllowedOrigin", r"if \(origin === null\) return true\s+if \(host === null\) return false", "the null handling")

    need(
        SECURITY,
        "isAllowedHost",
        r"if \(header === null\) return false.*if \(h\.endsWith\(suffix\)\) name = h\.slice\(0, h\.length - suffix\.length\)\s+"
        r"else if \(port === 80\) name = h\s+else return false\s+"
        r"return isRebindSafeName\(name\) \|\| name === asciiLower\(displayHost\(bindHost\)\)",
        "the host gate",
    )

    def digits(rel: str, name: str, limit: str, leading: bool) -> Digits:
        need(rel, name, r"if \(s\.length === 0 \|\| s\.length > LIMITS\." + limit + r"\) return null", "the length gate")
        zero = int(need(rel, name, r"const d = s\.charCodeAt\(i\) - (\d+)", "the digit offset").group(1))
        m2 = need(rel, name, r"if \(d < (\d+) \|\| d > (\d+)\) return null", "the digit range check")
        base = int(need(rel, name, r"n = n \* (\d+) \+ d", "the accumulation step").group(1))
        lead: Optional[int] = None
        if leading:
            lead = int(need(rel, name, r"if \(s\.length > 1 && s\.charCodeAt\(0\) === (\d+)\) return null", "the leading-zero rule").group(1))
        else:
            forbid(rel, name, r"charCodeAt\(0\)", "an unexpected leading-character rule")
        return Digits(limits[limit], zero, int(m2.group(1)), int(m2.group(2)), base, lead)

    index = digits(ROUTE, "parseIndex", "mdxIndexDigits", True)
    edge = digits(SECURITY, "parseEdge", "windowDigits", False)
    need(SECURITY, "parseEdge", r"if \(n < LIMITS\.windowMin \|\| n > LIMITS\.windowMax\) return null", "the range check")
    need(SECURITY, "parseWindowSize", r"const x = s\.indexOf\('x'\).*parseEdge\(s\.slice\(0, x\)\).*parseEdge\(s\.slice\(x \+ 1\)\)", "the WxH split")

    route_src = read_source(ROUTE)
    m = re.search(r"export type Route =\n((?:\s*\| \{[^\n]*\}\n)+)", route_src)
    if not m:
        raise SuiteError(f"{ROUTE}: cannot find the Route union")
    kinds = re.findall(r"kind: '(\w+)'", m.group(1))
    m = re.search(r"export type Verdict = ([^\n]+)\n", route_src)
    if not m:
        raise SuiteError(f"{ROUTE}: cannot find the Verdict union")
    verdicts = re.findall(r"'(\w+)'", m.group(1))

    m = need(
        ROUTE,
        "authorize",
        r"if \(!hostOk\) return 'bad_host'\s+if \(kind !== '(\w+)' && kind !== '(\w+)'\) return 'ok'\s+"
        r"if \(!originOk\) return 'bad_origin'\s+return tokenOk \? 'ok' : 'bad_token'",
        "the decision ladder",
    )
    gated = [m.group(1), m.group(2)]

    need(
        ROUTE,
        "classifyRoute",
        r"if \(route\.kind === 'not_found'\) return route\s+"
        r"if \(route\.kind === 'signal'\) return method === 'POST' \? route : \{ kind: 'method_not_allowed' \}\s+"
        r"if \(route\.kind === 'live'\) return method === 'GET' \? route : \{ kind: 'method_not_allowed' \}\s+"
        r"return method === 'GET' \|\| method === 'HEAD' \? route : \{ kind: 'method_not_allowed' \}",
        "the method ladder",
    )
    forbid(ROUTE, "resolvePath", r"method_not_allowed", "a method_not_allowed result from resolvePath")
    need(ROUTE, "resolvePath", r"if \(index !== null && index < mdxCount\) return \{ kind: 'mdx', index \}", "the MDX bounds check")

    need(
        LIVENESS,
        "livenessStep",
        r"if \(e === 'open'\) return \{ live: s\.live \+ 1, ever: true, closed: s\.closed \}\s+"
        r"const live = s\.live > 0 \? s\.live - 1 : 0\s+"
        r"return \{ live, ever: s\.ever, closed: s\.closed \|\| \(s\.ever && live === 0\) \}",
        "the transition function",
    )
    need(
        SERVER,
        "onSocket",
        r"liveness = livenessStep\(prev, e\)\s+if \(!prev\.ever && liveness\.ever\) openedResolve\(\)\s+"
        r"if \(!prev\.closed && liveness\.closed\) closedResolve\(\)",
        "the edge-triggered resolvers",
    )
    need(SIGNALS, "push", r"if \(items\.length >= capacity\) \{\s+refused \+= 1\s+return false\s+\}\s+items\.push\(s\)", "the refuse-when-full push")
    need(SIGNALS, "shift", r"return items\.shift\(\)", "the FIFO shift")
    need(SIGNALS, "drain", r"return items\.splice\(0, items\.length\)", "the full drain")
    need(
        SERVER,
        "receiveSignal",
        r"if \(!\(declared <= LIMITS\.signalBodyBytes\)\) return refuse\('payload too large', 413\).*"
        r"if \(raw\.byteLength > LIMITS\.signalBodyBytes\) return refuse\('payload too large', 413\)\s+"
        r"body = JSON\.parse\(",
        "the two body-size gates before JSON.parse",
    )
    need(
        SERVER, "receiveSignal",
        r"if \(stopped\) return refuse\('server stopped', 503\)\s+"
        r"if \(!queue\.push\(\{ name: normalizeSignalName\(fields\.name\), payload: fields\.payload \}\)\)",
        "the stop check immediately before queue.push",
    )
    need(
        SECURITY,
        "normalizeSignalName",
        r"return s\.length > LIMITS\.signalNameLength \? s\.slice\(0, LIMITS\.signalNameLength\) : s",
        "the truncation",
    )
    need(
        SECURITY,
        "tokensEqual",
        r"if \(a\.length !== b\.length\) return false\s+let diff = 0\s+"
        r"for \(let i = 0; i < a\.length; i\+\+\) diff \|= a\.charCodeAt\(i\) \^ b\.charCodeAt\(i\)\s+return diff === 0",
        "the constant-time fold",
    )

    # renderShell: every interpolation in the HTML template is escaped or a constant import map.
    holes = re.findall(r"\$\{([^}]*)\}", span(SHELL, "renderShell"))
    allowed = {"escapeHtml(opts.token)", "escapeHtml(opts.title)", "JSON.stringify(importMap)"}
    if not holes or any(hole not in allowed for hole in holes):
        raise SuiteError(f"{SHELL}::renderShell: unexpected template interpolation {sorted(set(holes) - allowed)}")

    return Facts(
        limits=limits,
        entities=entities,
        lower=lower,
        dotted=dotted,
        v6_ranges=v6_ranges,
        v6_singles=v6_singles,
        v6_open=v6_open,
        v6_close=v6_close,
        v6_min_len=v6_min_len,
        localhost=localhost,
        scheme=scheme,
        index=index,
        edge=edge,
        kinds=kinds,
        verdicts=verdicts,
        gated=gated,
    )


# ---------------------------------------------------------------------------
# SMT-LIB2 building blocks
# ---------------------------------------------------------------------------


@dataclasses.dataclass(frozen=True)
class Theorem:
    name: str
    refs: Tuple[str, ...]
    claim_text: str
    logic: str
    decls: Tuple[str, ...]
    hyps: Tuple[str, ...]
    claim: str

    def render(self) -> str:
        lines = [
            f"; smithers-webui SMT proof: {self.name}",
            *[f"; Production code: {ref}" for ref in self.refs],
            *[f"; {'Claim: ' if i == 0 else '       '}{line}" for i, line in enumerate(wrap(self.claim_text))],
            "; Expected: unsat (hypotheses plus the negated claim have no model).",
            "; Generated by verify/smt/run_smt_suite.py --write. Do not edit by hand.",
            f"(set-logic {self.logic})",
            *self.decls,
        ]
        if self.hyps:
            lines.append("; hypotheses")
            lines += [f"(assert {h})" for h in self.hyps]
        lines += ["; negated claim", f"(assert (not {self.claim}))", "(check-sat)", ""]
        return "\n".join(lines)

    def render_vacuity(self) -> str:
        lines = [
            f"; smithers-webui SMT vacuity check: {self.name}",
            "; Asserts only the hypotheses of the theorem of the same name.",
            "; Expected: sat (the hypotheses are satisfiable, so the theorem is not vacuous).",
            "; Generated by verify/smt/run_smt_suite.py --write. Do not edit by hand.",
            f"(set-logic {self.logic})",
            *self.decls,
            "; hypotheses",
            *[f"(assert {h})" for h in self.hyps],
            "(check-sat)",
            "",
        ]
        return "\n".join(lines)


def wrap(text: str, width: int = 92) -> List[str]:
    words, lines, cur = text.split(), [], ""
    for word in words:
        if cur and len(cur) + 1 + len(word) > width:
            lines.append(cur)
            cur = word
        else:
            cur = f"{cur} {word}" if cur else word
    if cur:
        lines.append(cur)
    return lines


def bv(n: int, width: int = 16) -> str:
    return f"(_ bv{n} {width})"


def conj(parts: Sequence[str]) -> str:
    parts = list(parts)
    if not parts:
        return "true"
    return parts[0] if len(parts) == 1 else "(and " + " ".join(parts) + ")"


def disj(parts: Sequence[str]) -> str:
    parts = list(parts)
    if not parts:
        return "false"
    return parts[0] if len(parts) == 1 else "(or " + " ".join(parts) + ")"


def in_range(x: str, lo: int, hi: int) -> str:
    return f"(and (bvuge {x} {bv(lo)}) (bvule {x} {bv(hi)}))"


def one_of(x: str, codes: Sequence[int]) -> str:
    return disj([f"(= {x} {bv(c)})" for c in codes])


U16 = "(_ BitVec 16)"


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------


def tokens_model(n: int, fold: str = "or") -> Tuple[List[str], str]:
    """`tokensEqual` over `n` UTF-16 code units with a JS int32 accumulator. Returns (decls, final)."""
    decls = [f"; a[i], b[i]: the {n} UTF-16 code units returned by charCodeAt(i)"]
    for i in range(n):
        decls.append(f"(declare-const a{i} {U16})")
        decls.append(f"(declare-const b{i} {U16})")
    decls.append("; diff starts at 0; each iteration runs `diff |= a.charCodeAt(i) ^ b.charCodeAt(i)` on int32")
    decls.append("(define-fun d0 () (_ BitVec 32) (_ bv0 32))")
    for i in range(n):
        x = f"(bvxor ((_ zero_extend 16) a{i}) ((_ zero_extend 16) b{i}))"
        step = f"(bvor d{i} {x})" if fold == "or" else x
        decls.append(f"(define-fun d{i + 1} () (_ BitVec 32) {step})")
    return decls, f"d{n}"


def escape_model(entities: Dict[int, List[int]], prefix: str = "") -> Tuple[List[str], int]:
    """`escapeHtml` on one code unit: `esc_len(c)` units, `esc_j(c)` the j-th. Returns (decls, max_len)."""
    max_len = max(len(v) for v in entities.values())
    keys = sorted(entities)
    decls = ["; escapeHtml applied to one UTF-16 code unit c: the unit count and each emitted unit"]
    length = "1"
    for k in reversed(keys):
        length = f"(ite (= c {bv(k)}) {len(entities[k])} {length})"
    decls.append(f"(define-fun {prefix}esc_len ((c {U16})) Int {length})")
    for j in range(max_len):
        out = "c" if j == 0 else bv(0)
        for k in reversed(keys):
            unit = bv(entities[k][j]) if j < len(entities[k]) else bv(0)
            out = f"(ite (= c {bv(k)}) {unit} {out})"
        decls.append(f"(define-fun {prefix}esc_{j} ((c {U16})) {U16} {out})")
    return decls, max_len


def lower_model(lo: int, hi: int, delta: int) -> List[str]:
    return [
        "; asciiLower on one code unit: c >= lo && c <= hi ? c + delta : c",
        f"(define-fun lower ((c {U16})) {U16} (ite {in_range('c', lo, hi)} (bvadd c {bv(delta)}) c))",
    ]


def class_model(f: Facts) -> List[str]:
    d_lo, d_hi, dot = f.dotted
    (a_lo, a_hi), (b_lo, b_hi) = f.v6_ranges
    s1, s2 = f.v6_singles
    return [
        "; per-unit character classes of isDottedDigits and isBracketedIpv6",
        f"(define-fun dotted_unit ((c {U16})) Bool (or {in_range('c', d_lo, d_hi)} (= c {bv(dot)})))",
        f"(define-fun v6_unit ((c {U16})) Bool (or {in_range('c', a_lo, a_hi)} {in_range('c', b_lo, b_hi)} (= c {bv(s1)}) (= c {bv(s2)})))",
        f"(define-fun dns_only_unit ((c {U16})) Bool (or {in_range('c', ord('g'), ord('z'))} {in_range('c', ord('A'), ord('Z'))} (= c {bv(ord('-'))}) (= c {bv(ord('_'))})))",
    ]


NAME_UNITS = 16


def name_model(f: Facts) -> List[str]:
    """A symbolic lowercased Host name of up to NAME_UNITS code units and the three accept predicates."""
    k = NAME_UNITS
    if len(f.localhost) > k:
        raise SuiteError("NAME_UNITS is too small for the localhost literal")
    decls = class_model(f)
    decls.append(f"; s[0..n): a symbolic name of at most {k} code units")
    decls.append("(declare-const n Int)")
    decls += [f"(declare-const s{i} {U16})" for i in range(k)]
    last = bv(0)
    for i in reversed(range(k)):
        last = f"(ite (= n {i + 1}) s{i} {last})"
    decls.append(f"(define-fun s_last () {U16} {last})")
    all_dotted = conj([f"(=> (< {i} n) (dotted_unit s{i}))" for i in range(k)])
    decls.append(f"(define-fun is_dotted () Bool (and (not (= n 0)) {all_dotted}))")
    interior = conj([f"(=> (< {i} (- n 1)) (v6_unit s{i}))" for i in range(1, k)])
    decls.append(
        f"(define-fun is_bracketed () Bool (and (not (< n {f.v6_min_len})) "
        f"(not (or (not (= s0 {bv(f.v6_open)})) (not (= s_last {bv(f.v6_close)})))) {interior}))"
    )
    lit = conj([f"(= n {len(f.localhost)})"] + [f"(= s{i} {bv(c)})" for i, c in enumerate(f.localhost)])
    decls.append(f"(define-fun is_localhost () Bool {lit})")
    decls.append("(define-fun rebind_safe () Bool (or is_localhost is_dotted is_bracketed))")
    return decls


def name_hyps() -> List[str]:
    return [f"(and (>= n 0) (<= n {NAME_UNITS}))"]


def digits_model(d: Digits, p: str) -> Tuple[List[str], List[str]]:
    """A symbolic string of up to `d.max_len` code units run through the decimal loop.

    Defines `{p}n` (length), `{p}u<i>` (units), `{p}val` (accumulated number), `{p}digits_ok`
    (every unit passed the digit check), `{p}ok` (the parser returned a number, before any
    range check). Returns (decls, hypotheses).
    """
    decls = [f"; {p}u[0..{p}n): code units; the loop computes d = u - {d.zero}, rejects d < {d.lo} or d > {d.hi}, then n = n * {d.base} + d"]
    decls.append(f"(declare-const {p}n Int)")
    hyps = [f"(>= {p}n 0)"]
    for i in range(d.max_len):
        decls.append(f"(declare-const {p}u{i} Int)")
        hyps.append(f"(and (>= {p}u{i} 0) (<= {p}u{i} 65535))")
    decls.append(f"(define-fun {p}acc0 () Int 0)")
    for i in range(d.max_len):
        decls.append(f"(define-fun {p}acc{i + 1} () Int (+ (* {p}acc{i} {d.base}) (- {p}u{i} {d.zero})))")
    val = "0"
    for i in reversed(range(d.max_len)):
        val = f"(ite (= {p}n {i + 1}) {p}acc{i + 1} {val})"
    decls.append(f"(define-fun {p}val () Int {val})")
    digit_checks = [
        f"(=> (< {i} {p}n) (not (or (< (- {p}u{i} {d.zero}) {d.lo}) (> (- {p}u{i} {d.zero}) {d.hi}))))" for i in range(d.max_len)
    ]
    decls.append(f"(define-fun {p}digits_ok () Bool {conj(digit_checks)})")
    gates = [f"(not (or (= {p}n 0) (> {p}n {d.max_len})))"]
    if d.leading_zero is not None:
        gates.append(f"(not (and (> {p}n 1) (= {p}u0 {d.leading_zero})))")
    gates.append(f"{p}digits_ok")
    decls.append(f"(define-fun {p}ok () Bool {conj(gates)})")
    return decls, hyps


def liveness_model(clamp: bool = True) -> List[str]:
    close_live = "(ite (> live 0) (- live 1) 0)" if clamp else "(- live 1)"
    return [
        "; pre-state s = { live, ever, closed }; is_open selects the event",
        "(declare-const live Int)",
        "(declare-const ever Bool)",
        "(declare-const closed Bool)",
        "(declare-const is_open Bool)",
        "; livenessStep(s, e)",
        f"(define-fun close_live () Int {close_live})",
        "(define-fun live2 () Int (ite is_open (+ live 1) close_live))",
        "(define-fun ever2 () Bool (ite is_open true ever))",
        "(define-fun closed2 () Bool (ite is_open closed (or closed (and ever (= close_live 0)))))",
        "; the invariant: live >= 0, closed implies ever, and never-connected implies live = 0",
        "(define-fun inv ((l Int) (e Bool) (c Bool)) Bool (and (>= l 0) (=> c e) (=> (not e) (= l 0))))",
    ]


def queue_model() -> List[str]:
    return [
        "; pre-state: len = items.length, cap = capacity, plus running totals of accepted, refused, delivered",
        "(declare-const len Int)",
        "(declare-const cap Int)",
        "(declare-const accepted Int)",
        "(declare-const refused Int)",
        "(declare-const delivered Int)",
        "; op: 0 = push, 1 = shift, 2 = drain",
        "(declare-const op Int)",
        "(define-fun push_refused () Bool (>= len cap))",
        "(define-fun len2 () Int (ite (= op 0) (ite push_refused len (+ len 1)) (ite (= op 1) (ite (> len 0) (- len 1) 0) 0)))",
        "(define-fun accepted2 () Int (ite (and (= op 0) (not push_refused)) (+ accepted 1) accepted))",
        "(define-fun refused2 () Int (ite (and (= op 0) push_refused) (+ refused 1) refused))",
        "(define-fun delivered2 () Int (ite (= op 1) (ite (> len 0) (+ delivered 1) delivered) (ite (= op 2) (+ delivered len) delivered)))",
    ]


QUEUE_HYPS = ["(and (>= op 0) (<= op 2))", "(>= cap 0)", "(and (>= len 0) (<= len cap))", "(= (- accepted delivered) len)"]


def route_model(f: Facts) -> List[str]:
    kinds = " ".join(f"(k_{k})" for k in f.kinds)
    verdicts = " ".join(f"(v_{v})" for v in f.verdicts)
    gated = disj([f"(= k k_{g})" for g in f.gated])
    return [
        "; Route kinds, verdicts, and request methods (m_OTHER stands for every other method string)",
        f"(declare-datatypes ((Kind 0)) (({kinds})))",
        f"(declare-datatypes ((Verdict 0)) (({verdicts})))",
        "(declare-datatypes ((Method 0)) (((m_GET) (m_HEAD) (m_POST) (m_OTHER))))",
        "; authorize(kind, hostOk, originOk, tokenOk)",
        f"(define-fun gated ((k Kind)) Bool {gated})",
        "(define-fun authorize ((k Kind) (h Bool) (o Bool) (t Bool)) Verdict "
        "(ite (not h) v_bad_host (ite (not (gated k)) v_ok (ite (not o) v_bad_origin (ite t v_ok v_bad_token)))))",
        "; classifyRoute(method, path, ...) where r = resolvePath(path, ...)",
        "(define-fun classify ((m Method) (r Kind)) Kind "
        "(ite (= r k_not_found) r "
        "(ite (= r k_signal) (ite (= m m_POST) r k_method_not_allowed) "
        "(ite (= r k_live) (ite (= m m_GET) r k_method_not_allowed) "
        "(ite (or (= m m_GET) (= m m_HEAD)) r k_method_not_allowed)))))",
    ]


# ---------------------------------------------------------------------------
# Theorems
# ---------------------------------------------------------------------------


def build_theorems(f: Facts) -> List[Theorem]:
    ts: List[Theorem] = []

    def add(name: str, refs: Sequence[Tuple[str, str]], text: str, logic: str, decls: Sequence[str], hyps: Sequence[str], claim: str) -> None:
        ts.append(Theorem(name, tuple(pin_key(*r) for r in refs), text, logic, tuple(decls), tuple(hyps), claim))

    L = f.limits

    # --- tokensEqual -------------------------------------------------------
    n = L["tokenBytes"] * 2
    tok = [(SECURITY, "tokensEqual"), (SECURITY, "LIMITS")]
    decls, final = tokens_model(n)
    all_eq = conj([f"(= a{i} b{i})" for i in range(n)])
    add(
        "tokens_equal_iff_all_units_equal",
        tok,
        f"For two {n}-unit strings (the session token length, 2 * LIMITS.tokenBytes), the fold "
        "`diff |= a.charCodeAt(i) ^ b.charCodeAt(i)` ends at 0 exactly when every code unit matches. "
        "So tokensEqual returns true if and only if the strings are equal.",
        "QF_BV",
        decls,
        [],
        f"(= (= {final} (_ bv0 32)) {all_eq})",
    )
    add(
        "tokens_equal_accumulator_fits_16_bits",
        tok,
        "The int32 accumulator never sets a bit above bit 15, so JavaScript's signed 32-bit `|` and `^` "
        "cannot wrap or change sign while folding UTF-16 code units.",
        "QF_BV",
        decls,
        [],
        conj([f"(= ((_ extract 31 16) d{i}) (_ bv0 16))" for i in range(1, n + 1)]),
    )
    add(
        "tokens_equal_difference_is_sticky",
        tok,
        "Once any prefix has produced a non-zero accumulator, no later unit can cancel it back to 0: "
        "a mismatch at any position forces the final result to false.",
        "QF_BV",
        decls,
        [],
        conj([f"(=> (not (= d{i} (_ bv0 32))) (not (= {final} (_ bv0 32))))" for i in range(1, n + 1)]),
    )

    # --- escapeHtml --------------------------------------------------------
    esc = [(SECURITY, "escapeHtml"), (SECURITY, "HTML_ENTITIES"), (SHELL, "renderShell")]
    keys = sorted(f.entities)
    amp = ord("&")
    if amp not in f.entities:
        raise SuiteError("HTML_ENTITIES has no entry for '&'")
    markup = [k for k in keys if k != amp]
    decls, max_len = escape_model(f.entities)
    one = decls + [f"(declare-const c {U16})"]
    add(
        "escape_html_emits_no_markup_unit",
        esc,
        "For every UTF-16 code unit, no unit that escapeHtml emits is one of the escaped characters "
        "other than `&` (" + " ".join(repr(chr(k)) for k in markup) + "). Escaped text cannot open a tag or close a quoted attribute.",
        "ALL",
        one,
        [],
        conj([f"(=> (< {j} (esc_len c)) (not {one_of(f'(esc_{j} c)', markup)}))" for j in range(max_len)]),
    )
    add(
        "escape_html_ampersand_only_starts_an_entity",
        esc,
        "An emitted `&` is always the first unit of an entity from HTML_ENTITIES: it appears only at "
        "position 0 and only when the input unit is one of the table keys.",
        "ALL",
        one,
        [],
        conj([f"(=> (and (< {j} (esc_len c)) (= (esc_{j} c) {bv(amp)})) (and (= {j} 0) {one_of('c', keys)}))" for j in range(max_len)]),
    )
    add(
        "escape_html_passes_other_units_through",
        esc,
        "A code unit that is not a table key is emitted unchanged as exactly one unit, so lone surrogates "
        "and astral characters survive intact.",
        "ALL",
        one,
        [f"(not {one_of('c', keys)})"],
        "(and (= (esc_len c) 1) (= (esc_0 c) c))",
    )
    interior = disj([in_range("x", ord("a"), ord("z")), in_range("x", ord("0"), ord("9")), f"(= x {bv(ord('#'))})"])
    shape = [f"(= (esc_0 c) {bv(amp)})", "(>= (esc_len c) 3)"]
    for j in range(1, max_len):
        shape.append(
            f"(=> (< {j} (esc_len c)) (ite (= {j} (- (esc_len c) 1)) (= (esc_{j} c) {bv(ord(';'))}) (entity_body (esc_{j} c))))"
        )
    add(
        "escape_html_entity_shape",
        esc,
        "Every table key becomes `&`, then one or more units from [a-z0-9#], then `;`. Each entity is a "
        "well-formed HTML character reference that ends where the decoder expects.",
        "ALL",
        one + [f"(define-fun entity_body ((x {U16})) Bool {interior})"],
        [one_of("c", keys)],
        conj(shape),
    )
    two = decls + [f"(declare-const c1 {U16})", f"(declare-const c2 {U16})"]
    is_prefix = conj(["(<= (esc_len c1) (esc_len c2))"] + [f"(=> (< {j} (esc_len c1)) (= (esc_{j} c1) (esc_{j} c2)))" for j in range(max_len)])
    add(
        "escape_html_is_prefix_free",
        esc,
        "For two different input units, the output of one is never a prefix of the output of the other. "
        "The encoding is therefore injective and uniquely decodable: distinct strings escape to distinct strings.",
        "ALL",
        two,
        ["(not (= c1 c2))"],
        f"(not {is_prefix})",
    )
    add(
        "escape_html_length_bound",
        esc,
        f"Each input unit becomes between 1 and {max_len} output units (the longest entity in the table), "
        "so escaping grows a string by at most that factor.",
        "ALL",
        one,
        [],
        f"(and (>= (esc_len c) 1) (<= (esc_len c) {max_len}))",
    )

    # --- asciiLower --------------------------------------------------------
    low = [(SECURITY, "asciiLower")]
    lo, hi, delta = f.lower
    decls = lower_model(lo, hi, delta) + [f"(declare-const c {U16})"]
    add("ascii_lower_idempotent", low, "asciiLower applied twice equals asciiLower applied once, for every code unit.", "QF_BV", decls, [], "(= (lower (lower c)) (lower c))")
    add(
        "ascii_lower_output_has_no_uppercase",
        low,
        f"No output unit lies in {lo}..{hi} (ASCII A-Z), so comparisons after asciiLower are ASCII case-insensitive.",
        "QF_BV",
        decls,
        [],
        f"(not {in_range('(lower c)', lo, hi)})",
    )
    add(
        "ascii_lower_changes_only_uppercase",
        low,
        f"A unit changes only if it was in {lo}..{hi}; the change is exactly +{delta}, lands in ASCII a-z, and cannot overflow 16 bits.",
        "QF_BV",
        decls,
        ["(not (= (lower c) c))"],
        f"(and {in_range('c', lo, hi)} (= (lower c) (bvadd c {bv(delta)})) {in_range('(lower c)', ord('a'), ord('z'))} (bvugt (lower c) c))",
    )
    decls2 = lower_model(lo, hi, delta) + [f"(declare-const c1 {U16})", f"(declare-const c2 {U16})"]
    add(
        "ascii_lower_collides_only_on_ascii_case",
        low,
        "Two different units fold to the same unit only when they are the upper- and lower-case forms of one ASCII letter. "
        "No non-ASCII unit (for example U+212A KELVIN SIGN) can fold onto an ASCII letter.",
        "QF_BV",
        decls2,
        ["(not (= c1 c2))", "(= (lower c1) (lower c2))"],
        f"(or (and {in_range('c1', lo, hi)} (= c2 (bvadd c1 {bv(delta)}))) (and {in_range('c2', lo, hi)} (= c1 (bvadd c2 {bv(delta)}))))",
    )

    # --- Host name classes -------------------------------------------------
    names = [(SECURITY, "isRebindSafeName"), (SECURITY, "isDottedDigits"), (SECURITY, "isBracketedIpv6")]
    decls = class_model(f) + [f"(declare-const c {U16})"]
    add(
        "dotted_digits_class_has_no_letters",
        [(SECURITY, "isDottedDigits")],
        "A unit accepted by isDottedDigits is an ASCII digit or `.`: never a letter, `-`, `_`, `:`, `/`, `@`, or `%`. "
        "A name made of such units has no alphabetic label, so it cannot be a registrable DNS name.",
        "QF_BV",
        decls,
        ["(dotted_unit c)"],
        f"(and {in_range('c', ord('.'), ord('9'))} (not {in_range('c', ord('a'), ord('z'))}) (not (dns_only_unit c)) (not {one_of('c', [ord(x) for x in ':/@%'])}))",
    )
    add(
        "ipv6_class_has_no_dns_only_letters",
        [(SECURITY, "isBracketedIpv6")],
        "A unit accepted inside the brackets is a digit, a-f, `:`, or `.`: never g-z, A-Z, `-`, `_`, `/`, `@`, `%`, `[`, or `]`.",
        "QF_BV",
        decls,
        ["(v6_unit c)"],
        f"(and (not (dns_only_unit c)) (not {one_of('c', [ord(x) for x in '/@%[]'])}) (bvule c {bv(ord('f'))}))",
    )
    decls = name_model(f)
    add(
        "rebind_safe_name_has_no_dns_label",
        names,
        f"For every lowercased name of up to {NAME_UNITS} units: if isRebindSafeName accepts it and it is not the "
        "literal `localhost`, then no unit is g-z, A-Z, `-`, or `_`, and the name is either all digits and dots "
        "or starts with `[`. An attacker-controlled DNS name (which needs an alphabetic top-level label and no "
        "brackets) is rejected, which is what defeats DNS rebinding.",
        "ALL",
        decls,
        name_hyps() + ["rebind_safe", "(not is_localhost)"],
        conj([f"(=> (< {i} n) (not (dns_only_unit s{i})))" for i in range(NAME_UNITS)] + [f"(or is_dotted (= s0 {bv(f.v6_open)}))", "(> n 0)"]),
    )
    add(
        "rebind_safe_name_classes_are_disjoint",
        names,
        "The three accepted name classes (the `localhost` literal, digits-and-dots, bracketed IPv6) never overlap, "
        "so each accepted name has exactly one reading.",
        "ALL",
        decls,
        name_hyps(),
        "(and (not (and is_localhost is_dotted)) (not (and is_localhost is_bracketed)) (not (and is_dotted is_bracketed)))",
    )
    add(
        "bracketed_ipv6_has_one_bracket_pair",
        [(SECURITY, "isBracketedIpv6")],
        "An accepted bracketed name has `[` only at the start and `]` only at the end: no interior unit is a "
        "bracket, so a name cannot smuggle a second host after a closing bracket.",
        "ALL",
        decls,
        name_hyps() + ["is_bracketed"],
        conj(
            [f"(>= n {f.v6_min_len})", f"(= s0 {bv(f.v6_open)})", f"(= s_last {bv(f.v6_close)})"]
            + [f"(=> (< {i} (- n 1)) (not {one_of(f's{i}', [f.v6_open, f.v6_close])}))" for i in range(1, NAME_UNITS)]
        ),
    )

    # --- isAllowedHost / isAllowedOrigin gates -----------------------------
    host_decls = [
        "; header_null: the Host header is absent; ends_with: the lowercased header ends with `:<port>`",
        "; port_is_80: the bound port is 80; safe: isRebindSafeName(name); is_bind: name equals the bind host",
        "(declare-const header_null Bool)",
        "(declare-const ends_with Bool)",
        "(declare-const port_is_80 Bool)",
        "(declare-const safe Bool)",
        "(declare-const is_bind Bool)",
        "(declare-const h_len Int)",
        "(declare-const suffix_len Int)",
        "(define-fun allowed () Bool (ite header_null false (ite ends_with (or safe is_bind) (ite port_is_80 (or safe is_bind) false))))",
        "(define-fun slice_end () Int (- h_len suffix_len))",
    ]
    add(
        "allowed_host_gate",
        [(SECURITY, "isAllowedHost"), (SECURITY, "displayHost")],
        "isAllowedHost returns true only for a present header whose name is rebind-safe or equals the bind host, "
        "and, unless the port is 80, only when the header ends with `:<port>`. When the suffix matches, the "
        "slice end index `h.length - suffix.length` is non-negative and drops at least `:` plus one digit.",
        "ALL",
        host_decls,
        ["(>= h_len 0)", "(>= suffix_len 2)", "(=> ends_with (>= h_len suffix_len))"],
        "(and (=> allowed (and (not header_null) (or safe is_bind) (or ends_with port_is_80))) "
        "(=> (and allowed (not is_bind)) safe) "
        "(=> ends_with (and (>= slice_end 0) (< slice_end h_len))))",
    )
    sch = f.scheme
    k = len(sch) + 1
    origin_decls = lower_model(lo, hi, delta) + [f"; o[0..{k}): the first {k} code units of the Origin header; origin_len its length"]
    origin_decls += [f"(declare-const o{i} {U16})" for i in range(k)]
    origin_decls += [
        "(declare-const origin_len Int)",
        "(declare-const host_len Int)",
        "; rest_equal: the units after the scheme equal asciiLower(host)",
        "(declare-const rest_equal Bool)",
        "(define-fun origin_matches () Bool (and (= origin_len (+ "
        + str(len(sch))
        + " host_len)) "
        + conj([f"(= (lower o{i}) {bv(c)})" for i, c in enumerate(sch)])
        + " rest_equal))",
    ]
    https = [ord(ch) for ch in "https"]
    add(
        "allowed_origin_scheme_is_exact",
        [(SECURITY, "isAllowedOrigin"), (SECURITY, "asciiLower")],
        "A present Origin matches only if its first units, ASCII-lowercased, are exactly `"
        + "".join(chr(c) for c in sch)
        + "` and its length is that prefix plus the Host header. An `https` origin, the literal `null`, and any "
        "origin shorter than the scheme never match.",
        "ALL",
        origin_decls,
        ["(>= origin_len 0)", "(>= host_len 0)", "origin_matches"],
        conj(
            [
                f"(not {conj([f'(= (lower o{i}) {bv(c)})' for i, c in enumerate(https)])})",
                f"(not (= (lower o0) {bv(ord('n'))}))",
                f"(>= origin_len {len(sch)})",
                f"(= (lower o{len(sch) - 3}) {bv(ord(':'))})",
            ]
        ),
    )

    # --- parseIndex --------------------------------------------------------
    idx = [(ROUTE, "parseIndex"), (SECURITY, "LIMITS")]
    d = f.index
    decls, hyps = digits_model(d, "")
    bound = d.base**d.max_len
    add(
        "parse_index_value_is_exact_and_bounded",
        idx,
        f"When parseIndex returns a number, it is in 0..{bound - 1} and every intermediate `n * {d.base} + d` is a "
        f"non-negative integer at most 2^53 - 1, so float64 arithmetic is exact (LIMITS.mdxIndexDigits = {d.max_len}).",
        "QF_LIA",
        decls,
        hyps + ["ok"],
        conj(["(>= val 0)", f"(< val {bound})"] + [f"(=> (<= {i} n) (and (>= acc{i} 0) (<= acc{i} {MAX_SAFE_INTEGER})))" for i in range(1, d.max_len + 1)]),
    )
    add(
        "parse_index_accepts_only_ascii_digits",
        idx,
        "When parseIndex returns a number, every code unit is an ASCII digit 0-9. Signs, dots, exponents, "
        "whitespace, slashes, and non-ASCII digits are all rejected.",
        "QF_LIA",
        decls,
        hyps + ["ok"],
        conj([f"(=> (< {i} n) (and (>= u{i} {ord('0')}) (<= u{i} {ord('9')})))" for i in range(d.max_len)]),
    )
    add(
        "parse_index_length_determines_magnitude",
        idx,
        "A multi-digit accepted index has no leading zero, so an accepted string of k digits has a value of at "
        f"least {d.base}^(k-1) and below {d.base}^k.",
        "QF_LIA",
        decls,
        hyps + ["ok"],
        conj([f"(=> (= n {i}) (and (>= val {d.base ** (i - 1) if i > 1 else 0}) (< val {d.base ** i})))" for i in range(1, d.max_len + 1)]),
    )
    d1, h1 = digits_model(d, "p_")
    d2, h2 = digits_model(d, "q_")
    add(
        "parse_index_is_injective",
        idx,
        "Two accepted strings with the same value are the same string: same length and same code units. "
        "Each MDX module therefore has exactly one URL.",
        "QF_LIA",
        d1 + d2,
        h1 + h2 + ["p_ok", "q_ok", "(= p_val q_val)"],
        conj(["(= p_n q_n)"] + [f"(=> (< {i} p_n) (= p_u{i} q_u{i}))" for i in range(d.max_len)]),
    )
    add(
        "mdx_route_index_is_in_bounds",
        [(ROUTE, "resolvePath"), (ROUTE, "parseIndex")],
        "resolvePath returns an `mdx` route only when `index !== null && index < mdxCount`. For any array length "
        "mdxCount, that index is a valid position: 0 <= index <= mdxCount - 1, and mdxCount is at least 1.",
        "QF_LIA",
        decls + ["(declare-const mdx_count Int)"],
        hyps + ["(>= mdx_count 0)", "ok", "(< val mdx_count)"],
        "(and (>= val 0) (<= val (- mdx_count 1)) (>= mdx_count 1))",
    )

    # --- parseEdge / parseWindowSize --------------------------------------
    win = [(SECURITY, "parseEdge"), (SECURITY, "parseWindowSize"), (SECURITY, "LIMITS")]
    e = f.edge
    decls, hyps = digits_model(e, "")
    w_min, w_max = L["windowMin"], L["windowMax"]
    decls.append(f"(define-fun edge_ok () Bool (and ok (not (or (< val {w_min}) (> val {w_max})))))")
    add(
        "window_edge_is_within_limits",
        win,
        f"An accepted window edge is an integer in {w_min}..{w_max}, every intermediate accumulation is exact in "
        "float64, and the value is far below 1e21, so `${w}` prints plain decimal digits with no exponent.",
        "QF_LIA",
        decls,
        hyps + ["edge_ok"],
        conj(
            [f"(>= val {w_min})", f"(<= val {w_max})", f"(< val {10**21})"]
            + [f"(=> (<= {i} n) (and (>= acc{i} 0) (<= acc{i} {MAX_SAFE_INTEGER})))" for i in range(1, e.max_len + 1)]
        ),
    )
    add(
        "window_edge_accepts_only_ascii_digits",
        win,
        "An accepted edge consists only of ASCII digits. A space, `-`, `,`, `=`, or a second `x` anywhere in the "
        "edge is rejected, so `--window-size` cannot carry an extra browser flag.",
        "QF_LIA",
        decls,
        hyps + ["edge_ok"],
        conj([f"(=> (< {i} n) (and (>= u{i} {ord('0')}) (<= u{i} {ord('9')})))" for i in range(e.max_len)] + [f"(>= n 1)", f"(<= n {e.max_len})"]),
    )
    digits_needed = len(str(w_max))
    add(
        "window_limits_are_reachable",
        win,
        f"The digit limit does not hide the range limit: LIMITS.windowDigits ({e.max_len}) is enough to write "
        f"LIMITS.windowMax ({w_max}), and an edge with fewer than {len(str(w_min))} digits is always rejected.",
        "QF_LIA",
        decls,
        hyps + ["ok"],
        f"(and (>= {e.max_len} {digits_needed}) (=> (< n {len(str(w_min))}) (not edge_ok)))",
    )

    # --- livenessStep / onSocket -------------------------------------------
    lv = [(LIVENESS, "livenessStep"), (SERVER, "onSocket")]
    decls = liveness_model()
    add(
        "liveness_invariant_holds_initially",
        lv,
        "The initial state { live: 0, ever: false, closed: false } satisfies the invariant.",
        "QF_LIA",
        decls,
        [],
        "(inv 0 false false)",
    )
    add(
        "liveness_invariant_preserved_by_open",
        lv,
        "From any state that satisfies the invariant, an `open` event leads to a state that satisfies it, with "
        "live at least 1 and still an exact float64 integer.",
        "QF_LIA",
        decls,
        ["(inv live ever closed)", f"(< live {MAX_SAFE_INTEGER})", "is_open"],
        f"(and (inv live2 ever2 closed2) (>= live2 1) (<= live2 {MAX_SAFE_INTEGER}))",
    )
    add(
        "liveness_invariant_preserved_by_close",
        lv,
        "From any state that satisfies the invariant, a `close` event leads to a state that satisfies it; live never goes negative.",
        "QF_LIA",
        decls,
        ["(inv live ever closed)", "(not is_open)"],
        "(and (inv live2 ever2 closed2) (>= live2 0) (<= live2 live))",
    )
    add(
        "liveness_closed_is_monotone",
        lv,
        "No event clears `closed` or `ever`. Because onSocket resolves each promise only on a false-to-true edge, "
        "`opened` and `closed` each fire at most once.",
        "QF_LIA",
        decls,
        [],
        "(and (=> closed closed2) (=> ever ever2))",
    )
    add(
        "liveness_closes_only_when_last_socket_leaves",
        lv,
        "`closed` turns true only on a `close` event, only after some socket has connected, and only when that "
        "event takes the live count from at most 1 to 0.",
        "QF_LIA",
        decls,
        ["(inv live ever closed)", "(not closed)", "closed2"],
        "(and (not is_open) ever (= live2 0) (<= live 1))",
    )
    add(
        "liveness_open_never_closes",
        lv,
        "An `open` event never changes `closed`, always sets `ever`, and raises live by exactly 1.",
        "QF_LIA",
        decls,
        ["is_open"],
        "(and (= closed2 closed) ever2 (= live2 (+ live 1)))",
    )
    add(
        "liveness_close_before_open_is_a_no_op",
        lv,
        "A `close` event before any socket has connected leaves the state unchanged, so a stray close cannot end the session.",
        "QF_LIA",
        decls,
        ["(inv live ever closed)", "(not ever)", "(not is_open)"],
        "(and (= live2 live) (= ever2 ever) (= closed2 closed) (not closed2))",
    )
    add(
        "liveness_stays_open_while_another_socket_remains",
        lv,
        "With two or more live sockets and `closed` false, a `close` event leaves `closed` false and live at least 1.",
        "QF_LIA",
        decls,
        ["(inv live ever closed)", "(not closed)", "(>= live 2)", "(not is_open)"],
        "(and (not closed2) (>= live2 1))",
    )

    # --- signal queue ------------------------------------------------------
    sq = [(SIGNALS, "push"), (SIGNALS, "shift"), (SIGNALS, "drain")]
    decls = queue_model()
    add(
        "queue_length_stays_within_capacity",
        sq,
        "For push, shift, and drain alike: if 0 <= length <= capacity before the operation, the same holds after.",
        "QF_LIA",
        decls,
        QUEUE_HYPS,
        "(and (>= len2 0) (<= len2 cap))",
    )
    add(
        "queue_loses_no_accepted_signal",
        sq,
        "Accepted minus delivered always equals the number buffered: every signal a push accepted is returned by "
        "exactly one shift or drain, and none is delivered twice.",
        "QF_LIA",
        decls,
        QUEUE_HYPS,
        "(and (= (- accepted2 delivered2) len2) (>= delivered2 delivered) (>= accepted2 accepted))",
    )
    add(
        "queue_refuses_only_when_full",
        sq,
        "A push is refused exactly when the queue is at capacity, and a refused push leaves the length unchanged; "
        "an accepted push grows it by exactly 1.",
        "QF_LIA",
        decls,
        QUEUE_HYPS + ["(= op 0)"],
        "(and (= push_refused (= len cap)) (=> push_refused (and (= len2 len) (= refused2 (+ refused 1)) (= accepted2 accepted))) "
        "(=> (not push_refused) (and (= len2 (+ len 1)) (= refused2 refused) (= accepted2 (+ accepted 1)))))",
    )
    add(
        "queue_drain_empties_and_delivers_all",
        sq,
        "A drain returns every buffered signal and leaves the queue empty.",
        "QF_LIA",
        decls,
        QUEUE_HYPS + ["(= op 2)"],
        "(and (= len2 0) (= (- delivered2 delivered) len))",
    )
    body_max, q_max = L["signalBodyBytes"], L["signalQueue"]
    add(
        "signal_stop_preserves_eof",
        [(SERVER, "receiveSignal"), (SIGNALS, "push"), (SIGNALS, "shift"), (SECURITY, "LIMITS")],
        "After shutdown a late body leaves the backlog unchanged. Each successful read reduces it by one. "
        "Once the stopped queue is empty it stays empty.",
        "QF_LIA",
        [
            "(declare-const len Int)",
            "(declare-const stopped Bool)",
            "(declare-const arrival Bool)",
            f"(define-fun accept () Bool (and arrival (not stopped) (< len {q_max})))",
            "(define-fun read_item () Bool (and (not arrival) (> len 0)))",
            "(define-fun len2 () Int (ite accept (+ len 1) (ite read_item (- len 1) len)))",
        ],
        ["(>= len 0)", f"(<= len {q_max})", "stopped"],
        "(and (=> arrival (= len2 len)) (=> read_item (= len2 (- len 1))) (=> (= len 0) (= len2 0)))",
    )
    add(
        "signal_buffer_memory_is_bounded",
        [(SIGNALS, "push"), (SERVER, "receiveSignal"), (SECURITY, "LIMITS")],
        f"With the default capacity LIMITS.signalQueue ({q_max}) and each body at most LIMITS.signalBodyBytes "
        f"({body_max}), the bytes of request bodies behind buffered signals never exceed {q_max * body_max} "
        "(1 GiB), and that product is an exact float64 integer.",
        "QF_LIA",
        ["(declare-const len Int)", "(declare-const total_bytes Int)"],
        ["(>= len 0)", f"(<= len {q_max})", "(>= total_bytes 0)", f"(<= total_bytes (* len {body_max}))"],
        f"(and (<= total_bytes {q_max * body_max}) (<= {q_max * body_max} {MAX_SAFE_INTEGER}))",
    )

    # --- authorize / classifyRoute ----------------------------------------
    rt = [(ROUTE, "authorize"), (ROUTE, "classifyRoute"), (ROUTE, "resolvePath")]
    base = route_model(f)
    av = base + ["(declare-const k Kind)", "(declare-const h Bool)", "(declare-const o Bool)", "(declare-const t Bool)"]
    add(
        "authorize_ok_requires_allowed_host",
        [(ROUTE, "authorize")],
        "For every route kind, verdict `ok` implies the Host header was acceptable. No route is reachable under a foreign Host.",
        "ALL",
        av,
        [],
        "(=> (= (authorize k h o t) v_ok) h)",
    )
    add(
        "authorize_gated_routes_need_host_origin_and_token",
        [(ROUTE, "authorize")],
        "For the state-changing kinds (" + ", ".join(f.gated) + "), the verdict is `ok` if and only if Host, Origin, and token are all acceptable.",
        "ALL",
        av,
        ["(gated k)"],
        "(= (= (authorize k h o t) v_ok) (and h o t))",
    )
    add(
        "authorize_verdict_precedence",
        [(ROUTE, "authorize")],
        "Refusals are reported in a fixed order: bad_host before bad_origin before bad_token. Each verdict "
        "names exactly the first failed check.",
        "ALL",
        av,
        [],
        "(and (= (= (authorize k h o t) v_bad_host) (not h)) "
        "(= (= (authorize k h o t) v_bad_origin) (and h (gated k) (not o))) "
        "(= (= (authorize k h o t) v_bad_token) (and h (gated k) o (not t))))",
    )
    add(
        "authorize_reveals_token_result_only_to_same_origin",
        [(ROUTE, "authorize")],
        "The verdict depends on the token only when Host and Origin already passed on a gated route. A foreign "
        "origin sees the same verdict for a right and a wrong token, so it cannot use responses to test guesses.",
        "ALL",
        av + ["(declare-const t2 Bool)"],
        ["(not (= (authorize k h o t) (authorize k h o t2)))"],
        "(and h o (gated k))",
    )
    add(
        "authorize_ungated_routes_ignore_origin_and_token",
        [(ROUTE, "authorize")],
        "For every kind other than the gated ones, the verdict is a function of the Host check alone.",
        "ALL",
        av + ["(declare-const o2 Bool)", "(declare-const t2 Bool)"],
        ["(not (gated k))"],
        "(and (= (authorize k h o t) (authorize k h o2 t2)) (= (= (authorize k h o t) v_ok) h))",
    )
    cv = base + ["(declare-const m Method)", "(declare-const r Kind)"]
    resolve_hyp = "(not (= r k_method_not_allowed))"
    content = [k for k in f.kinds if k not in ("signal", "live", "method_not_allowed", "not_found")]
    add(
        "route_signal_requires_post",
        rt,
        "classifyRoute returns `signal` only for method POST, and `live` only for method GET.",
        "ALL",
        cv,
        [resolve_hyp],
        "(and (=> (= (classify m r) k_signal) (and (= m m_POST) (= r k_signal))) (=> (= (classify m r) k_live) (and (= m m_GET) (= r k_live))))",
    )
    add(
        "route_content_requires_get_or_head",
        rt,
        "classifyRoute returns a content kind (" + ", ".join(content) + ") only for GET or HEAD, and only when resolvePath chose that same kind.",
        "ALL",
        cv,
        [resolve_hyp],
        f"(=> {disj([f'(= (classify m r) k_{k})' for k in content])} (and (or (= m m_GET) (= m m_HEAD)) (= (classify m r) r)))",
    )
    add(
        "route_not_found_is_method_independent",
        rt,
        "An unknown path is `not_found` for every method, and `not_found` is returned only for an unknown path: "
        "the method never turns an unknown path into content or the reverse.",
        "ALL",
        cv + ["(declare-const m2 Method)"],
        [resolve_hyp],
        "(and (= (= (classify m r) k_not_found) (= r k_not_found)) (=> (= r k_not_found) (= (classify m r) (classify m2 r))))",
    )
    add(
        "route_result_is_the_resource_or_405",
        rt,
        "classifyRoute never substitutes one resource for another: the result is either the kind resolvePath chose or `method_not_allowed`.",
        "ALL",
        cv,
        [resolve_hyp],
        "(or (= (classify m r) r) (= (classify m r) k_method_not_allowed))",
    )
    add(
        "signal_end_to_end_gate",
        [(ROUTE, "authorize"), (ROUTE, "classifyRoute"), (SERVER, "receiveSignal")],
        "Composing the router with the authorizer as the server does: a request reaches receiveSignal (routed to "
        "`signal` with verdict `ok`) only if it is a POST with an acceptable Host, an acceptable Origin, and the "
        "session token. The same holds for the liveness socket with GET.",
        "ALL",
        cv + ["(declare-const h Bool)", "(declare-const o Bool)", "(declare-const t Bool)"],
        [resolve_hyp, "(= (authorize (classify m r) h o t) v_ok)", "(or (= (classify m r) k_signal) (= (classify m r) k_live))"],
        "(and h o t (=> (= (classify m r) k_signal) (= m m_POST)) (=> (= (classify m r) k_live) (= m m_GET)))",
    )

    # --- receiveSignal / normalizeSignalName -------------------------------
    add(
        "signal_body_size_gate",
        [(SERVER, "receiveSignal"), (SECURITY, "LIMITS")],
        f"JSON.parse runs only when the declared Content-Length is a number at most LIMITS.signalBodyBytes ({body_max}) "
        "and the bytes actually read are at most that limit. A NaN Content-Length is refused, because the gate is "
        "written `!(declared <= limit)`.",
        "QF_LIA",
        [
            "; declared_nan: Number(content-length) is NaN; declared: its value otherwise; actual: raw.byteLength",
            "(declare-const declared_nan Bool)",
            "(declare-const declared Int)",
            "(declare-const actual Int)",
            f"(define-fun declared_le () Bool (and (not declared_nan) (<= declared {body_max})))",
            f"(define-fun parsed () Bool (and (not (not declared_le)) (not (> actual {body_max}))))",
        ],
        ["(>= actual 0)"],
        f"(and (=> parsed (and (<= actual {body_max}) (not declared_nan) (<= declared {body_max}))) (=> declared_nan (not parsed)))",
    )
    name_max = L["signalNameLength"]
    add(
        "signal_name_length_bound",
        [(SECURITY, "normalizeSignalName"), (SECURITY, "LIMITS")],
        f"normalizeSignalName returns at most LIMITS.signalNameLength ({name_max}) code units, never lengthens its "
        "input, and leaves a name already within the limit at its full length.",
        "QF_LIA",
        [
            "; len: length of the coerced string; slice(0, limit) has length min(len, limit)",
            "(declare-const len Int)",
            f"(define-fun out_len () Int (ite (> len {name_max}) {name_max} len))",
        ],
        ["(>= len 0)"],
        f"(and (<= out_len {name_max}) (<= out_len len) (=> (<= len {name_max}) (= out_len len)))",
    )

    names_seen = [t.name for t in ts]
    if len(set(names_seen)) != len(names_seen):
        raise SuiteError("duplicate theorem name")
    pinned = {pin_key(rel, name) for rel, name, _ in PINNED}
    used = {ref for t in ts for ref in t.refs}
    if used - pinned:
        raise SuiteError(f"theorem references unpinned source: {sorted(used - pinned)}")
    if pinned - used:
        raise SuiteError(f"pinned source with no theorem: {sorted(pinned - used)}")
    return ts


def build_negative_controls(f: Facts) -> List[Theorem]:
    """Known-FALSE variants. Each must come back `sat`, proving the harness can find a counterexample."""
    out: List[Theorem] = []
    n = f.limits["tokenBytes"] * 2
    decls, final = tokens_model(n, fold="overwrite")
    out.append(
        Theorem(
            "control_tokens_fold_without_or",
            (),
            "With `diff = a[i] ^ b[i]` (assignment instead of `|=`), equality of all units is no longer equivalent to diff == 0.",
            "QF_BV",
            tuple(decls),
            (),
            f"(= (= {final} (_ bv0 32)) {conj([f'(= a{i} b{i})' for i in range(n)])})",
        )
    )
    weakened = {k: v for k, v in f.entities.items() if k != ord("'")}
    decls, max_len = escape_model(weakened)
    markup = [k for k in sorted(f.entities) if k != ord("&")]
    out.append(
        Theorem(
            "control_escape_without_apostrophe",
            (),
            "With the `'` entry removed from the table, an emitted unit can be a markup character.",
            "ALL",
            tuple(decls + [f"(declare-const c {U16})"]),
            (),
            conj([f"(=> (< {j} (esc_len c)) (not {one_of(f'(esc_{j} c)', markup)}))" for j in range(max_len)]),
        )
    )
    out.append(
        Theorem(
            "control_liveness_close_without_clamp",
            (),
            "With `live - 1` instead of the clamped decrement, a close event can break the invariant.",
            "QF_LIA",
            tuple(liveness_model(clamp=False)),
            ("(inv live ever closed)", "(not is_open)"),
            "(and (inv live2 ever2 closed2) (>= live2 0))",
        )
    )
    loose = dataclasses.replace(f.index, leading_zero=None)
    d1, h1 = digits_model(loose, "p_")
    d2, h2 = digits_model(loose, "q_")
    out.append(
        Theorem(
            "control_parse_index_without_leading_zero_rule",
            (),
            "Without the leading-zero rule, `0` and `00` parse to the same value, so the parse is not injective.",
            "QF_LIA",
            tuple(d1 + d2),
            tuple(h1 + h2 + ["p_ok", "q_ok", "(= p_val q_val)"]),
            conj(["(= p_n q_n)"] + [f"(=> (< {i} p_n) (= p_u{i} q_u{i}))" for i in range(loose.max_len)]),
        )
    )
    return out


# ---------------------------------------------------------------------------
# Proof files on disk
# ---------------------------------------------------------------------------


def generate_files(theorems: Sequence[Theorem]) -> Dict[str, str]:
    files: Dict[str, str] = {}
    for t in theorems:
        files[f"{t.name}.smt2"] = t.render()
        if t.hyps:
            files[f"vacuity/{t.name}.smt2"] = t.render_vacuity()
    return files


def check_disk(files: Dict[str, str]) -> List[str]:
    failures: List[str] = []
    on_disk = {p.relative_to(PROOFS).as_posix() for p in PROOFS.rglob("*.smt2")} if PROOFS.is_dir() else set()
    for rel in sorted(set(files) - on_disk):
        failures.append(f"proof file missing on disk: verify/smt/proofs/{rel} (run --write)")
    for rel in sorted(on_disk - set(files)):
        failures.append(f"stale proof file with no generator: verify/smt/proofs/{rel}")
    for rel in sorted(set(files) & on_disk):
        if (PROOFS / rel).read_text(encoding="utf-8") != files[rel]:
            failures.append(f"proof file differs from generator output: verify/smt/proofs/{rel} (run --write)")
    return failures


def write_disk(files: Dict[str, str]) -> None:
    VACUITY.mkdir(parents=True, exist_ok=True)
    for stale in PROOFS.rglob("*.smt2"):
        if stale.relative_to(PROOFS).as_posix() not in files:
            stale.unlink()
    for rel, text in files.items():
        (PROOFS / rel).write_text(text, encoding="utf-8")


# ---------------------------------------------------------------------------
# Solving
# ---------------------------------------------------------------------------


def solve(z3: str, text: str) -> Tuple[str, float]:
    """Run Z3 on SMT-LIB2 text from stdin. Returns (answer, seconds); answer is the first output line."""
    start = time.monotonic()
    try:
        proc = subprocess.run(
            [z3, "-smt2", "-in", f"-T:{Z3_TIMEOUT_S}"],
            input=text,
            capture_output=True,
            text=True,
            timeout=Z3_TIMEOUT_S + 30,
        )
    except subprocess.TimeoutExpired:
        return "timeout", time.monotonic() - start
    lines = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    if proc.returncode != 0 or len(lines) != 1 or lines[0] not in ("sat", "unsat", "unknown"):
        detail = " | ".join(lines + proc.stderr.split("\n"))[:300]
        return f"error (exit {proc.returncode}): {detail}", time.monotonic() - start
    return lines[0], time.monotonic() - start


def run_queries(z3: str, queries: Sequence[Tuple[str, str, str]]) -> Tuple[int, List[str]]:
    """Solve (label, text, expected) triples. Returns (passed count, failures)."""
    failures: List[str] = []
    passed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda q: solve(z3, q[1]), queries))
    for (label, _text, expected), (answer, seconds) in zip(queries, results):
        ok = answer == expected
        print(f"  {'ok  ' if ok else 'FAIL'} {label:<62} {answer:<7} {seconds:6.2f}s")
        if ok:
            passed += 1
        else:
            failures.append(f"{label}: expected {expected}, got {answer}")
    return passed, failures


def find_z3() -> str:
    z3 = shutil.which("z3")
    if not z3:
        raise SuiteError("z3 is not on PATH (fail closed: no solver, no proof)")
    return z3


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def self_test(f: Facts) -> int:
    failures: List[str] = []
    z3 = find_z3()
    print(f"negative controls ({subprocess.run([z3, '--version'], capture_output=True, text=True).stdout.strip()}):")
    controls = build_negative_controls(f)
    passed, bad = run_queries(z3, [(c.name, c.render(), "sat") for c in controls])
    failures += bad

    # A contradictory hypothesis set must be caught by the vacuity file.
    contradiction = Theorem("control_contradictory_hypotheses", (), "x", "QF_LIA", ("(declare-const x Int)",), ("(> x 0)", "(< x 0)"), "false")
    answer, _ = solve(z3, contradiction.render_vacuity())
    print(f"  {'ok  ' if answer == 'unsat' else 'FAIL'} {'contradictory hypotheses are not sat':<62} {answer}")
    if answer != "unsat":
        failures.append(f"vacuity control: expected unsat, got {answer}")

    # The pin extractor must see a one-character change inside a pinned function.
    original = read_source(SECURITY)
    before = compute_pins()
    try:
        _source_cache[SECURITY] = original.replace("diff |= a.charCodeAt(i)", "diff = a.charCodeAt(i)", 1)
        after = compute_pins()
        changed = sorted(k for k in before if before[k] != after[k])
        try:
            parse_facts()
            parsed = True
        except SuiteError:
            parsed = False
    finally:
        _source_cache[SECURITY] = original
    pin_ok = changed == [pin_key(SECURITY, "tokensEqual")] and not parsed
    print(f"  {'ok  ' if pin_ok else 'FAIL'} {'mutated tokensEqual changes exactly its pin and stops generation':<62}")
    if not pin_ok:
        failures.append(f"pin control: changed pins {changed}, generation still succeeded: {parsed}")

    for failure in failures:
        print(f"FAIL: {failure}", file=sys.stderr)
    if failures:
        return 1
    print(f"SMT self-test: {passed} known-false models sat, vacuity control unsat, pin control detected")
    return 0


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="smithers-webui SMT-LIB2 verification suite (fail closed)")
    parser.add_argument("--check", action="store_true", help="verify pins and on-disk proof files only; do not run the solver")
    parser.add_argument("--write", action="store_true", help="regenerate verify/smt/proofs/ from the current source")
    parser.add_argument("--update-pins", action="store_true", help="rewrite the pin file after re-reviewing the models")
    parser.add_argument("--pins", type=Path, default=PINS_FILE, help="pin file to check (default: verify/smt/model_pins.json)")
    parser.add_argument("--self-test", action="store_true", help="run negative controls: known-false models must be sat")
    parser.add_argument("--list", action="store_true", help="list claims and exit")
    args = parser.parse_args(argv)

    try:
        facts = parse_facts()
        theorems = build_theorems(facts)
        files = generate_files(theorems)

        if args.list:
            for t in theorems:
                print(f"{t.name}\n    {', '.join(t.refs)}\n    {t.claim_text}")
            return 0
        if args.self_test:
            return self_test(facts)
        if args.update_pins:
            pins = compute_pins()
            args.pins.write_text(json.dumps(pins, indent=2, sort_keys=True) + "\n", encoding="utf-8")
            print(f"wrote {len(pins)} pins to {args.pins}")
        if args.write:
            write_disk(files)
            print(f"wrote {len(files)} proof files to verify/smt/proofs/")
        if args.update_pins or args.write:
            return 0

        failures = check_pins(args.pins) + check_disk(files)
        vacuity = [t for t in theorems if t.hyps]
        pins = len(PINNED)
        if failures:
            for failure in failures:
                print(f"FAIL: {failure}", file=sys.stderr)
            print(f"SMT suite: FAILED before solving ({len(failures)} drift failures)", file=sys.stderr)
            return 1
        if args.check:
            print(f"SMT check: {pins} source pins verified, {len(files)} proof files match the generator (solver not run)")
            return 0

        z3 = find_z3()
        print(f"solver: {subprocess.run([z3, '--version'], capture_output=True, text=True).stdout.strip()}")
        print("theorems (expected unsat):")
        proved, bad = run_queries(z3, [(t.name, (PROOFS / f"{t.name}.smt2").read_text(encoding="utf-8"), "unsat") for t in theorems])
        failures += bad
        print("vacuity checks (expected sat):")
        satisfiable, bad = run_queries(
            z3, [(f"vacuity/{t.name}", (VACUITY / f"{t.name}.smt2").read_text(encoding="utf-8"), "sat") for t in vacuity]
        )
        failures += bad
        if failures:
            for failure in failures:
                print(f"FAIL: {failure}", file=sys.stderr)
            print(f"SMT suite: FAILED ({len(failures)} failures)", file=sys.stderr)
            return 1
        print(f"SMT suite: {proved} proofs unsat, {satisfiable} vacuity sat, {pins} source pins verified")
        return 0
    except SuiteError as err:
        print(f"FAIL: {err}", file=sys.stderr)
        print("SMT suite: FAILED (fail closed)", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
