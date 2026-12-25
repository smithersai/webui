"""Video 3: one POST /__signal__, followed through the source."""
import math
from lib import *

EX = evidence('excerpts')
REC = evidence('example_run')
BENCH = {r['name']: r for r in evidence('bench')['results']}
CHECKS = evidence('checks_run')['results']


def excerpt(c, key, x, y, w, size=15, lines=None, **k):
    e = EX[key]
    ls = e['lines'][lines] if lines else e['lines']
    start = e['start'] + ((lines.start or 0) if lines else 0)
    cut = min(len(l) - len(l.lstrip()) for l in ls if l.strip())
    c.code(x, y, w, [l[cut:] for l in ls], size, start, e['path'], **k)


def chip(c, x, y, s, col=RUN, a=1.0, on=PAPER):
    w = width(s, 15, 'c') + 24
    c.rect(x - w / 2, y - 15, w, 30, col, r=15, a=a, on=on)
    c.text(x, y - 9, s, 15, 'c', SURFACE, a, col, 'm')


def opening(c):
    a = c.at(0)
    c.text(64, 180 + 10 * (1 - a), 'One click, one line', 60, 'b', a=a)
    c.text(66, 264, 'How a button press in the page becomes an event in the terminal', 25, 'r', MUTED, c.at(0, .3))
    c.rect(66, 350, 150, 54, BRAND, r=8, a=c.at(0, .5))
    c.text(141, 365, 'Run it', 20, 'm', SURFACE, c.at(0, .5), BRAND, 'm')
    c.arrow(232, 377, 356, 377, p=c.at(0, .9, .8))
    c.rect(372, 350, 640, 54, DARK, r=8, a=c.at(0, 1.4))
    c.text(392, 367, '{"event":"signal","name":"approve","payload":{}}', 18, 'c', DARKTEXT, c.at(0, 1.4), DARK)
    c.source('smithers-webui at 2874d52')


NODES = [('Page script', 'shell.ts', 'adds the token'), ('fetch handler', 'server.ts', 'checks Host'), ('classifyRoute', 'route.ts', 'names the route'),
         ('authorize', 'route.ts', 'gives a verdict'), ('receiveSignal', 'server.ts', 'parses the body'), ('SignalQueue', 'signals.ts', 'keeps the order'),
         ('renderEvents', 'render.ts', 'yields the event'), ('incur CLI', 'bin.ts', 'prints a line')]


def pos(i):
    return (64 + (i % 4) * 298, 158 if i < 4 else 384)


def route_map(c):
    c.title('Eight stops on the way', 'Component, file in src/, and its job for this request')
    p = c.lin(0, .4, c.scene.dur - 1.6) * 7
    for i, (n, f, job) in enumerate(NODES):
        x, y = pos(i)
        lit = p >= i - .05
        c.rect(x, y, 258, 122, SURFACE, BRAND if lit else LINE, lw=2.5 if lit else 1.5)
        c.text(x + 18, y + 16, n, 21, 's', BRAND if lit else INK, on=SURFACE)
        c.text(x + 18, y + 48, f, 16, 'c', MUTED, on=SURFACE)
        c.text(x + 18, y + 80, job, 18, on=SURFACE)
        if i % 4 < 3:
            c.arrow(x + 264, y + 61, x + 292, y + 61)
    c.line([(1087, 286), (1087, 332), (193, 332), (193, 366)], RULE, 2)
    c.arrow(193, 360, 193, 378)
    i = min(6, int(p))
    f = p - i
    (x0, y0), (x1, y1) = pos(i), pos(i + 1)
    if i == 3:
        path = [(1087, 280), (1087, 332), (193, 332), (193, 384)]
        seg = [math.dist(a, b) for a, b in zip(path, path[1:])]
        d = f * sum(seg)
        for (a, b), l in zip(zip(path, path[1:]), seg):
            if d <= l:
                X, Y = a[0] + (b[0] - a[0]) * d / l, a[1] + (b[1] - a[1]) * d / l
                break
            d -= l
        else:
            X, Y = path[-1]
    else:
        X, Y = x0 + 129 + (x1 - x0) * f, y0
    c.dot(X, Y, 10, RUN, outline=SURFACE)


def waterfall(c):
    c.title('First, the page loads its parts', 'Requests recorded in headless Chrome, in ms after the first one')
    rows = [p for p in REC['page'] if p['path'] != '/favicon.ico']
    t0, X = rows[0]['at'], lambda ms: 420 + ms / 400 * 720
    for k in range(0, 401, 100):
        c.line([(X(k), 140), (X(k), 514)], LINE, 1.5)
        c.text(X(k), 522, f'{k} ms', 16, 'r', MUTED, anchor='m')
    for i, p in enumerate(rows):
        hot = p['path'] in ('/__live__', '/__signal__')
        cue = 1 if hot else 0
        a = c.at(cue, .3 + .22 * (i if not hot else i - 5))
        y, col = 164 + i * 50, RUN if hot else BRAND
        c.text(64, y - 11, p['method'], 17, 'c', MUTED, a)
        c.text(130, y - 11, p['path'], 17, 'c', a=a)
        c.line([(X(0), y), (X(0) + (X(p['at'] - t0) - X(0)) * a, y)], col, 2, .5 if a > 0 else 0)
        c.dot(X(p['at'] - t0), y, 9 * a, col)
        lab = f'{p["at"] - t0:.0f} ms, {p["status"]}'
        c.rect(X(p['at'] - t0) + 14, y - 13, width(lab, 16, 'm') + 8, 26, PAPER, r=2, a=a)
        c.text(X(p['at'] - t0) + 18, y - 11, lab, 16, 'm', col, a)
    c.source('One run, React served locally, favicon request left out. The click was scripted, so its timing is not a person’s.')


def browser(c):
    c.title('The click posts a name and a token')
    excerpt(c, 'client', 64, 116, 830, 15.5, focus={3} if c.at(1) > 0 else {1, 2, 4}, f=c.at(1) if c.at(1) > 0 else c.at(0, .6), lead=1.7)
    for cue, y, h, s in [(0, 150, 'The body', 'holds name and payload'), (1, 250, 'The header', 'holds a 32-byte token')]:
        a = c.at(cue, .4)
        c.rect(918, y, 4, 58, BRAND if cue == 0 else RUN, r=2, a=a)
        c.text(936, y + 3, h, 20, 's', a=a)
        c.text(936, y + 31, s, 18, 'r', MUTED, a)
    a = c.at(1, .7)
    c.para(64, 440, 'The server creates a new token at startup and writes it into the page. Another website cannot read that page, so it cannot learn the token.', 20, 'r', 1100, a=a)


def gate(c):
    c.title('The gate asks three questions')
    k = c.at(1)
    excerpt(c, 'authorize', 64, 108, 1152, 15.5, focus={4} if k > 0 else {1, 3, 4}, f=k if k > 0 else c.at(0, .5), lead=1.7)
    r = REC['refused']
    for row, (name, col, cue) in enumerate([('From the page', BRAND, 0), ('Without a token', DANGER, 1)]):
        y, a = 352 + row * 112, c.at(cue, .2)
        c.text(64, y + 14, name, 21, 's', col, a)
        for i, q in enumerate(['Host', 'Origin', 'Token']):
            x, b = 290 + i * 180, c.at(cue, .5 + .35 * i)
            ok = not (row and i == 2)
            c.rect(x, y, 148, 54, SURFACE if ok else '#f6dfdc', BRAND if ok else DANGER, a=b, lw=2)
            c.text(x + 74, y + 15, q, 20, 'm', BRAND if ok else DANGER, b, SURFACE if ok else '#f6dfdc', 'm')
            c.arrow(x + 152, y + 27, x + 176, y + 27, p=b)
        b = c.at(cue, 1.6)
        c.text(840, y + 13, '200  {"ok":true}' if row == 0 else f'{r["status"]}  {r["body"]}', 20, 'c', col, b)
    c.source('Both status codes come from our run. The refused request never reached the event stream.')


def queue(c):
    c.title('Accepted signals wait in a short line')
    k = c.at(1)
    excerpt(c, 'push', 64, 108, 560, 15.5, focus={1, 2, 3} if k > 0 else {5, 6, 7, 8}, f=k if k > 0 else c.at(0, .5), lead=1.7)
    c.text(664, 120, 'First in, first out', 22, 's')
    c.rect(664, 162, 552, 80, WASH, RULE)
    c.text(664, 252, 'out: renderEvents', 16, 'c', MUTED)
    c.text(1216, 252, 'in: receiveSignal', 16, 'c', MUTED, anchor='r')
    for i, s in enumerate(['approve', 'pick', 'reject']):
        p = c.at(0, .5 + .5 * i, .7)
        chip(c, 1150 - (1150 - 736 - i * 124) * p, 202, s, [BRAND, RUN, WARN][i], min(1, p * 2), WASH)
    c.text(664, 292, 'Three signals drawn as an example', 16, 'r', MUTED)
    a = c.at(1, .2)
    c.text(664, 346, 'Room for 1,024', 26, 's', a=a)
    c.para(664, 388, 'If the command cannot keep up, the next post gets a 429 and the page is told. Nothing accepted is dropped.', 19, 'r', 540, a=a)
    c.source('Limit: LIMITS.signalQueue in src/security.ts. Refusal: receiveSignal in src/server.ts')


def pump(c):
    c.title('The event loop empties the queue first')
    k = c.at(1)
    excerpt(c, 'pump', 64, 108, 1152, 15.5, focus={2} if k > 0 else {1}, f=k if k > 0 else c.at(0, .5), lead=1.7)
    lines = [l for l in REC['lines'] if 'data' in l['line']]
    t0 = lines[0]['at']
    X = lambda t: 110 + (t - t0) / 1000 * 1040
    c.text(64, 318, 'Our run, in ms after the server was ready', 18, 's', MUTED)
    y = 440
    c.line([(110, y), (1150, y)], RULE, 2)
    tm = REC['times_ms']
    marks = [(lines[0]['at'], 'served', BRAND, 0, 0, 'm'), (lines[1]['at'], 'signal', RUN, 0, 0, 'm'), (lines[2]['at'], 'closed', WARN, 1, 0, 'm')]
    for i, (t, n, col, cue, _, an) in enumerate(marks):
        a = c.at(cue, .4 + .4 * i * (1 - cue))
        c.dot(X(t), y, 10 * a, col)
        c.text(X(t), y - 48, n, 20, 's', col, a, anchor=an)
        c.text(X(t), y + 20, f'{t - t0:.0f} ms', 17, 'r', MUTED, a, anchor=an)
    a = c.at(1, .8)
    c.text(64, 510, 'Draining comes before the check, so a click in the last instant is still reported.', 20, a=a)
    c.source(f'The page closed {tm["window_closed"] - tm["clicked"]:.0f} ms after the click, on a scripted delay.')


def alive(c):
    c.title('An open socket means an open window')
    excerpt(c, 'liveness', 64, 108, 1152, 15.5, focus={3}, f=c.at(1), lead=1.7)
    c.text(64, 326, 'Open windows', 18, 's', MUTED)
    y0, y1 = 500, 400
    for v, y in ((0, y0), (1, y1)):
        c.text(92, y - 11, str(v), 18, 'm', MUTED, anchor='r')
        c.line([(110, y), (1180, y)], LINE, 1.5)
    pts = [(110, y0), (360, y0), (360, y1), (860, y1), (860, y0), (1180, y0)]
    p1, p2 = c.lin(0, .4, 1.6), c.lin(1, .2, 1.2)
    total = [math.dist(a, b) for a, b in zip(pts, pts[1:])]
    d = p1 * sum(total[:3]) + p2 * sum(total[3:])
    out = [pts[0]]
    for a, b, l in zip(pts, pts[1:], total):
        f = min(1, d / l)
        out.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f))
        d -= l
        if d <= 0:
            break
    c.line(out, BRAND, 4)
    c.text(372, 366, 'page connects', 18, 'm', BRAND, c.at(0, 1.1))
    c.text(872, 450, 'last page leaves: closed stays true', 18, 'm', WARN, c.at(1, .8))
    c.source('Drawn as a sequence, not to scale')


def cost(c):
    c.title('The round trip costs about a tenth of a millisecond', 'Medians, with a line to the 95th percentile. Each gridline is ten times the last.')
    rows = [('route-authorize', 'Gate, 32 mixed requests'), ('http-get-shell-warm', 'GET / on a running server'), ('signal-roundtrip', 'POST a signal and read it'),
            ('compile-mdx-small', 'Compile a 563-byte plan'), ('server-startup-cold', 'Start, first GET, stop'), ('cli-cold-start', 'Start the CLI for --help')]
    X = lambda ns: 400 + (math.log10(ns) - 4) / 5 * 700
    for k, lab in zip(range(4, 10), ['0.01 ms', '0.1 ms', '1 ms', '10 ms', '100 ms', '1 s']):
        c.line([(X(10 ** k), 136), (X(10 ** k), 516)], LINE, 1.5)
        c.text(X(10 ** k), 526, lab, 16, 'r', MUTED, anchor='m')
    for i, (n, lab) in enumerate(rows):
        r, y, hot = BENCH[n], 166 + i * 62, n == 'signal-roundtrip'
        a = c.at(0, .15 * i) if i < 3 else c.at(1, .15 * (i - 3))
        col = RUN if hot else BRAND
        c.text(384, y - 13, lab, 19, 's' if hot else 'r', col if hot else INK, a, anchor='r', maxw=320)
        c.line([(X(r['median']), y), (X(r['median']) + (X(r['p95']) - X(r['median'])) * a, y)], col, 4, .5 if a else 0)
        c.dot(X(r['median']), y, 9 * a, col)
        ms = r['median'] / 1e6
        s = f'{ms:.3f} ms' if ms < 1 else f'{ms:.1f} ms' if ms < 100 else f'{ms:.0f} ms'
        x = X(r['p95']) + 12
        c.rect(x, y - 13, width(s, 18, 's') + 8, 26, PAPER, r=2, a=a)
        c.text(x + 4, y - 12, s, 18, 's', col, a)
    c.source(f'Our run of bench/run.ts, 2026-12-25, shared 4-CPU Linux machine, Bun {evidence("bench")["env"]["bun"]}')


def closing(c):
    c.title('What we checked on this commit')
    rows = [('156 tests passed', 'bun run test:run', True), ('53 solver proofs held, 25 source pins matched', 'run_smt_suite.py', True),
            ('Safety list matches the source', 'check-safety-audit.py', True), ('Lean proofs and fuzzers', 'not run here', False)]
    for i, (s, cmd, ok) in enumerate(rows):
        y, a = 130 + i * 72, c.at(0, .3 * i)
        c.check(82, y + 14, a, ok)
        c.text(110, y, s, 22, 'm', a=a)
        c.text(1216, y + 2, cmd, 18, 'c', MUTED, a, anchor='r')
        c.line([(64, y + 50), (1216, y + 50)], LINE, 1.5, a)
    a = c.at(1)
    for i, s in enumerate(['token', 'gate', 'queue', 'event loop', 'one line']):
        x, b = 64 + i * 236, c.at(1, .2 * i)
        c.rect(x, 462, 190, 60, BRAND if i < 4 else RUN, r=8, a=b)
        c.text(x + 95, 479, s, 21, 's', SURFACE, b, BRAND if i < 4 else RUN, 'm')
        if i < 4:
            c.arrow(x + 196, 492, x + 230, 492, p=c.at(1, .2 * i + .2, .3))
    c.source('Commands and results: evidence/checks_run.json')


VIDEO = Video('engineering', 'smithers-webui: one click, one line', [
    Scene(opening, 'You click a button in a page. A line appears in a terminal. What happened in between?'),
    Scene(route_map, 'The click travels through eight named parts, from page script to printed line.'),
    Scene(waterfall, 'The page first fetches its script, the compiled document and two small modules.',
          'Then it opens a WebSocket. Later, the click sends a single POST.'),
    Scene(browser, "That POST carries the signal's name and payload as JSON.", 'It also carries a secret token that only this page was given.'),
    Scene(gate, 'The server checks the Host, the Origin and the token before it reads the body.',
          'We sent the same signal without a token. It was refused with a 403.'),
    Scene(queue, 'An accepted signal joins a queue, and the waiting reader wakes up.',
          'The queue is capped, so a runaway page gets an error instead of filling memory.'),
    Scene(pump, 'The event loop takes everything from the queue and yields it, one event each.',
          'Only then does it ask whether the session is over.'),
    Scene(alive, 'How does it know? Each open page holds a WebSocket, and the server counts them.',
          'When the count returns to zero, the session is closed for good.'),
    Scene(cost, 'Posting a signal and reading it back took 0.096 ms at the median.', 'Starting the command line takes over a thousand times longer.'),
    Scene(closing, 'The tests, solver proofs and safety audit pass on this commit. We did not run the Lean proofs.',
          'So: a token, a gate, a queue and a loop turn one click into one line.', hold=1.0),
])
