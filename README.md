# smithers-webui

A skill + CLI that lets agents render **React + MDX in a browser window** — for plans, diffs, decisions, dashboards, anywhere markdown-in-terminal goes lossy.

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

### Install the agent skill (Claude Code, Codex, etc. — auto-detected)

```sh
npx smithers-webui skills add
```

This copies `SKILL.md` into each detected agent's skills directory (e.g. `~/.claude/skills/smithers-webui/SKILL.md`). The agent will reach for the skill the next time you ask it to render a plan, diff, decision gate, dashboard, etc.

For project-scoped install (current directory only):

```sh
npx smithers-webui skills add --no-global
```

### Install globally for faster startup

```sh
npm i -g smithers-webui
```

After this `smithers-webui` is on `PATH`, so the agent invokes it directly instead of paying the `npx` startup tax on every render.

### Register as an MCP server instead

```sh
npx smithers-webui mcp add
```

Registers the CLI as an MCP server for Claude Code, Cursor, Amp. The `render` command becomes a callable tool with MDX content as a parameter.

## CLI & exports

`smithers-webui render` reads MDX from piped stdin (preferred) or `--content <path>` (repeatable), bundles it with React 19 and Tailwind CSS, starts a local `127.0.0.1` server, opens a browser window, and streams events (`served`, `opened` / `open_failed`, `signal`, `closed`; pass `--format jsonl` for machine-readable lines). If neither stdin nor `--content` is provided, it emits an `error` event and exits.

- **Key `render` flags:** `--content <path>`, `--app <layout.tsx>`, `--port <n>` (default `0`), `--host <addr>` (default `127.0.0.1`), `--no-open`, `--browser <chrome|edge|brave|firefox|default>`, `--window-size <WxH>` (default `1100x800`), `--title <text>`.
- **MDX component imports (`smithers-webui/ui`):** `Button` (`primary` | `secondary` | `ghost`), `Card`, `Badge` (`info` | `success` | `warn` | `error` | `neutral`).
- **Browser-to-agent signals (`smithers-webui/runtime`):** `signal(name, payload?)` posts user choices back into the `render` event stream.
- **Library exports (`smithers-webui`):** `renderEvents`, `startServer`, `resolveBrowserCommand`, `compileMdx`, `extractTitle`.

## How `smithers-webui` fits in the Smithers stack

`smithers-webui` works standalone with any coding agent via its skill or `incur` MCP server, and serves as the lightweight human-in-the-loop presentation layer in the [Smithers ecosystem](https://smithers.sh):

| Package | Role | Connection to `smithers-webui` |
| --- | --- | --- |
| **[Smithers](https://smithers.sh)** ([`smithersai/smithers`](https://github.com/smithersai/smithers)) | Durable TypeScript and [VibeLang](https://vibelang.sh) workflow engine | Pairs with `smithers-webui` when an agent or workflow step needs an interactive browser view or approval picker (`signal()`) instead of terminal markdown. |
| **[`smithers-fusions`](https://github.com/smithersai/smithers-fusions)** | Local multi-model fusion CLI and durable coding loop | Companion `incur`-powered skill + CLI in the same Smithers tool layer; plans and review breakdowns produced by a fusion can be piped straight into `smithers-webui render`. |
| **[`zmux`](https://github.com/smithersai/zmux)** & **[`claude-p`](https://github.com/smithersai/claude-p)** | PTY multiplexer and headless Claude Code runner | Companion agent-runtime primitives for terminal and Claude execution. |
| **[`dangerouslyusebrowser`](https://github.com/smithersai/dangerouslyusebrowser)** | Native Chromium fork and `incur` MCP for autonomous browser automation | Deep Chromium control for agents operating web apps, whereas `smithers-webui` renders ephemeral React + MDX UIs from the agent to the human. |

## Development

Requires Bun `>= 1.3.0` (and Node `>= 22` for `npx` / release scripts).

```sh
bun install
bun run check:types   # tsc --noEmit
bun run test:run      # vitest run
bun run example:plan  # render examples/plan/plan.mdx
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
