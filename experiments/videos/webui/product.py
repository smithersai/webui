"""Video 2: a checked approval request, from input to exit code."""
from lib import *

RUN_LOG = evidence('example_run')
EVENTS = {l['line']['data']['event']: l['line'] for l in RUN_LOG['lines'] if 'data' in l['line']}
MDX = RUN_LOG['mdx'].rstrip('\n').split('\n')
URL = EVENTS['served']['data']['url']
assert all(RUN_LOG['checks'].values()), 'the recorded example did not pass'


def jsonl(event):
    import json
    return json.dumps(EVENTS[event], separators=(',', ':'))


def window(c, x, y, a=1.0, press=0.0, closed=0.0, hover=0.0):
    """The example page, redrawn from the recorded DOM text and the project's colour tokens."""
    a = a * (1 - closed)
    if a <= 0.02:
        return
    dom, w, h = RUN_LOG['dom'], 560, 370
    c.rect(x, y, w, h, SURFACE, RULE, r=12, a=a)
    c.rect(x + 1, y + 1, w - 2, 38, WASH, r=11, a=a)
    c.text(x + w / 2, y + 10, dom['title'], 15, 'm', MUTED, a, WASH, 'm')
    c.text(x + 32, y + 62, dom['h1'], 30, 'b', a=a, on=SURFACE)
    c.rect(x + 32, y + 116, w - 64, 226, SURFACE, LINE, a=a, on=SURFACE)
    for i, s in enumerate(dom['items']):
        c.dot(x + 60, y + 150 + i * 32, 3, MUTED, a, SURFACE)
        c.text(x + 74, y + 138 + i * 32, s, 18, a=a, on=SURFACE)
    cancel, go = dom['buttons']
    c.rect(x + 54, y + 268, 96, 44, SURFACE, RULE, r=6, a=a, on=SURFACE)
    c.text(x + 102, y + 279, cancel, 17, 'm', a=a, on=SURFACE, anchor='m')
    col = '#0a5a54' if press > .5 else BRAND
    c.rect(x + 162, y + 268, 96, 44, col, r=6, a=a, on=SURFACE)
    c.text(x + 210, y + 279, go, 17, 'm', SURFACE, a, col, 'm')
    if 0 < press < 1:
        c.dot(x + 226, y + 302, 10 + 30 * press, None, 1 - press, SURFACE, outline=RUN, lw=3)
    if hover > 0:
        px, py = x + 420 - 194 * hover, y + 350 - 48 * hover
        pts = [(0, 0), (0, 22), (5, 17), (10, 26), (14, 24), (9, 15), (16, 15)]
        c.d.polygon([((px + dx) * S, (py + dy) * S) for dx, dy in pts], fill=mix(INK, SURFACE, 1), outline=mix(SURFACE, SURFACE, 1))


def log(c, y, items, h=None):
    """Terminal card: items are (text, opacity, colour)."""
    c.rect(64, y, 1152, h or 30 + 30 * len(items), DARK)
    for i, (s, a, col) in enumerate(items):
        c.text(84, y + 14 + i * 30, s, 15.5, 'c', col, a, DARK, maxw=1112)


def opening(c):
    a = c.at(0)
    c.text(64, 180 + 10 * (1 - a), 'Ask before you run it', 58, 'b', a=a)
    c.text(66, 262, 'An approval window for a coding agent, start to finish', 25, 'r', MUTED, c.at(0, .3))
    for i, s in enumerate(['Write a short document', 'Render it', 'Click a button', 'Read the answer']):
        x, a = 66 + [0, 316, 526, 772][i], c.at(0, .6 + .2 * i)
        c.dot(x + 16, 376, 16 * a, BRAND)
        c.text(x + 16, 365, str(i + 1), 18, 's', SURFACE, a, BRAND, 'm')
        c.text(x + 42, 364, s, 19, 'm', a=a)
    c.source('smithers-webui at 2874d52. Example text: “Decision gate with approve / reject” in SKILL.md')


def setup(c):
    c.title('Get the source running', 'Needs Bun 1.3 or later, and internet access for the page')
    c.code(64, 150, 1152, ['git clone https://github.com/smithersai/webui', 'cd webui', 'bun install'], 20, label='Terminal')
    a = c.at(1)
    c.rect(64, 340, 1152, 116, WASH, a=a)
    c.text(88, 358, 'Why not npx?', 21, 's', a=a, on=WASH)
    c.text(88, 392, 'npm still has 0.1.0 from May. This walkthrough uses main, version 0.1.1,', 20, a=a, on=WASH)
    c.text(88, 420, 'which adds the session check you will see at the end.', 20, a=a, on=WASH)
    c.source('We installed from the source archive of the same commit, using bun install with the frozen lockfile.')


def document(c):
    c.title('1  Write the question', 'Markdown with a few React components, known as MDX')
    parts = [({0, 1}, 'Import two components', 'and the signal function'), (set(range(3, 9)), 'Say what will happen', 'in plain Markdown'),
             ({11, 12}, 'Give each button', 'a signal name')]
    k = 0 if c.at(1) < .01 else 1 if c.at(2) < .01 else 2
    n = len(MDX) if k else max(1, round(len(MDX) * c.lin(0, .1, 1.6)))
    c.code(64, 128, 830, MDX, 15, focus=parts[k][0], f=c.at(k, 1.7 if k == 0 else 0), shown=n, label='plan document, sent on stdin', lead=1.75)
    for i, (_, l1, l2) in enumerate(parts):
        y, a = 168 + [0, 96, 270][i], c.at(i, 1.7 if i == 0 else .1)
        c.rect(918, y, 4, 58, BRAND, r=2, a=a)
        c.text(936, y + 3, l1, 20, 's', a=a, maxw=280)
        c.text(936, y + 31, l2, 18, 'r', MUTED, a, maxw=280)


def render(c):
    c.title('2  Pipe it to render', 'The command prints one JSON object per line')
    c.code(64, 140, 1152, ["bun src/bin.ts render --no-open --format jsonl << 'MDX'", '...the document...', 'MDX'], 19, label='Terminal')
    a = c.at(0, 1)
    c.text(64, 306, 'Output', 18, 's', MUTED, a)
    log(c, 336, [(jsonl('served'), a, DARKTEXT)], 58)
    a = c.at(1)
    c.text(64, 428, 'Open this address', 21, 's', a=a)
    c.text(270, 429, URL, 20, 'c', BRAND, a)
    c.text(64, 464, 'The port changes on every run. Leave out --no-open and Chrome opens by itself.', 19, 'r', MUTED, a)
    c.text(64, 494, 'The command keeps running until the window closes, so agents start it in the background.', 19, 'r', MUTED, a)
    c.source('Output from our run on 2026-12-25 with Bun ' + RUN_LOG['bun'])


def click(c):
    c.title('3  Click the answer')
    window(c, 64, 104, c.at(0), c.lin(1, .9, .6), hover=c.at(1, 0, .9))
    a = c.at(0, .5)
    c.text(664, 120, 'The window shows', 20, 's', a=a)
    for i, s in enumerate(['the heading, also used as the title', 'the three facts to check', 'one button for each answer']):
        c.dot(672, 169 + i * 36, 4, BRAND, a)
        c.text(690, 156 + i * 36, s, 20, a=a)
    c.para(664, 290, 'Redrawn from the page text we recorded. Our sandbox blocks the CDNs, so React was served locally and the page ran without Tailwind styling.',
           17, 'r', 540, fill=MUTED, a=a)
    log(c, 496, [(jsonl('served'), .55, DARKTEXT), (jsonl('signal'), c.at(1, 1.3), '#7fd6c8')], 86)


def close(c):
    c.title('4  Close the window')
    g = c.at(0, .9)
    c.rect(64, 104, 560, 350, None, LINE, r=12, a=g)
    c.text(344, 262, 'window closed', 20, 'm', MUTED, c.at(0, 1.4), anchor='m')
    window(c, 64, 104, closed=c.at(0, .6, .7))
    a = c.at(0, .2)
    c.text(664, 120, 'Closing it ends the command', 20, 's', a=a)
    c.para(664, 156, 'The page holds a WebSocket open. When the last one closes, render prints its final event and exits.', 20, 'r', 540, a=a)
    b = c.at(1)
    c.text(664, 280, 'What the agent does next', 20, 's', a=b)
    c.text(664, 316, 'name is “approve”: go ahead', 20, a=b)
    c.text(664, 348, 'name is “reject”: stop', 20, a=b)
    c.text(664, 380, 'no signal before “closed”: ask again', 20, a=b)
    log(c, 480, [(jsonl('served'), .55, DARKTEXT), (jsonl('signal'), .75, '#7fd6c8'), (jsonl('closed'), c.at(0, 1.2), '#f0b98d')], 116)


def proof(c):
    c.title('How to tell it worked', 'Checks made by checks/run_example.ts on our run')
    r = RUN_LOG['refused']
    rows = [('Address is on this computer only', URL, 0), ('Page showed the heading and two buttons', 'Cancel, Run it', 0),
            ('Exactly one signal arrived', 'approve', 0), ('A post without the session token was refused', f'{r["status"]} {r["body"]}', 1),
            ('Last event says why it ended', 'closed, reason: window', 1), ('Command finished cleanly', f'exit code {RUN_LOG["exitCode"]}', 1)]
    for i, (s, v, cue) in enumerate(rows):
        y, a = 146 + i * 70, c.at(cue, .25 * (i % 3))
        c.check(82, y + 14, a)
        c.text(110, y, s, 22, 'm', a=a)
        c.text(1216, y + 1, v, 19, 'c', BRAND, a, anchor='r')
        c.line([(64, y + 48), (1216, y + 48)], LINE, 1.5, a)
    c.source('Recorded in evidence/example_run.json')


def limits(c):
    c.title('If something looks wrong')
    for i, (h, s) in enumerate([('Blank page', 'The page loads React and Tailwind from public CDNs. Check your connection.'),
                                ('Connection refused', 'The command has ended. Start it with nohup, in the background.'),
                                ('No signal line', 'Reopen the address from the latest served event. Old pages hold an old token.')]):
        y, a = 130 + i * 104, c.at(0, .3 * i)
        c.rect(64, y, 1152, 88, SURFACE, LINE, a=a)
        c.text(88, y + 14, h, 22, 's', WARN, a, SURFACE)
        c.text(88, y + 48, s, 19, a=a, on=SURFACE)
    a = c.at(1)
    c.text(64, 468, 'Not tested here', 20, 's', a=a)
    c.text(64, 500, 'Loading from the live CDNs, Tailwind styling, and Chrome opening by itself.', 19, 'r', MUTED, a)
    c.text(64, 530, f'Tested with {RUN_LOG["chrome"].replace(" for Testing", "")}, headless, on Linux.', 19, 'r', MUTED, a)


VIDEO = Video('product', 'smithers-webui: ask before you run it', [
    Scene(opening, 'Your agent wants to run a database migration. Here is how it can ask you first.'),
    Scene(setup, 'Clone the repository and install its dependencies with Bun.', 'We use the main branch, because the npm package is still the May release.'),
    Scene(document, 'The question is one short document. It starts by importing buttons and a signal function.',
          'The middle is ordinary Markdown: what changes, how long, and how to undo it.',
          'Each button sends a named signal when someone clicks it.'),
    Scene(render, 'Pipe the document into the render command. It answers with a local address.',
          'Open that address in a browser to see the question.'),
    Scene(click, 'The question appears as a page, with the facts above the buttons.',
          'Click “Run it”, and an approve signal appears in the command output.'),
    Scene(close, 'Close the window. The command prints a closed event and stops.', 'The agent reads the signal name and decides what to do.'),
    Scene(proof, 'In our run the page rendered, and one click produced exactly one signal.',
          'A post without the session token got a 403, and the command exited with code zero.'),
    Scene(limits, 'If the page stays blank, check your connection first: its scripts come from public CDNs.',
          'We tested the full loop, but with React served locally, not from the live CDNs.', hold=1.0),
])
