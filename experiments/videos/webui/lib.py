"""Small drawing kit: 2x supersampled Pillow frames, timed captions, layout checks."""
import functools, json, math, pathlib, re
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent
W, H, S, FPS = 1280, 720, 2, 24
CAP_TOP = 628  # the caption band starts here; scenes must stay above it

# Colours follow the design tokens in the project's src/shell.ts.
PAPER, SURFACE, WASH = '#f7f4ee', '#fffefa', '#ebe8de'
INK, MUTED, LINE, RULE = '#211d18', '#665f54', '#d6d5cb', '#89877d'
BRAND, WARN, DANGER, RUN, RAN = '#0f766e', '#9f481c', '#bc3036', '#6140cb', '#34597d'
DARK, DARKTEXT = '#15201e', '#ece7db'

FONT_FILES = {
    'r': 'opentype/inter/Inter-Regular.otf', 'm': 'opentype/inter/Inter-Medium.otf',
    's': 'opentype/inter/Inter-SemiBold.otf', 'b': 'opentype/inter/InterDisplay-Bold.otf',
    'c': 'truetype/dejavu/DejaVuSansMono.ttf', 'cb': 'truetype/dejavu/DejaVuSansMono-Bold.ttf',
}


def evidence(name):
    return json.loads((ROOT / 'evidence' / f'{name}.json').read_text())


@functools.lru_cache(None)
def font(kind, size):
    return ImageFont.truetype(f'/usr/share/fonts/{FONT_FILES[kind]}', round(size * S))


@functools.lru_cache(None)
def width(text, size, kind='r'):
    return font(kind, size).getlength(text) / S


@functools.lru_cache(4096)
def mix(fg, bg, a):
    f, b = (tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in (fg, bg))
    return tuple(round(y + (x - y) * a) for x, y in zip(f, b))


def ease(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


def wrap(text, size, kind, maxw):
    lines, cur = [], ''
    for word in text.split():
        trial = f'{cur} {word}'.strip()
        if cur and width(trial, size, kind) > maxw:
            lines.append(cur)
            cur = word
        else:
            cur = trial
    return lines + [cur]


class LayoutError(Exception):
    pass


class Canvas:
    """One frame. `a` is opacity against the flat colour `on` behind the element."""

    def __init__(self, scene, t):
        self.scene, self.t = scene, t
        self.im = Image.new('RGB', (W * S, H * S), PAPER)
        self.d = ImageDraw.Draw(self.im)
        self.boxes = []

    # --- time -------------------------------------------------------------
    def at(self, cue, delay=0.0, dur=0.5):
        """Eased 0..1 progress of an animation starting `delay` s after caption `cue`."""
        return ease((self.t - self.scene.cues[cue] - delay) / dur)

    def lin(self, cue, delay=0.0, dur=1.0):
        return min(1.0, max(0.0, (self.t - self.scene.cues[cue] - delay) / dur))

    # --- drawing ----------------------------------------------------------
    def text(self, x, y, s, size=20, kind='r', fill=INK, a=1.0, on=PAPER, anchor='l', maxw=None, track=True):
        if a <= 0.01 or not s:
            return
        w = width(s, size, kind)
        x0 = x - (w if anchor == 'r' else w / 2 if anchor == 'm' else 0)
        limit = CAP_TOP if track else H
        if x0 < 24 or x0 + w > W - 24 or y < 16 or y + size * 1.2 > limit or (maxw and w > maxw + 0.5):
            raise LayoutError(f'{self.scene.name} t={self.t:.2f}: clipped {s!r} at {x0:.0f}..{x0 + w:.0f}, y={y:.0f}, max {maxw}')
        self.d.text((x0 * S, y * S), s, font=font(kind, size), fill=mix(fill, on, a))
        if track and a > 0.5 and s.strip():
            self.boxes.append((x0, y + size * 0.2, x0 + w, y + size * 1.02, s))

    def para(self, x, y, s, size=20, kind='r', maxw=500, lead=1.4, **k):
        for i, line in enumerate(wrap(s, size, kind, maxw)):
            self.text(x, y + i * size * lead, line, size, kind, **k)

    def rect(self, x, y, w, h, fill=SURFACE, outline=None, r=10, a=1.0, on=PAPER, lw=1.5):
        if a <= 0.01 or w <= 0 or h <= 0:
            return
        r = min(r, w / 2, h / 2)
        self.d.rounded_rectangle([x * S, y * S, (x + w) * S, (y + h) * S], r * S,
                                 fill=mix(fill, on, a) if fill else None,
                                 outline=mix(outline, on, a) if outline else None, width=round(lw * S))

    def line(self, pts, fill=RULE, lw=2, a=1.0, on=PAPER):
        if a > 0.01:
            self.d.line([(x * S, y * S) for x, y in pts], fill=mix(fill, on, a), width=round(lw * S), joint='curve')

    def dot(self, x, y, r, fill=BRAND, a=1.0, on=PAPER, outline=None, lw=2):
        if a > 0.01 and r > 0:
            self.d.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S],
                           fill=mix(fill, on, a) if fill else None,
                           outline=mix(outline, on, a) if outline else None, width=round(lw * S))

    def arrow(self, x0, y0, x1, y1, fill=RULE, lw=2, p=1.0, on=PAPER):
        """Arrow drawn to fraction `p` of its length."""
        if p <= 0.02:
            return
        x1, y1 = x0 + (x1 - x0) * p, y0 + (y1 - y0) * p
        ang = math.atan2(y1 - y0, x1 - x0)
        h = 9
        self.line([(x0, y0), (x1 - math.cos(ang) * 6, y1 - math.sin(ang) * 6)], fill, lw, on=on)
        self.d.polygon([(x1 * S, y1 * S)] + [((x1 - h * math.cos(ang + s)) * S, (y1 - h * math.sin(ang + s)) * S)
                                              for s in (-0.5, 0.5)], fill=mix(fill, on, 1))

    def check(self, x, y, a=1.0, ok=True, on=PAPER):
        self.dot(x, y, 12 * a, BRAND if ok else MUTED, a, on)
        if ok:
            self.line([(x - 5, y), (x - 1, y + 4), (x + 6, y - 5)], SURFACE, 2.5, a, BRAND)
        else:
            self.line([(x - 5, y), (x + 5, y)], SURFACE, 2.5, a, MUTED)

    # --- composite parts --------------------------------------------------
    def title(self, s, sub=None):
        self.text(64, 40, s, 34, 'b')
        if sub:
            self.text(64, 88, sub, 18, 'r', MUTED)

    def source(self, s):
        self.text(64, 596, s, 15, 'r', MUTED)

    def panel(self, x, y, w, h, label=None, a=1.0):
        self.rect(x, y, w, h, SURFACE, LINE, a=a)
        if label:
            self.text(x + 18, y + 12, label, 15, 'm', MUTED, a, SURFACE, maxw=w - 36)

    def code(self, x, y, w, lines, size=16, start=None, label=None, focus=None, f=1.0, shown=None, lead=1.55):
        """Code card. `focus` is a set of 0-based lines kept bright as `f` goes to 1."""
        top = 40 if label else 14
        self.rect(x, y, w, top + len(lines) * size * lead + 12, DARK, r=10)
        if label:
            self.text(x + 18, y + 12, label, 14, 'm', '#a9b8b2', on=DARK, maxw=w - 36)
        gut = 46 if start is not None else 0
        for i, s in enumerate(lines[:shown]):
            yy = y + top + i * size * lead
            hot = focus is not None and i in focus
            if hot:
                self.rect(x + 6, yy - 2, w - 12, size * lead, '#28403b', r=4, a=f, on=DARK)
            bg = '#28403b' if hot and f > 0.5 else DARK
            alpha = 1 - 0.5 * f if focus is not None and not hot else 1
            if start is not None:
                self.text(x + 48, yy, str(start + i), size - 2, 'c', '#7d918a', alpha, bg, 'r')
            if s.strip():
                self._code_line(x + 18 + gut, yy, s, size, alpha, bg, w - 36 - gut)

    KEY = re.compile(r"('[^']*'|\"[^\"]*\"|\b(?:import|from|export|function|const|let|for|if|return|yield|await|throw|of|type)\b)")

    def _code_line(self, x, y, s, size, a, bg, maxw):
        if width(s, size, 'c') > maxw + 0.5:
            raise LayoutError(f'{self.scene.name}: code too wide by {width(s, size, "c") - maxw:.0f}: {s!r}')
        cw = width('0', size, 'c')
        col = 0
        for part in self.KEY.split(s):
            if part.strip():
                c = '#f0b98d' if part[0] in '\'"' else '#7fd6c8' if self.KEY.fullmatch(part) else DARKTEXT
                lead = len(part) - len(part.lstrip())
                self.d.text(((x + (col + lead) * cw) * S, y * S), part.strip(), font=font('c', size), fill=mix(c, bg, a))
            col += len(part)
        n = len(s) - len(s.lstrip())
        if a > 0.5:
            self.boxes.append((x + n * cw, y + size * 0.2, x + len(s) * cw, y + size * 1.02, s))

    def overlaps(self):
        out = []
        for i, p in enumerate(self.boxes):
            for q in self.boxes[i + 1:]:
                if min(p[2], q[2]) - max(p[0], q[0]) > 1 and min(p[3], q[3]) - max(p[1], q[1]) > 1:
                    out.append((p[4], q[4]))
        return out


def caption_seconds(text):
    """Reading time: about 17 characters a second, never under 3.4 s."""
    return round(max(3.4, len(text) / 17 + 0.5) * FPS) / FPS


class Scene:
    def __init__(self, fn, *captions, hold=0.0):
        self.fn, self.name, self.captions = fn, fn.__name__, captions
        self.cues, t = [], 0.0
        for c in captions:
            self.cues.append(t)
            t += caption_seconds(c)
        self.dur = t + round(hold * FPS) / FPS


class Video:
    def __init__(self, name, title, scenes):
        self.name, self.title, self.scenes = name, title, scenes
        self.starts, t = [], 0.0
        for s in scenes:
            self.starts.append(t)
            t += s.dur
        self.dur = t
        self.frames = round(t * FPS)

    def cues(self):
        """(start, end, text) for every caption; the last one of a scene holds to its end."""
        for s, t0 in zip(self.scenes, self.starts):
            ends = s.cues[1:] + [s.dur]
            for a, b, text in zip(s.cues, ends, s.captions):
                yield t0 + a, t0 + b, text

    def canvas(self, t):
        i = max(k for k, s in enumerate(self.starts) if s <= t + 1e-6)
        s = self.scenes[i]
        c = Canvas(s, t - self.starts[i])
        s.fn(c)
        bad = c.overlaps()
        if bad:
            raise LayoutError(f'{self.name}/{s.name} t={t:.2f}: overlapping text {bad[:3]}')
        # soft cut: the first moments of a scene fade up from paper
        k = ease(c.t / 0.35)
        if k < 1 and i:
            c.im = Image.blend(Image.new('RGB', c.im.size, PAPER), c.im, k)
            c.d = ImageDraw.Draw(c.im)
        text = [x for x, start in zip(s.captions, s.cues) if start <= c.t + 1e-6][-1]
        self._caption(c, text)
        c.d.rectangle([0, (H - 4) * S, W * S * t / self.dur, H * S], fill=BRAND)
        return c

    def _caption(self, c, text):
        c.d.rectangle([0, CAP_TOP * S, W * S, H * S], fill=INK)
        lines = wrap(text, 23, 'm', 1080)
        if len(lines) > 2:
            raise LayoutError(f'caption over two lines: {text!r}')
        y = CAP_TOP + (H - 4 - CAP_TOP - 31 * len(lines)) / 2
        for i, l in enumerate(lines):
            c.text(W / 2, y + i * 31, l, 23, 'm', '#fffefa', on=INK, anchor='m', track=False)

    def frame(self, n):
        return self.canvas(n / FPS).im.reduce(S)

    def vtt(self):
        def ts(x):
            ms = round(x * 1000)
            return f'{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02}.{ms % 1000:03}'
        out = ['WEBVTT', '']
        for n, (a, b, text) in enumerate(self.cues(), 1):
            out += [str(n), f'{ts(a)} --> {ts(b)}', *wrap(text, 23, 'm', 1080), '']
        return '\n'.join(out)
