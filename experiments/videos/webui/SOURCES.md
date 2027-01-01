# Sources

All read on 2026-12-25 (UTC).

| Evidence | Source |
| --- | --- |
| `evidence/npm.json` | npm registry: the search API and package documents. The file holds each URL and the query time |
| `evidence/history.json` | Git history of https://github.com/smithersai/webui, `main` at `2874d52`. The file holds the counting method |
| `evidence/excerpts.json` | `src/` at the same commit, with path and first line. MIT licensed by the project |
| `evidence/example_run.json` | `checks/run_example.ts`, run with `OFFLINE_CDN=1`. Its input is the “Decision gate” example in `SKILL.md` |
| `evidence/bench.json` | `bun bench/run.ts --json` in the checkout, on a shared 4-CPU Linux machine |
| `evidence/checks_run.json` | The project's own checks, run on the checkout, and the ones not run |

Other claims:

- Documented uses and the example: https://github.com/smithersai/webui/blob/2874d52497dae7ae7b310ef4c027b4d6e2dd00b2/SKILL.md
- “Very early. Expect bugs.”: https://github.com/smithersai/webui/blob/2874d52497dae7ae7b310ef4c027b4d6e2dd00b2/README.md
- Contents of npm 0.1.0: https://registry.npmjs.org/smithers-webui/-/smithers-webui-0.1.0.tgz
- How MCP Apps, Glimpse and Plannotator describe themselves: the `readme` field of each package URL in `evidence/npm.json`

Not available:

- Active users: no public figure found in these sources.
- GitHub stars and forks: the GitHub API was not reachable from the build machine.
- Download history: `api.npmjs.org` was not reachable. The weekly and monthly totals come from the registry search API.
