#!/usr/bin/env python3
"""Check the videos.

  python3 checks/check.py [--movies DIR] [--repo CHECKOUT]

Always: every caption, layout and stated figure. --movies: the rendered files. --repo: code excerpts against the source.
"""
import argparse, json, pathlib, re, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from lib import FPS, evidence  # noqa: E402
from render import NAMES, load  # noqa: E402

failed = 0


def report(ok, what):
    global failed
    failed += not ok
    print('ok  ' if ok else 'FAIL', what)


def seconds(ts):
    h, m, s = ts.split(':')
    return int(h) * 3600 + int(m) * 60 + float(s)


def captions(v):
    vtt = (ROOT / 'captions' / f'{v.name}.vtt').read_text(encoding='utf-8')
    report(vtt == v.vtt(), f'{v.name}: sidecar WebVTT matches the burned-in captions')
    cues = [(seconds(a), seconds(b)) for a, b in re.findall(r'([\d:.]+) --> ([\d:.]+)', vtt)]
    gap = max([cues[0][0], v.dur - cues[-1][1]] + [b[0] - a[1] for a, b in zip(cues, cues[1:])])
    report(gap < 0.01 and all(a < b for a, b in cues), f'{v.name}: {len(cues)} cues cover the whole video, largest gap {gap:.3f} s')
    rate = max(len(t) / (b - a) for a, b, t in v.cues())
    report(rate <= 17, f'{v.name}: fastest caption {rate:.1f} characters a second')


def layout(v):
    """Draw four frames a second. Clipped or overlapping text raises LayoutError."""
    n = 0
    for f in range(0, v.frames, FPS // 4):
        v.canvas(f / FPS)
        n += 1
    report(True, f'{v.name}: no clipped or overlapping text in {n} sampled frames')


def figures():
    npm = {p['name']: p for p in evidence('npm')['packages']}
    com, bench = evidence('history')['commits'], {r['name']: r for r in evidence('bench')['results']}
    me = npm['smithers-webui']
    text = {n: ' '.join(t for *_, t in load(n).cues()) for n in NAMES}
    others = [p['weekly'] / me['weekly'] for p in npm.values() if p is not me]
    old = next(c for c in com if c['sha'].startswith('d1f97d6'))
    report(me['weekly'] == 17 and me['dependents'] == 0 and '17 npm downloads' in text['state'], 'state: download caption matches npm evidence')
    report(1750 <= min(others) < 1850 and 750e3 <= max(others) < 850e3, f'state: gap is {min(others):,.0f} to {max(others):,.0f} times')
    report((old['source'], com[-1]['source'], old['tests']) == (714, 1362, 185) and 9500 < com[-1]['tests'] + com[-1]['verification'] < 9600,
           'state: growth captions match git evidence')
    report(sum(c['date'] > '2026-10' for c in com) == 9 and len(com) == 12, 'state: commit counts match git evidence')
    report(all(evidence('example_run')['checks'].values()), 'product: every check of the recorded example passed')
    sig = bench['signal-roundtrip']['median']
    report(round(sig / 1e6, 3) == 0.096 and bench['cli-cold-start']['median'] / sig > 1000, 'engineering: timing captions match benchmark evidence')


def excerpts(repo):
    for k, e in evidence('excerpts').items():
        lines = (repo / e['path']).read_text().splitlines()
        report(lines[e['start'] - 1:][:len(e['lines'])] == e['lines'], f'excerpt {k} matches {e["path"]}:{e["start"]}')


def movie(v, path):
    info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', path]))
    by = {}
    for s in info['streams']:
        by.setdefault(s['codec_type'], []).append(s)
    d = float(info['format']['duration'])
    report(45 <= d <= 90 and abs(d - v.dur) < 0.1, f'{path.name}: {d:.2f} s')
    report('audio' not in by and len(by['video']) == 1, f'{path.name}: one video stream, no audio')
    s = by['video'][0]
    report((s['width'], s['height'], s['r_frame_rate'], s['pix_fmt']) == (1280, 720, f'{FPS}/1', 'yuv420p'), f'{path.name}: 1280x720 at {FPS} fps')
    report(int(s['nb_read_frames']) == v.frames, f'{path.name}: {s["nb_read_frames"]} frames decoded')
    srt = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', path, '-map', '0:s:0', '-f', 'webvtt', '-'], text=True)
    norm = lambda x: re.sub(r'\s+', ' ', x)
    report(all(norm(t) in norm(srt) for *_, t in v.cues()), f'{path.name}: caption track holds every cue')


ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument('--movies', type=pathlib.Path)
ap.add_argument('--repo', type=pathlib.Path)
o = ap.parse_args()
for v in map(load, NAMES):
    captions(v)
    layout(v)
    if o.movies:
        movie(v, o.movies / f'webui-{v.name}.mp4')
figures()
if o.repo:
    excerpts(o.repo)
print(f'{failed} failed' if failed else 'all checks passed')
sys.exit(bool(failed))
