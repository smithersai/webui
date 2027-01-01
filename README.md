# smithers-webui

<pre align="center">
███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗
██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝
███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗
╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║
███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║
╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝
</pre>

<p align="center"><strong>Turn an agent’s Markdown and React components into a browser view.</strong></p>

<p align="center">
  <a href="#installation">Installation</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="#security-model">Security model</a>
</p>

## Overview

The `smithers-webui` skill and CLI render **React + MDX in a browser window**. Agents can put a plan, diff, or dashboard in front of you when a terminal makes it hard to compare options.

## Quickstart

Install [Bun](https://bun.sh/) 1.3.0 or newer and put `bun` on `PATH`. Even `npx smithers-webui` starts the CLI through Bun. For `npx`, use Node.js 22 or newer with npm.

The server runs locally. The browser needs HTTPS access to `esm.sh` for React 19 and `cdn.tailwindcss.com` for Tailwind CSS and its typography plugin. If the window is blank or unstyled, check that the browser can reach those hosts.

After [global installation](#install-globally-for-faster-startup), pipe this plan to the CLI. For a one-off run, replace `smithers-webui render` with `npx smithers-webui render`.

```sh
smithers-webui render << 'MDX'
import { Card, Badge } from 'smithers-webui/ui'

# Refactor plan

| Phase | Effort | Risk |
| ----- | ------ | ---- |
| 1 | 1 day | <Badge variant="success">low</Badge> |
| 2 | 3 days | <Badge variant="warn">medium</Badge> |

<Card>Approve when ready.</Card>
MDX
```

A chrome-less browser window opens with the rendered plan. The MDX is the agent's *message* to the user — piped, ephemeral, never a temp file.

## Installation

> [!NOTE]
> smithers-webui is a skill for coding agents. Install at least one supported agent first:
>
> - Claude Code — install [Claude Code](https://claude.com/product/claude-code) and run `claude /login`
> - Codex CLI — install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`

### Run without installing

```sh
npx smithers-webui --help
```

### Install the agent skill (Claude Code, Codex, Cursor, Antigravity)

Install via the standard Skills CLI (discovers [`skills/smithers-webui/SKILL.md`](./skills/smithers-webui/SKILL.md)):

```sh
npx skills add smithersai/webui
```

Or use `incur`'s built-in skill sync to install into every detected agent's skills directory (e.g. `~/.claude/skills/smithers-webui/SKILL.md`):

```sh
npx smithers-webui skills add
```

For project-scoped install (current directory only):

```sh
npx smithers-webui skills add --no-global
```

### Install globally for faster startup

```sh
npm i -g smithers-webui
```

After this `smithers-webui` is on `PATH`, so the agent invokes it directly instead of paying the `npx` startup tax on every render.

### Use as an MCP server (Claude Code, Codex, Cursor, Antigravity)

`smithers-webui --mcp` serves the `render` tool over stdio. Pass MDX file paths in `content`. The other options are `app`, `port`, `host`, `open`, `browser`, `windowSize` and `title`. For piped MDX, use the CLI directly (`smithers-webui render << 'MDX'`).

The call returns all events, including the user's signals, when the window closes. Send a progress token to receive events as they happen, starting with the `served` URL. Disconnecting the client closes its pages.

Auto-register with supported agents:

```sh
npx smithers-webui mcp add
# Target a specific agent or scope:
npx smithers-webui mcp add --agent claude-code
npx smithers-webui mcp add --agent cursor --no-global
```

Or configure your client manually:

- **Claude Code** (`claude mcp add`):
  ```sh
  claude mcp add smithers-webui -- npx -y smithers-webui --mcp
  ```
- **Codex CLI** (`~/.codex/config.toml`):
  ```toml
  [mcp_servers.smithers-webui]
  command = "npx"
  args = ["-y", "smithers-webui", "--mcp"]
  ```
- **Cursor** (`.cursor/mcp.json`) / **Antigravity** (`mcp_config.json`):
  ```json
  {
    "mcpServers": {
      "smithers-webui": {
        "command": "npx",
        "args": ["-y", "smithers-webui", "--mcp"]
      }
    }
  }
  ```

If you installed globally (`npm i -g smithers-webui`), replace `"command": "npx", "args": ["-y", "smithers-webui", "--mcp"]` with `"command": "smithers-webui", "args": ["--mcp"]`.

## CLI & exports

`smithers-webui render` reads MDX from piped stdin (preferred) or `--content <path>` (repeatable), compiles it to JavaScript, starts a local `127.0.0.1` server, opens a browser window, and streams events (`served`, `opened` / `open_failed`, `signal`, `closed`; pass `--format jsonl` for machine-readable lines). If neither stdin nor `--content` is provided, it emits an `error` event and exits.

The default reader uses Paper and follows the system dark mode preference. Custom `--app` layouts keep the light canvas unless they opt into the reader styles with a top-level `.sm-document` element.

To refresh the static shell styles, run `bun scripts/sync-paper.ts /path/to/smithers` against a checkout containing the pinned Paper revision. Review the generated CSS and follow the [SMT pin review](verify/smt/README.md#after-changing-a-pinned-function) when the shell changes.

A custom `--app` layout must export its component as the default. The component receives `{ mdx }`. Both a local alias and a re-export work. The server checks the compiled module before opening a window and reports a missing default export without executing the layout.

The server delivers a single JavaScript module for the layout. If Bun emits a stylesheet, the module applies it before rendering. Other files emitted by the build, such as local image assets, cause a startup error. Use a data URL or an absolute HTTPS URL for those assets.

By default the window title comes from the first nonblank document, reading stdin before files. Only a nonempty `#` heading at the start of a line outside a code fence counts. The closing fence must use the same marker, be at least as long as the opener and have only spaces or tabs after it. If the document has no such heading, the title is `smithers-webui`. Use `--title` to override it.

- **Key `render` flags:** `--content <path>`, `--app <layout.tsx>`, `--port <n>` (default `0`), `--host <addr>` (default `127.0.0.1`), `--no-open`, `--browser <chrome|edge|brave|firefox|default>`, `--window-size <WxH>` (default `1100x800`), `--title <text>`.
- **MDX component imports (`smithers-webui/ui`):** `Button` (`primary` | `secondary` | `ghost`), `Card`, `Badge` (`info` | `success` | `warn` | `error` | `neutral`). The typed components and MDX renderer share the same styles and respect the native `hidden` attribute. Buttons use a visible keyboard outline, respect reduced motion, and keep disabled states visually distinct.
- **Browser-to-agent signals (`smithers-webui/runtime`):** `signal(name, payload?)` posts user choices back into the `render` event stream. It returns a promise. Catch a rejected promise to handle payload serialization errors, failed requests or refused signals.
- **Server signal iterator** — After `await server.stop()`, `server.signals` delivers remaining buffered signals in order and ends. Concurrent readers share the queue. Each signal goes to one reader.
- **Library exports (`smithers-webui`):** `renderEvents`, `startServer`, `resolveBrowserCommand`, `compileMdx`, `extractTitle`, plus the pure security core the server is built from: `classifyRoute`, `parseIndex`, `authorize`, `livenessStep`, `createSignalQueue`, `escapeHtml`, `createToken`, `tokensEqual`, `isAllowedHost`, `isAllowedOrigin`, `displayHost`, `isValidBindHost`, `parseWindowSize`, `normalizeSignalName`, and `LIMITS`.

`render` ends with `closed` and a `reason`: `window` (the last window closed), `signal` (SIGINT or SIGTERM), or `timeout`. Every signal the server accepted is emitted before `closed`.

For library consumers, `closeAfterMs` starts when the server is ready. Aborting, timing out or closing the last connected window stops the listener even while the caller pauses between events. On resume, the stream delivers queued signals in order followed by one `closed` event.

### Local server diagnostics

Pass `onDiagnostic` to `startServer` or `renderEvents` to inspect a session in Bun. Omit it to disable diagnostics. The CLI, MCP and `RenderEvent` streams are unchanged. No extra endpoint, log file or exporter is installed.

```ts
import { startServer } from 'smithers-webui'

const server = await startServer({
  stdin: '# Plan', host: '127.0.0.1', port: 0,
  onDiagnostic: record => console.log(record),
})
try {
  await fetch(server.url + '/')
} finally {
  await server.stop()
}
```

Expect a `request` record for `shell` with status `200`, then a `stopped` summary with `requests: 1`. The callback receives these `ServerDiagnostic` records:

- `request` includes a per-server arrival ID, route kind, status, handler duration in milliseconds and a fixed failure reason when applicable. A successful WebSocket upgrade counts as `101`. Bun may reject oversized requests before the handler runs, so those responses are outside these counts.
- `socket` reports the action (`open` or `close`) and current live socket count. If the browser launched but no socket opened, look for a `live` request with `bad_token` or `bad_origin` and reload the page at its original URL.
- `stopped` counts requests, 4xx and 5xx responses, accepted signals and signals refused with `429` (`dropped`). If `peakQueued` reached `LIMITS.signalQueue` and drops occurred, drain signals more often and retry refused submissions.

Records exclude URLs, headers, tokens, content, signal names and payloads, and exception text. Keep the callback quick. It runs inline, returned promises are not awaited and callback errors are ignored. Startup errors still reject the original call.

## Security model

The server binds `127.0.0.1` by default and treats every other page in the user's browser as hostile. Full audit: [SAFETY.md](./SAFETY.md).

| Request | Must present | Otherwise |
| --- | --- | --- |
| Any route | A `Host` header that is `localhost`, an IP literal, or the bind host, on the bound port | `403 bad_host` |
| `POST /__signal__`, `GET /__live__` | The per-session token from the page, and no cross-site `Origin` | `403 bad_origin` or `403 bad_token` |
| `POST /__signal__` | A JSON body of at most 1 MiB | `400` or `413` |

A request path can select only the shell, three fixed modules, the layout, or `/__mdx__/<n>.js` for a compiled document. No path reaches the filesystem. MDX itself is trusted code: it is the agent's message and runs in the page.

## How `smithers-webui` fits in the Smithers stack

`smithers-webui` works standalone with any coding agent via its skill or `incur` MCP server, and serves as the lightweight human-in-the-loop presentation layer in the [Smithers ecosystem](https://smithers.sh):

| Package | Role | Connection to `smithers-webui` |
| --- | --- | --- |
| **[Smithers](https://smithers.sh)** ([`smithersai/smithers`](https://github.com/smithersai/smithers)) | Durable TypeScript and [VibeLang](https://vibelang.sh) workflow engine | Pairs with `smithers-webui` when an agent or workflow step needs an interactive browser view or approval picker (`signal()`) instead of terminal markdown. |
| **[`smithers-fusions`](https://github.com/smithersai/smithers-fusions)** | Local multi-model fusion CLI and durable coding loop | Companion `incur`-powered skill + CLI in the same Smithers tool layer; plans and review breakdowns produced by a fusion can be piped straight into `smithers-webui render`. |
| **[`zmux`](https://github.com/smithersai/zmux)** & **[`claude-p`](https://github.com/smithersai/claude-p)** | PTY multiplexer and headless Claude Code runner | Companion agent-runtime primitives for terminal and Claude execution. |
| **[`dangerouslyusebrowser`](https://github.com/smithersai/dangerouslyusebrowser)** | Native Chromium fork and `incur` MCP for autonomous browser automation | Deep Chromium control for agents operating web apps, whereas `smithers-webui` renders ephemeral React + MDX UIs from the agent to the human. |

## Verification, testing, safety audit & benchmarks

Every number below comes from one run of `scripts/gates.sh` in a 4-vCPU Linux container (Bun 1.4.5, Lean 4.35.0, Z3 4.8.12). Nothing is skipped and any failure fails the run.

| Gate | What it checks | Result |
| --- | --- | --- |
| Tests | Vitest under Bun: unit, server integration, CLI end to end | 345 passed, 0 failed, 0 skipped, in 24 files |
| Lean 4 | [verify/lean](./verify/lean/README.md): proofs about escaping, the token compare, the `Host` and `Origin` gate, routing, liveness, the signal queue, window sizes, and the composed session gate | 165 theorems in 10 modules, 0 `sorry`, 0 warnings, standard axioms only |
| SMT (Z3) | [verify/smt](./verify/smt/README.md): bit-precise claims, each with a vacuity check, tied to the source by hash pins | 54 proofs `unsat`, 42 vacuity checks `sat`, 25 source pins verified, 4 negative controls `sat` |
| Safety audit | [SAFETY.md](./SAFETY.md) registry versus `src/`, by `scripts/check-safety-audit.py` | 31 entries cover 31 sites (96 operations in 19 files), 0 drift: 13 `[FV]`, 3 `[FUZZ]`, 15 `[TEST]`, 0 `[ARG]` |
| Differential fuzz | [fuzz/differential.ts](./fuzz/README.md): TypeScript versus the Lean oracle | 1,302,004 vectors over 14 targets, 0 mismatches |
| Protocol fuzz | `fuzz/protocol.ts`: forged and malformed HTTP and WebSocket traffic against a live server | 60,014 requests, 0 failures (2,932 signals accepted, 1,374 authorized upgrades) |
| MDX fuzz | `fuzz/mdx.ts`: adversarial documents through compile, title, shell, and startup | 10,006 documents, 0 failures |
| Benchmarks | [bench/run.ts](./bench/README.md): interleaved rounds, parity-checked | 8 benchmarks, 61,290 parity checks, 0 mismatches |

The [waiter campaign](./fuzz/README.md#signal-waiters) extends the differential check beyond the recorded sample above. It checks which callers wake after each turn on two independent queues, including immediate registration on a nonempty queue, rearming after a drain and refused pushes at zero capacity.

The SMT suite fails closed: a changed pin, a changed pinned function, a stale proof file, or a missing solver each exit non-zero, and `scripts/gates.sh` confirms a mutated pin is rejected.

### Plan example byte budget

Run `bun --bun vitest run src/server.test.ts -t 'byte budget' --silent=false` after `bun install --frozen-lockfile`.
The test starts the local server with [the plan example](./examples/plan/App.tsx) and prints byte counts
for the HTML shell and five JavaScript modules. It counts each response body once and estimates gzip
by compressing each body separately. HTTP headers, React from esm.sh and Tailwind from cdn.tailwindcss.com
are excluded. The server minifies layout whitespace and preserves identifiers.

The layout has a 1,400-byte limit. All six bodies together have limits of 13,000 raw bytes and
4,800 gzip bytes. These limits apply only to the checked-in example.

### Benchmarks

Bun 1.4.4 on linux/x64, 4 CPUs, 10 interleaved rounds, nearest-rank percentiles.

| Benchmark | Samples | Median | p95 | p99 | IQR | Parity checks | Mismatches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `compile-mdx-small` | 200 | 1.59 ms | 3.12 ms | 3.54 ms | 501.54 µs | 200 | 0 |
| `compile-mdx-large` | 20 | 160.80 ms | 172.53 ms | 175.49 ms | 17.50 ms | 20 | 0 |
| `shell-render` | 200 | 81.91 µs | 130.43 µs | 145.03 µs | 20.67 µs | 20,000 | 0 |
| `route-authorize` | 200 | 25.11 µs | 33.80 µs | 43.41 µs | 5.26 µs | 40,000 | 0 |
| `server-startup-cold` | 50 | 2.97 ms | 5.65 ms | 6.46 ms | 1.43 ms | 50 | 0 |
| `http-get-shell-warm` | 500 | 71.39 µs | 108.55 µs | 135.74 µs | 20.56 µs | 500 | 0 |
| `signal-roundtrip` | 500 | 91.86 µs | 141.40 µs | 192.44 µs | 31.71 µs | 500 | 0 |
| `cli-cold-start` | 20 | 135.99 ms | 144.71 ms | 147.95 ms | 10.37 ms | 20 | 0 |

Each timing is per operation. One `route-authorize` operation is the full request gate over a 32-request corpus. A benchmark reports no time unless every sample's output matched its independently computed expectation.

### Bugs found and fixed by this work

The first ten were observed against the previous code in a container before the fix; the last three follow from its source. Each has a regression test or a gate.

| Bug | Found by | Fix |
| --- | --- | --- |
| Any web page could forge `signal('approve')`: `POST /__signal__` needed no credential | Audit | Session token, `Origin` check, `Host` check |
| Any web page could end the session by opening and closing `/__live__` | Audit | Same gate on the WebSocket handshake |
| DNS rebinding could read the rendered content | Audit | `Host` allowlist on every route |
| The approval UI could be framed by another site | Audit | `frame-ancestors 'none'`, `X-Frame-Options: DENY` |
| A signal that arrived while the consumer was handling an earlier event was dropped if the session ended in that window | Audit | Queue drained before `closed` |
| Malformed JSON on `/__signal__` answered `500`; signal names and the queue were unbounded | Audit | `400`, 1 MiB body cap, 256-unit name cap, 1024-entry queue |
| `extractTitle` backtracked quadratically on a long run of spaces, and took a title from the line after an empty `#` | Audit | Linear single-pass scan |
| MDX declaring a name in two blocks compiled to a module the browser refused, leaving a blank window | MDX fuzz | Compiled output is parsed at startup |
| `--host ::1` printed an unparseable URL; `--window-size` and `--host` reached the browser command line unvalidated | Audit | `displayHost`, `parseWindowSize`, `isValidBindHost` |
| The Bun integration tests were skipped by `bun run test:run` (Vitest ran under Node) | Baseline run | Tests run with `bun --bun`; the gate fails on any skip |
| SIGINT and SIGTERM killed the process without a `closed` event | Audit | Abort signal wired to both; `closed` with `reason: "signal"` |
| A consumer that stopped iterating `renderEvents` left the server listening | Independent review | `finally` stops the server and releases the timer and abort listener |
| A `#` line inside a fenced code block became the window title | Independent review | `extractTitle` skips fenced blocks |

## Development

Requires Bun `>= 1.3.0` (and Node `>= 22` for `npx` / release scripts).

```sh
bun install
bun run check:types   # tsc --noEmit
bun run test:run      # vitest run, under Bun
bun run example:plan  # render plan.mdx with its interactive App.tsx layout
```

In the example window, select **Reject** or **Approve**. The status appears below the buttons so a longer message can wrap without moving either choice. Both buttons pause while the decision is sent. After the CLI prints a `signal` event named `reject` or `approve`, the buttons stay disabled. If delivery fails, keyboard focus returns to the attempted action without scrolling the page, unless you moved focus elsewhere. Close the window to stop the server.

Verification needs `python3`, `z3`, and Lean 4 (`elan`) as well:

```sh
bun run check:safety  # SAFETY.md zero-drift audit
bun run verify:smt    # pinned SMT suite
bun run verify:lean   # Lean proofs, oracle, axiom audit
bun run fuzz          # differential, protocol, and MDX fuzzers
bun run bench         # benchmarks with the parity gate
bun run gates         # all of the above, plus types and tests
```

## Some notes

Very early. Expect bugs. Bun `>= 1.3.0` required (see `bin.mjs` and `package.json`).

See [SKILL.md](./SKILL.md) for the full agent contract — what to put in MDX, what `nohup` is for, how to use `signal()` to ask the user to make a choice.

## Acknowledgements

- [incur](https://github.com/wevm/incur) — the CLI framework. Most of the polish (MCP, skill discovery, TOON output, streaming, `--llms`) comes free.
- [@mdx-js/mdx](https://github.com/mdx-js/mdx) and [remark-gfm](https://github.com/remarkjs/remark-gfm) — the MDX compiler and the table support.
- [Tailwind CSS](https://tailwindcss.com) — utility-first styling, loaded from CDN with the typography plugin.
- [shadcn/ui](https://ui.shadcn.com) — the design vocabulary the shipped components borrow from.
- [webui-dev/webui](https://github.com/webui-dev/webui) — the inspiration for "browser-as-GUI". We use Chrome `--app=` mode today; may bind the C library directly later.

## License

MIT

## Tested behavior

To move a session to a new window, open the replacement before closing the last connected window. Once the last window disconnects, the session stays marked closed even if another window connects. A disconnect before the first connection has no effect.

The [window lifecycle tests](src/liveness.test.ts) check every sequence of up to 12 opens and closes. They also compare two handoffs involving 256 windows. Only the handoff with an overlapping connection keeps the session open.

Run the linked tests from the repository root after installing dependencies.

```sh
bun --bun vitest run --maxWorkers=1 src/formatting.test.ts src/liveness.test.ts src/authoring.property.test.ts
```

If you change a linked test, update this page in the same change. [How Smithers checks the links](https://github.com/smithersai/action/blob/2c1ef951d3fdb397325333f7c3a26429e5a315af/docs/impact.md)
