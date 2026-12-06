#!/usr/bin/env bash
# Run every quality gate. Exits non-zero at the first failure.
#
#   scripts/gates.sh            # full run
#   scripts/gates.sh --quick    # smaller fuzz campaigns and a quick benchmark
#
# Needs: bun, python3, z3, and Lean 4 (`lake`) on PATH. Gate sizes can be set
# with FUZZ_DIFFERENTIAL, FUZZ_PROTOCOL, FUZZ_MDX (iterations) and BENCH_ARGS.
set -euo pipefail
cd "$(dirname "$0")/.."

QUICK=0
[[ "${1:-}" == "--quick" ]] && QUICK=1
if [[ "$QUICK" == "1" ]]; then
  : "${FUZZ_DIFFERENTIAL:=2000}" "${FUZZ_PROTOCOL:=3000}" "${FUZZ_MDX:=500}" "${BENCH_ARGS:=--quick}"
else
  : "${FUZZ_DIFFERENTIAL:=100000}" "${FUZZ_PROTOCOL:=60000}" "${FUZZ_MDX:=10000}" "${BENCH_ARGS:=}"
fi

step() { printf '\n=== %s ===\n' "$1"; }

step "types"
bun run check:types

step "tests (no test may be skipped)"
REPORT="$(mktemp)"
NO_COLOR=1 bun --bun vitest run --reporter=default --reporter=json --outputFile="$REPORT"
bun -e '
const r = JSON.parse(await Bun.file(process.argv[1]).text())
const skipped = r.numPendingTests + r.numTodoTests
console.log(`tests: ${r.numPassedTests} passed, ${r.numFailedTests} failed, ${skipped} skipped, ${r.numTotalTestSuites} suites, ${r.testResults.length} files`)
if (r.numFailedTests !== 0 || skipped !== 0 || r.numPassedTests !== r.numTotalTests) process.exit(1)
' "$REPORT"
rm -f "$REPORT"

step "lean 4 (warnings fail the build)"
(cd verify/lean && lake build --wfail)
python3 verify/lean/audit.py

step "smt (pinned, fail closed)"
python3 verify/smt/run_smt_suite.py
python3 verify/smt/run_smt_suite.py --check
python3 verify/smt/run_smt_suite.py --self-test
MUTATED="$(mktemp)"
python3 - "$MUTATED" <<'PY'
import json, sys
pins = json.load(open("verify/smt/model_pins.json"))
key = sorted(pins)[0]
pins[key] = "0" * len(pins[key])
json.dump(pins, open(sys.argv[1], "w"))
PY
if python3 verify/smt/run_smt_suite.py --check --pins "$MUTATED" >/dev/null 2>&1; then
  echo "FAIL: the SMT suite accepted a mutated pin" >&2
  exit 1
fi
rm -f "$MUTATED"
echo "smt: a mutated pin fails the suite, as required"

step "safety audit (zero drift)"
python3 scripts/check-safety-audit.py --self-test
python3 scripts/check-safety-audit.py

step "fuzz"
bun fuzz/differential.ts --iterations "$FUZZ_DIFFERENTIAL"
bun fuzz/protocol.ts --iterations "$FUZZ_PROTOCOL"
bun fuzz/mdx.ts --iterations "$FUZZ_MDX"

step "bench (0-tolerance parity gate)"
# shellcheck disable=SC2086
bun bench/run.ts $BENCH_ARGS
bun bench/run.ts --self-test

printf '\nall gates passed\n'
