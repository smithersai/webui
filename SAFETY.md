# Safety audit

`smithers-webui` runs a local HTTP server that shows agent-written MDX to a human and relays the human's clicks back to the agent. This file audits every place in `src/` where untrusted input, process authority, or emitted code is handled. `scripts/check-safety-audit.py` fails CI when the code and this file disagree.

```sh
python3 scripts/check-safety-audit.py             # zero-drift check
python3 scripts/check-safety-audit.py --stats     # coverage and tier counts
python3 scripts/check-safety-audit.py --self-test # the linter's own regression tests
```

## Trust model

```
 agent (trusted: wrote the MDX, chose the flags)
   │ stdin / --content / --app / flags
   ▼
 smithers-webui process ── spawn(argv, no shell) ──▶ browser
   │ Bun.serve on 127.0.0.1:<port>                     │
   ▼                                                   ▼
 HTTP + WebSocket  ◀──────────── page (trusted: runs the agent's MDX)
   ▲
   │ untrusted: every other web page in the user's browser,
   │            DNS-rebinding hosts, other hosts on the network
```

| Party | Trust | Why |
| --- | --- | --- |
| The invoking agent | Trusted | It has this process's authority already. MDX is code by design; the agent is its author. |
| The rendered page | Trusted | It runs the agent's MDX. It holds the session token. |
| Other web pages in the same browser | Untrusted | They can send requests to `127.0.0.1` and open WebSockets to it. |
| Hosts reached through DNS rebinding | Untrusted | The browser sends the attacker's domain as `Host`. |
| Other machines | Untrusted | Reachable only when the operator binds a non-loopback host. |

The optional `onDiagnostic` callback runs in the trusted caller's process. It sees fixed labels, counts and timings. It has no access through the record to the request, response, exception, signal object or session token. See the [diagnostic tests](src/diagnostics.test.ts) for redaction and failure handling.

## Threats and defenses

| Threat | Defense | Where | Strongest evidence |
| --- | --- | --- | --- |
| A foreign page forges `signal('approve')` (CSRF) | `/__signal__` needs the session token in `x-smithers-token` and, when `Origin` is present, the page's own origin | `authorize`, `tokensEqual`, `isAllowedOrigin` | Lean `Session.signal_requires_session`, `Session.csrf_refused` |
| A foreign page opens then closes `/__live__` to end the session | `/__live__` needs the same token and origin | `authorize` | Lean `Session.live_requires_session` |
| DNS rebinding reads the shell and its token | Every route refuses a `Host` that is not `localhost`, an IP literal, or the bind host, on the bound port | `isAllowedHost` | Lean `Host.dns_rebinding_rejected` |
| A foreign page frames the approval UI (clickjacking) | `frame-ancestors 'none'`, `X-Frame-Options: DENY` | `respond` | test `serves the shell with the title, the token, and hardening headers` |
| A foreign page loads a module as a script or reads it cross-origin | `Cross-Origin-Resource-Policy: same-origin`, `nosniff`, no CORS headers | `respond` | `fuzz/protocol.ts` |
| A hostile title injects markup into the shell (XSS) | `escapeHtml` on both interpolated values | `renderShell` | Lean `Escape.escape_safe` |
| A request path reads a file (traversal) | Closed route set; the only variable part is a canonical index of at most six digits | `classifyRoute` | Lean `Route.served_paths` |
| An oversized or malformed signal exhausts memory or crashes the server | 1 MiB body cap, 256-unit name cap, 1024-entry queue, 400 on bad JSON | `receiveSignal`, `createSignalQueue` | Lean `SignalQueue.bounded`, SMT `signal_body_size_gate` |
| A flag injects a shell command or a second browser flag | `spawn` with an argv array; host and window size validated | `resolveBrowserCommand`, `isValidBindHost` | Lean `WindowSize.parseWindowSize_alphabet` |
| A crafted heading stalls startup (ReDoS) | Linear scan, no backtracking pattern | `extractTitle` | `fuzz/mdx.ts` |
| A click is lost when the window closes at the same moment | The queue is drained before `closed` is emitted | `renderEvents` | Lean `SignalQueue.drain_delivers_all` |
| The page reports an approval the server refused | The page-side `signal()` rejects on any non-2xx answer | `renderClient` | test `rejects the signal promise when the server does not accept it` |
| A consumer that stops reading leaves the port open | A shared shutdown routine stops the server on session end or iterator return | `renderEvents` | test `stops the server when the consumer returns early` |

## Evidence tiers

Each registry entry carries the strongest tier that applies. The linter requires the matching reference and resolves it on disk.

| Tier | Meaning | Required reference |
| --- | --- | --- |
| `[FV]` | A machine-checked proof about a model of the function, kept in step with the code by the differential fuzzer or a source pin | `lean:<theorem>` or `smt:<proof>` |
| `[FUZZ]` | A seeded fuzz target exercises the site with adversarial input | `fuzz:<file>` |
| `[TEST]` | A named unit or integration test covers the site | `test:<file>#<title>` |
| `[ARG]` | A written argument only | none |

## Registry

One row per function in `src/` that contains at least one audited operation. The signature is the exact count of each operation kind; the linter recomputes it from the source.

<!-- SAFETY_AUDIT_REGISTRY_START -->
| Site | Signature | Tier | Evidence | Argument |
| --- | --- | --- | --- | --- |
| `src/bin.ts::readStdinIfPiped` | `input:stdin:4` | [TEST] | `test:src/cli.test.ts#renders piped MDX, relays a signal, and closes cleanly on SIGTERM`<br>`test:src/cli.test.ts#emits an error event when no MDX is provided` | Stdin is the caller's own MDX. It is read only when stdin is not a TTY and not the `--mcp` protocol stream, to EOF, as text, and an empty read falls back to `--content`. The text is compiled, never executed in this process. |
| `src/bin.ts::run` | `input:cli:8, input:stdin:3, proc:signal:4` | [TEST] | `test:src/cli.test.ts#renders piped MDX, relays a signal, and closes cleanly on SIGTERM`<br>`test:src/cli.test.ts#stops the page and exits when the client disconnects`<br>`test:src/cli.test.ts#exits when the client disconnects before the page is served`<br>`test:src/cli.test.ts#lets SIGTERM end the server during a render that follows a failed one`<br>`test:src/server.test.ts#rejects a host with shell metacharacters`<br>`test:src/browser.test.ts#falls back to 1100x800 when the size is malformed` | Flags come from the invoking agent, which already has this process's authority. `host` passes `isValidBindHost`, `windowSize` passes `parseWindowSize`, `browser` is a closed enum, and `port` is coerced to a number. The SIGINT and SIGTERM handlers only abort the stream and are removed when it ends. Under `--mcp` they are not installed, so both signals end the process; `run` reads no stdin there, and only watches for it to close, which stops the server. |
| `src/browser.ts::resolveBrowserCommand` | `emit:interpolation:3` | [FV] | `lean:WebuiVerify.WindowSize.parseWindowSize_alphabet`<br>`lean:WebuiVerify.WindowSize.parseWindowSize_range`<br>`smt:window_edge_is_within_limits`<br>`test:src/browser.test.ts#never emits more than three arguments for a chromium browser` | The result is an argv array passed to `spawn` with no shell. `--window-size=W,H` is built from two parsed integers in 100..16384, so it holds digits and one comma. `--app=URL` is built from a validated bind host and a numeric port. |
| `src/bundle.ts::assertModule` | `code:transpile:1, emit:interpolation:1` | [FUZZ] | `fuzz:fuzz/mdx.ts`<br>`test:src/bundle.test.ts#rejects MDX whose blocks declare the same name twice` | `Bun.Transpiler` parses the compiled module and never runs it. The interpolated text is the parser's message inside an `Error` returned to the caller; it is not served. |
| `src/bundle.ts::buildApp` | `code:bundle:1, code:transpile:1, emit:interpolation:8` | [TEST] | `test:src/server.test.ts#bundles and serves an app layout`<br>`test:src/server.test.ts#rejects a named-only layout and names the file, its exports, and the fix`<br>`test:src/server.test.ts#does not execute the layout`<br>`test:src/server.test.ts#applies bundled CSS from the layout module`<br>`test:src/server.test.ts#rejects unserved asset outputs even alongside bundled CSS` | The caller picks the entry path with `--app`. Bun bundles the layout and scans the JavaScript entry for a default export without executing it. The browser module assigns JSON-encoded CSS to a style element through textContent. Unsupported outputs fail before serving. Diagnostics go to the caller. |
| `src/bundle.ts::compileMdx` | `code:mdx-compile:1` | [FUZZ] | `fuzz:fuzz/mdx.ts`<br>`test:src/bundle.test.ts#rejects unbalanced JSX and unterminated expressions` | MDX is code by design: its author is the agent that invoked the CLI. The compiler turns it into a module string. This process never evaluates that string; it runs only in the browser page the same agent asked for. |
| `src/bundle.ts::extractTitle` | `parse:regex:1` | [FUZZ] | `fuzz:fuzz/mdx.ts`<br>`test:src/bundle.test.ts#stays linear on a heading with a very long whitespace run` | The only pattern is `\\s` tested against a single character, so it cannot backtrack. The scan visits each character of the source once. |
| `src/render.ts::renderEvents` | `code:dynamic-import:1, proc:spawn:2, time:timer:1` | [TEST] | `test:src/render.test.ts#reports open_failed when the browser binary cannot be spawned`<br>`test:src/render.test.ts#closes with reason signal when aborted`<br>`test:src/render.test.ts#yields every accepted signal before closed, even when the close already fired`<br>`test:src/render.test.ts#stops the server when the consumer returns early`<br>`test:src/render.test.ts#ends promptly on abort even while signals keep arriving`<br>`lean:WebuiVerify.SignalQueue.drain_delivers_all` | The browser is spawned from the argv array `resolveBrowserCommand` returns, with no shell, output ignored, and the child unreferenced. The dynamic import names a constant module. The first end condition initiates shutdown even if the consumer is paused. The queue is drained before `closed`, and the end reason is recorded independently of the signal race. |
| `src/render.ts::renderEvents.shutdown` | `net:server-stop:1` | [TEST] | `test:src/render.test.ts#stops listening on $end while paused at $pause, then delivers the backlog once`<br>`test:src/render.test.ts#stops the server when the consumer returns early`<br>`test:src/render.test.ts#removes its abort listener when the stream ends for another reason` | End callbacks and iterator cleanup share one stop promise. Shutdown clears the timer and abort listener before closing the server. |
| `src/runtime/ui/Badge.tsx::Badge` | `emit:interpolation:3` | [TEST] | `test:src/runtime/ui/index.test.ts#escapes children and attribute values`<br>`test:src/runtime/ui/index.test.ts#matches the browser-side module served at /__sw_ui__.js for every variant` | The class string joins a fixed variant table entry with the caller's `className` prop. It is passed to React as an attribute value, which React escapes; no HTML is concatenated. |
| `src/runtime/ui/Button.tsx::Button` | `emit:interpolation:3` | [TEST] | `test:src/runtime/ui/index.test.ts#escapes children and attribute values`<br>`test:src/runtime/ui/index.test.ts#matches the browser-side module served at /__sw_ui__.js for every variant` | The class string joins fixed base and variant classes with the caller's `className` prop. It is passed to React as an attribute value, which React escapes; no HTML is concatenated. |
| `src/runtime/ui/Card.tsx::Card` | `emit:interpolation:2` | [TEST] | `test:src/runtime/ui/index.test.ts#escapes children and attribute values`<br>`test:src/runtime/ui/index.test.ts#matches the browser-side module served at /__sw_ui__.js for every variant` | The class string joins fixed classes with the caller's `className` prop. It is passed to React as an attribute value, which React escapes; no HTML is concatenated. |
| `src/security.ts::createToken` | `crypto:random:1` | [TEST] | `test:src/security.test.ts#creates a lowercase hex token of twice tokenBytes characters`<br>`test:src/security.test.ts#creates a different token each call` | The token is 32 bytes from the platform CSPRNG (`crypto.getRandomValues`), 256 bits of entropy, hex-encoded so it needs no escaping in HTML, a header, or a query string. |
| `src/security.ts::displayHost` | `emit:interpolation:1` | [FV] | `lean:WebuiVerify.Host.displayHost_never_wildcard`<br>`lean:WebuiVerify.Host.displayHost_v6`<br>`fuzz:fuzz/differential.ts`<br>`test:src/security.test.ts#yields a URL that parses for every bind host form` | The interpolation wraps an IPv6 literal in brackets. The result is never a wildcard address, and the input already passed `isValidBindHost`. |
| `src/security.ts::escapeHtml` | `parse:regex:1` | [FV] | `lean:WebuiVerify.Escape.escape_safe`<br>`lean:WebuiVerify.Escape.escape_injective`<br>`smt:escape_html_emits_no_markup_unit`<br>`smt:escape_html_is_prefix_free`<br>`fuzz:fuzz/differential.ts` | The pattern is one character class with no quantifier, so it is linear. The output contains none of `<`, `>`, `"`, `'`, and escaping is injective. |
| `src/security.ts::isAllowedHost` | `emit:interpolation:1` | [FV] | `lean:WebuiVerify.Host.dns_rebinding_rejected`<br>`lean:WebuiVerify.Host.isAllowedHost_port`<br>`smt:allowed_host_gate`<br>`smt:rebind_safe_name_has_no_dns_label`<br>`fuzz:fuzz/differential.ts`<br>`fuzz:fuzz/protocol.ts` | The interpolation builds `:<port>` from a number. A header is accepted only when it ends in that suffix and its name is `localhost`, an IP literal, or the bind host; an attacker's DNS name is refused. |
| `src/security.ts::isAllowedOrigin` | `emit:interpolation:1` | [FV] | `lean:WebuiVerify.Host.isAllowedOrigin_same_origin`<br>`lean:WebuiVerify.Host.isAllowedOrigin_cross_site`<br>`smt:allowed_origin_scheme_is_exact`<br>`fuzz:fuzz/differential.ts` | The interpolation builds the one origin that is accepted: `http://` plus the request's own `Host`. Any other present `Origin` is refused. |
| `src/security.ts::isValidBindHost` | `parse:regex:1` | [TEST] | `test:src/security.test.ts#rejects hosts with shell or URL metacharacters` | The pattern is one anchored character class with a bounded repeat, so it is linear. It admits only letters, digits, `.`, `:`, `_`, `-`, which neither `cmd.exe` nor a URL parser treats as syntax. |
| `src/server.ts::respond` | `net:response:1` | [TEST] | `test:src/server.test.ts#serves the shell with the title, the token, and hardening headers`<br>`fuzz:fuzz/protocol.ts` | Every handler response is built here, so each carries `nosniff`, `Cross-Origin-Resource-Policy: same-origin`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, and `no-store`. No CORS header is ever set. |
| `src/server.ts::startServer` | `emit:interpolation:3, fs:path:1, fs:read:1, net:listen:1` | [FV] | `lean:WebuiVerify.Route.served_paths`<br>`test:src/server.test.ts#rejects a host with shell metacharacters`<br>`test:src/server.test.ts#reports a loopback URL for a wildcard bind`<br>`test:src/server.test.ts#rejects a missing content file` | Files are read once, before the socket is bound, from paths the caller passed. No request can cause a read: every servable path is one of seven constants or a bounded module index. The bind host is validated and defaults to `127.0.0.1`. |
| `src/server.ts::startServer.handle` | `input:header:3, input:query:1, net:ws-upgrade:1, parse:url:1` | [FV] | `lean:WebuiVerify.Session.signal_requires_session`<br>`lean:WebuiVerify.Session.live_requires_session`<br>`lean:WebuiVerify.Session.any_route_requires_host`<br>`lean:WebuiVerify.Route.served_paths`<br>`smt:signal_end_to_end_gate`<br>`fuzz:fuzz/protocol.ts` | `Host` is checked before anything else. The path selects from a closed route set. `signal` and `live` also need a same-origin `Origin` and the session token, compared without an early exit. The token is read from a header for POST and from `?t=` for the WebSocket handshake. |
| `src/server.ts::startServer.onSocket` | `state:liveness:1` | [FV] | `lean:WebuiVerify.Liveness.inv_reachable`<br>`lean:WebuiVerify.Liveness.closed_fires`<br>`lean:WebuiVerify.Liveness.last_window_closes`<br>`smt:liveness_closes_only_when_last_socket_leaves`<br>`fuzz:fuzz/differential.ts` | The only writer of the liveness state. `closed` latches only on a close event after a window connected and none remains; only authorized sockets reach this function. |
| `src/server.ts::startServer.receiveSignal` | `input:body:1, input:header:1, parse:json:1` | [FV] | `smt:signal_body_size_gate`<br>`smt:signal_name_length_bound`<br>`lean:WebuiVerify.SignalQueue.bounded`<br>`test:src/server.test.ts#answers 400 for malformed JSON and stays up`<br>`test:src/server.test.ts#refuses a body over the limit`<br>`fuzz:fuzz/protocol.ts` | Runs only after the gate. The body is capped at 1 MiB twice (declared length, then bytes read) on top of `maxRequestBodySize`. `JSON.parse` yields plain data; a `__proto__` key becomes an own property. The name is truncated to 256 units and the payload is relayed as data, never evaluated. A full queue answers 429. |
| `src/server.ts::startServer.stop` | `net:server-stop:1` | [TEST] | `test:src/server.test.ts#stops listening after stop()` | Closes the listener and every open connection, then resolves. After it returns the port no longer accepts connections. |
| `src/shell.ts::<module>` | `emit:interpolation:1` | [TEST] | `test:src/runtime/ui/index.test.ts#matches the browser-side module served at /__sw_ui__.js for every variant`<br>`test:src/shell.test.ts#is valid JavaScript` | The served module includes a JSON serialization of fixed class strings from `src/runtime/ui/styles.ts`. No user data enters this table. |
| `src/shell.ts::renderClient` | `browser:fetch:1, browser:global:1, browser:websocket:1, emit:interpolation:9` | [TEST] | `test:src/shell.test.ts#is valid JavaScript`<br>`test:src/shell.test.ts#sends the session token on the signal POST and the liveness socket`<br>`lean:WebuiVerify.Route.mdxRoute_complete` | The interpolated values are loop indices below `mdxCount` and two fixed branches on `hasApp`: no request or content text reaches this module. The browser `fetch` and `WebSocket` target the page's own origin and carry the token read from the shell's meta tag. |
| `src/shell.ts::renderShell` | `emit:interpolation:3, emit:script-tag:3` | [FV] | `lean:WebuiVerify.Escape.escape_no_lt`<br>`lean:WebuiVerify.Escape.escape_no_quote`<br>`smt:escape_html_emits_no_markup_unit`<br>`test:src/shell.test.ts#escapes a hostile title so it cannot leave the <title> element`<br>`fuzz:fuzz/mdx.ts` | The title and token pass through `escapeHtml`. The import map is a constant serialized with `JSON.stringify`. The style block contains literal CSS generated from pinned Paper tokens and local reader rules. The three script tags are fixed. A title cannot close its element and the token cannot leave its attribute. |
| `src/signals.ts::createSignalQueue.drain` | `state:queue:1` | [FV] | `lean:WebuiVerify.SignalQueue.drain_delivers_all`<br>`smt:queue_drain_empties_and_delivers_all`<br>`fuzz:fuzz/differential.ts` | Removes every buffered signal in arrival order and leaves the buffer empty: nothing accepted is lost or duplicated. |
| `src/signals.ts::createSignalQueue.push` | `state:queue:1` | [FV] | `lean:WebuiVerify.SignalQueue.bounded`<br>`lean:WebuiVerify.SignalQueue.push_refused`<br>`smt:queue_length_stays_within_capacity`<br>`smt:queue_refuses_only_when_full`<br>`fuzz:fuzz/differential.ts` | Appends only while the buffer is below capacity, so memory is bounded by 1024 signals of at most 1 MiB each. A refused push changes nothing but the refusal counter. |
| `src/signals.ts::createSignalQueue.shift` | `state:queue:1` | [FV] | `lean:WebuiVerify.SignalQueue.no_loss`<br>`smt:queue_loses_no_accepted_signal`<br>`fuzz:fuzz/differential.ts` | Removes the oldest signal or returns `undefined` on an empty buffer. FIFO order is preserved across any interleaving of operations. |
| `src/signals.ts::createSignalQueue.wait` | `state:queue:1` | [TEST] | `test:src/signals.test.ts#wait wakes every waiter on the next push`<br>`test:src/signals.test.ts#wait resolves immediately when non-empty` | Registers a resolver that the next accepted push calls exactly once. The waiter list is swapped out before resolvers run, so a resolver that waits again is not dropped. |
<!-- SAFETY_AUDIT_REGISTRY_END -->

## Operation kinds

| Kind | Meaning |
| --- | --- |
| `net:listen`, `net:response`, `net:ws-upgrade`, `net:server-stop` | Socket lifecycle and every response the server builds |
| `input:header`, `input:query`, `input:body`, `input:stdin`, `input:cli` | Reads of request headers, query parameters, request bodies, stdin, and CLI flags |
| `parse:json`, `parse:url`, `parse:regex` | Parsers run on input, and every regular expression literal |
| `fs:read`, `fs:path` | File reads and path resolution |
| `proc:spawn`, `proc:signal` | Child processes and OS signal handlers |
| `code:mdx-compile`, `code:bundle`, `code:transpile`, `code:dynamic-import`, `code:eval` | Anything that compiles, loads, or could evaluate code |
| `crypto:random`, `time:timer` | Randomness and timers |
| `state:queue`, `state:liveness` | Mutations of the two pieces of shared server state |
| `emit:interpolation`, `emit:script-tag` | Values spliced into emitted text, and script tags in emitted HTML |
| `browser:fetch`, `browser:websocket`, `browser:global`, `browser:html-sink`, `browser:eval` | Operations inside the JavaScript the server sends to the page |

## Known limits

- **MDX is trusted code.** Anyone who can choose the MDX can run JavaScript in the rendered page, call `signal()`, and load remote resources. The server sets no script or connect CSP, because MDX and layouts legitimately import from the network.
- **The page loads React and Tailwind from `esm.sh` and `cdn.tailwindcss.com`** with no integrity hash. A compromise of either CDN compromises the page.
- **Plain HTTP only.** `isAllowedOrigin` accepts `http://<Host>`. Behind a TLS proxy every browser signal is refused until that is extended.
- **A non-loopback bind exposes the shell to the network.** `--host 0.0.0.0` lets any machine that can reach the port fetch `/` and with it the session token. The `Host` check still refuses DNS names.
- **Local processes are inside the boundary.** Any process on the machine can fetch `/` over loopback and read the token.
- **`isDottedDigits` checks a character class, not IPv4 structure.** A `Host` name such as `1..2` passes. No DNS name an attacker can register is made only of digits and dots, so this does not reopen rebinding.
- **Reloading the only window ends the session.** The liveness socket closes on unload, which latches `closed`.

## Changing audited code

1. Change the code and its tests.
2. Run `python3 scripts/check-safety-audit.py`. It lists each site whose signature moved and each new site.
3. Re-read the argument for every listed site, update the row, and point it at evidence that covers the change.
4. If the function is pinned in `verify/smt/model_pins.json`, follow `verify/smt/README.md` to re-review the models and re-pin.
