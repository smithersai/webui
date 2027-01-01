"""Video 1: where the project stands, from dated public sources."""
import datetime as dt
import math
from lib import *

NPM = {p['name']: p for p in evidence('npm')['packages']}
DAY = evidence('npm')['queried_at'][:10]
COMMITS = evidence('history')['commits']
ME = NPM['smithers-webui']


def opening(c):
    a = c.at(0)
    c.text(64, 190 + 10 * (1 - a), 'smithers-webui', 64, 'b', a=a)
    c.text(66, 276, 'A window for what a coding agent wants to show you', 26, 'r', MUTED, c.at(0, .3))
    c.rect(66, 336, 420 * c.at(0, .5, .9), 4, BRAND, r=2)
    c.text(66, 366, f'State of the project, {DAY}', 22, 'm', BRAND, c.at(0, .8))
    c.text(66, 400, 'main at 2874d52, package version 0.1.1', 18, 'r', MUTED, c.at(0, .9))


def workflow(c):
    c.title('What people are meant to do with it', 'Workflows documented in SKILL.md')
    steps = [('Agent', 'writes MDX', 'and pipes it to stdin'), ('render', 'compiles and serves', 'on 127.0.0.1'),
             ('Browser window', 'shows a plan, diff', 'or decision'), ('signal()', 'sends the choice', 'back to the agent')]
    for i, (h, l1, l2) in enumerate(steps):
        a, x = c.at(0, .35 * i), 64 + i * 294
        c.rect(x, 160, 244, 132, SURFACE, LINE, a=a)
        c.text(x + 20, 178, h, 22, 's', BRAND, a, SURFACE)
        c.text(x + 20, 218, l1, 18, a=a, on=SURFACE)
        c.text(x + 20, 244, l2, 18, a=a, on=SURFACE)
        if i < 3:
            c.arrow(x + 250, 226, x + 288, 226, p=c.at(0, .35 * i + .3, .4))
    uses = ['Plans', 'Diffs', 'Comparisons', 'Dashboards', 'Decision points', 'Long documents']
    x = 64
    for i, u in enumerate(uses):
        w = width(u, 19, 'm') + 36
        a = c.at(1, .12 * i)
        c.rect(x, 356, w, 42, WASH, r=21, a=a)
        c.text(x + 18, 365, u, 19, 'm', a=a, on=WASH)
        x += w + 14
    a = c.at(1, 1.2)
    c.rect(64, 448, 1152, 92, SURFACE, LINE, a=a)
    c.text(86, 466, 'Production users', 20, 's', a=a, on=SURFACE)
    c.text(86, 498, 'Unavailable: none are named in the repository.', 19, 'r', MUTED, a, SURFACE)
    c.source('Source: SKILL.md and README.md at 2874d52')


def timeline(c):
    c.title('Two bursts of work, seven months apart', 'All 12 commits on main, by author date, 2026')
    lo, hi = dt.date(2026, 5, 1), dt.date(2026, 12, 31)
    X = lambda d: 90 + (d - lo).days / (hi - lo).days * 1100
    y = 400
    c.line([(90, y), (90 + 1100 * c.at(0, 0, .9), y)], RULE, 2)
    for m in range(5, 13):
        x = X(dt.date(2026, m, 1))
        c.line([(x, y), (x, y + 8)], RULE, 2)
        c.text(x, y + 14, dt.date(2026, m, 1).strftime('%b'), 17, 'r', MUTED)
    days = {}
    for k in COMMITS:
        days.setdefault(k['date'], []).append(k)
    n = 0
    for d in sorted(days):
        late = d > '2026-10'
        for j, _ in enumerate(days[d]):
            a = c.at(1 if late else 0, .5 + .12 * n - (.4 if late else 0), .35)
            c.dot(X(dt.date.fromisoformat(d)), y - 16 - j * 22, 10 * a, RUN if late else BRAND, outline=PAPER)
            n += 1
    a = c.at(0, .9)
    c.text(90, 250, '9 to 10 May: 3 commits', 20, 's', BRAND, a)
    c.text(90, 278, 'First version, then the npm release of 0.1.0', 18, 'r', MUTED, a)
    a = c.at(1, .9)
    c.text(1190, 180, '5 to 18 December: 9 commits', 20, 's', RUN, a, anchor='r')
    c.text(1190, 208, 'Security gate, tests, proofs, new styling', 18, 'r', MUTED, a, anchor='r')
    a = c.at(1, 1.4)
    c.text(640, 480, 'No commits from 11 May to 4 December', 20, 'm', MUTED, a, anchor='m')
    c.source('Source: git history of github.com/smithersai/webui, read ' + DAY)


def growth(c):
    c.title('Most of the growth is checking, not features', 'Lines per area: release commit d1f97d6 (10 May) and main 2874d52 (18 Dec)')
    old = next(k for k in COMMITS if k['sha'].startswith('d1f97d6'))
    new = COMMITS[-1]
    rows = [('Source', 'source', 0), ('Tests', 'tests', 1), ('Proofs, fuzzers, benchmarks', 'verification', 1)]
    full = 700
    for i, (label, key, cue) in enumerate(rows):
        y = 165 + i * 130
        c.text(64, y + 22, label, 21, 's', a=c.at(cue), maxw=310)
        p = c.at(cue, .3 + .25 * i * cue, .9)
        for j, (v, col) in enumerate([(old[key], RULE), (new[key], BRAND)]):
            w = v / new['verification'] * full * p
            c.rect(390, y + j * 40, w, 30, col, r=4)
            c.text(390 + w + 12, y + 3 + j * 40, f'{round(v * p):,}', 19, 'm', INK if j else MUTED, p)
    c.rect(900, 170, 18, 18, RULE, r=4)
    c.text(928, 167, '10 May 2026', 18, 'r', MUTED)
    c.rect(1060, 170, 18, 18, BRAND, r=4)
    c.text(1088, 167, '18 Dec 2026', 18)
    c.source('Method: line counts of src/ and of code under verify/, fuzz/ and bench/ at each commit')


def adoption(c):
    c.title('Adoption is close to zero so far', f'npm registry figures for smithers-webui, read {DAY}')
    for i, (v, l1, l2) in enumerate([(ME['weekly'], 'downloads', 'in the last week'), (ME['monthly'], 'downloads', 'in the last month'),
                                     (ME['dependents'], 'npm packages', 'depend on it')]):
        x, a = 64 + i * 394, c.at(0, .3 * i)
        c.rect(x, 150, 364, 180, SURFACE, LINE, a=a)
        c.text(x + 26, 168, str(round(v * c.at(0, .3 * i, .9))), 72, 'b', BRAND, a, SURFACE)
        c.text(x + 26, 262, f'{l1} {l2}', 20, a=a, on=SURFACE)
    c.text(64, 372, 'Not available for this video', 22, 's', a=c.at(1))
    for i, (h, s) in enumerate([('Active users', 'no public figure found'), ('Stars and forks', 'GitHub API not reachable here'),
                                ('Download history', 'npm downloads API not reachable here')]):
        x, a = 64 + i * 394, c.at(1, .3 + .2 * i)
        c.rect(x, 416, 364, 92, WASH, r=10, a=a)
        c.text(x + 22, 430, h, 20, 's', a=a, on=WASH)
        c.text(x + 22, 462, s, 17, 'r', MUTED, a, WASH, maxw=330)
    c.source('Source: registry.npmjs.org search API. Downloads include bots and CI, so they are not a count of people.')


ALT = [('@modelcontextprotocol/ext-apps', RAN), ('@mcp-ui/client', RAN), ('glimpseui', RUN), ('@plannotator/opencode', RUN), ('smithers-webui', BRAND)]


def lane(c):
    c.title('The lane is already busy', f'npm downloads in the last week, read {DAY}. Each gridline is ten times the last.')
    X = lambda v: 420 + math.log10(v) / 8 * 720
    for k in range(0, 9, 1):
        c.line([(X(10 ** k), 150), (X(10 ** k), 510)], LINE, 1.5)
        lab = ['1', '10', '100', '1K', '10K', '100K', '1M', '10M', '100M'][k]
        c.text(X(10 ** k), 520, lab, 16, 'r', MUTED, anchor='m')
    for i, (n, col) in enumerate(ALT):
        y, cue = 185 + i * 72, 0 if i < 4 else 1
        p = c.at(cue, .2 + (.25 * i if i < 4 else 0), .9)
        v = NPM[n]['weekly']
        c.text(400, y - 13, n, 19, 's' if i == 4 else 'm', col, anchor='r')
        x = X(1) + (X(v) - X(1)) * p
        c.line([(X(1), y), (x, y)], col, 3, .9 if p > 0 else 0)
        c.dot(x, y, 9 * min(1, p * 3), col)
        lw = width(f'{v:,}', 19, 's')
        c.rect(x + 14, y - 14, lw + 10, 28, PAPER, a=p)
        c.text(x + 19, y - 13, f'{v:,}', 19, 's', a=p)
    c.source('Source: registry.npmjs.org search API. Packages do different jobs, so this shows scale, not rank.')


def compare(c):
    c.title('Same need, different surfaces', 'How each project describes itself in its own README')
    cols = [(64, 'Project'), (330, 'Where the interface appears'), (760, 'What the agent provides')]
    for x, h in cols:
        c.text(x, 142, h, 18, 's', MUTED)
    c.line([(64, 174), (1216, 174)], RULE, 2)
    rows = [('MCP Apps', 'Inline in a compliant chat client', 'An interface attached to an MCP tool', RAN),
            ('Glimpse', 'Native WebView window', 'HTML, controlled over JSON Lines', RUN),
            ('Plannotator', 'Browser plan review page', 'A plan, returned with annotations', RUN),
            ('smithers-webui', 'Local browser window', 'MDX on stdin, with React components', BRAND)]
    for i, (n, w, g, col) in enumerate(rows):
        y, a = 192 + i * 82, c.at(0, .3 * i) if i < 3 else c.at(1)
        if i == 3:
            c.rect(48, y - 6, 1184, 66, WASH, r=10, a=a)
        on = WASH if i == 3 else PAPER
        c.text(64, y + 13, n, 22, 's', col, a, on)
        c.text(330, y + 14, w, 20, a=a, on=on)
        c.text(760, y + 14, g, 20, a=a, on=on, maxw=450)
        if i < 2:
            c.line([(64, y + 68), (1216, y + 68)], LINE, 1.5, a)
    c.source(f'Source: README text of each npm package, read {DAY}')


def gap(c):
    c.title('The published package is behind main', 'npm tarball 0.1.0 compared with the source at 2874d52')
    for x, h, s, col, cue in [(64, 'npm latest: 0.1.0', 'Published 10 May 2026', RULE, 0), (660, 'main: 0.1.1', '18 December 2026, not on npm', BRAND, 0)]:
        c.rect(x, 150, 556, 320, SURFACE, LINE)
        c.rect(x, 150, 556, 6, col, r=3)
        c.text(x + 26, 174, h, 26, 's', on=SURFACE)
        c.text(x + 26, 212, s, 18, 'r', MUTED, on=SURFACE)
    for i, l in enumerate(['Session token on signals', 'Host and Origin checks', 'Bounded signal queue']):
        y = 278 + i * 58
        c.check(104, y, c.at(0, .5 + .2 * i), False, SURFACE)
        c.text(130, y - 13, l + ': absent', 20, a=c.at(0, .5 + .2 * i), on=SURFACE)
        c.check(700, y, c.at(0, .7 + .2 * i), True, SURFACE)
        c.text(726, y - 13, l, 20, a=c.at(0, .7 + .2 * i), on=SURFACE)
    c.text(64, 504, 'README, main branch: “Very early. Expect bugs.”', 22, 'm', WARN, c.at(1, .3))
    c.source('Source: registry.npmjs.org package 0.1.0 and src/security.ts, src/route.ts, src/signals.ts')


def closing(c):
    c.title('Where that leaves it')
    for i, (h, s) in enumerate([('Working and well checked', '156 tests passed in our run of main'),
                                ('Barely adopted', f'{ME["weekly"]} npm downloads in the last week'),
                                ('Next thing to watch', 'an npm release that carries the December work')]):
        y, a = 140 + i * 106, c.at(0, .5 * i)
        c.dot(82, y + 32, 18 * a, [BRAND, WARN, RUN][i])
        c.text(82, y + 20, str(i + 1), 20, 's', SURFACE, a, [BRAND, WARN, RUN][i], 'm')
        c.text(124, y + 4, h, 26, 's', a=a)
        c.text(124, y + 38, s, 20, 'r', MUTED, a)
    a = c.at(0, 1.6)
    c.text(64, 478, 'Sources', 18, 's', a=a)
    c.text(64, 506, 'github.com/smithersai/webui at 2874d52', 17, 'r', MUTED, a)
    c.text(64, 532, f'registry.npmjs.org, queried {evidence("npm")["queried_at"]}', 17, 'r', MUTED, a)
    c.text(64, 558, 'Full list with URLs: SOURCES.md in this bundle', 17, 'r', MUTED, a)


VIDEO = Video('state', 'smithers-webui: state of the project', [
    Scene(opening, "smithers-webui turns a coding agent's Markdown and React into a browser window."),
    Scene(workflow, 'An agent pipes in a document. You see it in a window, and your click goes back to the agent.',
          'The project lists six uses, from plans to approvals. It names no production users.'),
    Scene(timeline, 'The first version and its npm release came in two days in May 2026.',
          'Then main was quiet until December, when nine more commits landed.'),
    Scene(growth, 'Since the May release, the source has gone from 714 lines to 1,362.',
          'Tests, proofs, fuzzers and benchmarks grew far more, from 185 lines to over 9,500.'),
    Scene(adoption, 'Usage has not followed yet: 17 npm downloads in the last week, and no dependent packages.',
          'We could not find active user numbers, and could not reach stars or download history.'),
    Scene(lane, 'Other ways to give agents an interface are far ahead in downloads.',
          'The gap runs from about 1,800 times to about 800,000 times.'),
    Scene(compare, 'They differ in where the interface lives: in the chat, in a native window, or on a review page.',
          'This project uses an ordinary browser window, and one document piped to a command.'),
    Scene(gap, 'npm still serves the May release, without the request checks that main gained in December.',
          'The README on main calls the project very early, and says to expect bugs.'),
    Scene(closing, 'So: a small tool, carefully checked, with few users and a release still to come.', hold=1.5),
])
