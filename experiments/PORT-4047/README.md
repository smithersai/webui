# PORT-4047: a plan that stays open while the agent revises it

**Decision: EXPERIMENT with the review features. STAY on React and MDX as the renderer.**

`smithers-webui render` shows a document once. The person reading it is usually deciding whether an agent may go ahead, and that takes more than one round. Today each new version opens a new window. Nothing shows what changed, an approval does not say which version it was for, and the page is blank without internet access.

In this experiment the same window updates in place. It marks what changed, keeps half-written notes, and refuses an approval meant for an older version.

Nothing outside this folder changes.

## Try it

From the repository root, after `bun install`:

```sh
cd experiments/PORT-4047
bun install
bun cli.ts open < demo/plan-1.mdx                                # prints a session file, opens a window
bun cli.ts revise --session <session file> < demo/plan-2.mdx     # run in a second terminal
```

`open` prints one JSON event per line. `note` and `signal` events carry the revision. `signal` also carries the SHA-256 of the exact source approved and how many changes the reader had not viewed.

Add `--renderer hybrid` to `open` for the alternative renderer.

## What was compared

| Name | What it is |
| --- | --- |
| Original | The unmodified code in `src/`. A new version is a new server and a new window. |
| React | The current stack, improved: React served locally, Tailwind run ahead of time, and only edited blocks recompiled. |
| Hybrid | A different design: the server sends HTML from Bun's native Markdown parser and loads React only for blocks that need it. |

React and hybrid share the block matching, the review layer, and the server, so they differ only in how a block is drawn.

## What the reader gets

`bench/check.ts` drives all three in Chromium. All 45 results came out as listed.

| | Original | React | Hybrid |
| --- | --- | --- | --- |
| Plan readable with no internet | no, blank page | yes | yes |
| Text such as `p95 <200ms` | no window opens | shown as written | shown as written |
| Reloading the page | ends the session | session continues | session continues |
| New version | new window, no marks | 5 changes marked, 11 blocks left alone | same |
| Half-written note, focus, component state | not available across versions | kept | kept |
| Approval of the old version | reaches the agent as a plain approval | refused, and both sides are told | same |

The original's approval was recorded with the command from `SKILL.md`, which sends every version to the same log file. After version 2 was sent, a click in the version 1 window logged this, with nothing to tell the versions apart:

```json
{"type":"chunk","data":{"event":"signal","name":"approve","payload":{"start":"phase-1"}}}
```

## Speed

Milliseconds, median (95th percentile). Chromium 159, Bun 1.4.5, 4 shared CPUs, no GPU. Arms were interleaved, 15 rounds (5 at 512 KB), 3 edits a round.

| | Original | React | Hybrid |
| --- | ---: | ---: | ---: |
| Command to readable, 2 KB | 294 (330) | 232 (262) | 189 (213) |
| Open to readable, 2 KB | 146 (169) | 128 (143) | 93 (103) |
| Open to readable, 64 KB | 363 (455) | 423 (501) | 256 (296) |
| Open to readable, 512 KB | 2161 (2287) | 3015 (3104) | 1197 (1307) |
| One-line edit to visible, 2 KB | 148 (164) | 16 (27) | 15 (16) |
| One-line edit to visible, 64 KB | 368 (459) | 20 (35) | 17 (26) |
| One-line edit to visible, 512 KB | 2134 (2467) | 115 (226) | 59 (162) |

The original's times are a best case. Its CDN files came from memory with no network delay, and `@tailwindcss/browser` stood in for the Tailwind CDN script. With a modelled 50 ms per CDN reply, command to readable rose to 387 ms. The original's edit time leaves out starting a browser window.

React opens large documents more slowly than the original: 60 ms at 64 KB and 850 ms at 512 KB.

## Why not switch the renderer

Once React recompiles only the edited block, the two renderers show an edit equally fast up to 64 KB. Hybrid starts 43 ms sooner on a 2 KB plan, which a reader is unlikely to notice. It is clearly faster at opening documents of 64 KB and more, but the example plans here are under 2 KB.

## What would change the decision

The 100 ms limit was set after a short trial run and before the final one. The others were written afterwards.

- **Switch to hybrid** if the median document people send is 64 KB or larger, or if command to readable on a 2 KB plan improves by 100 ms or more.
- **Drop the review features** if, in a test with at least 12 people, finding every change in version 2 does not take at most half the time it takes with two windows.
- **Drop them** if any approval of an older version is ever reported as an approval of the current one.

## Checks

```sh
bun --bun vitest run --root experiments/PORT-4047        # 61 tests, from the repository root
bunx tsc -p experiments/PORT-4047
bun experiments/PORT-4047/bench/check.ts                 # needs Playwright and Chromium
bun experiments/PORT-4047/bench/run.ts --rounds 15
```

Playwright is not a dependency. If it is installed elsewhere, set `PLAYWRIGHT_FROM` to a path it can be resolved from.

Hybrid output is compared with the reference MDX compiler and React on 12 documents and 300 generated ones. The splitter is checked against the reference parser on 400 more. Removing the version check, the scroll correction, or the reuse of unchanged React blocks each makes `check.ts` fail.

## Not measured

- Whether people review faster or miss fewer changes. No one but the author has used it.
- Safari and Firefox, screen readers, and real CDN times. `axe` found no violations in any of the three.
- Agents following the two-command flow. `SKILL.md` is unchanged.

## Limits

- A session lives in memory. If the process stops, the page stays readable but cannot send answers.
- After a reload, changes keep their marks but lose "Previous version".
- `--app` layouts are not supported.
- An edit to exported code in the document redraws every block that uses JSX.
- A document with footnotes is drawn whole by React.
- A click within 0.7 seconds of an update is not sent, and the page says so.
