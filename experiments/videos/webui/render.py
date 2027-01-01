#!/usr/bin/env python3
"""Render the videos.

  python3 render.py state|product|engineering [--out DIR]   full MP4
  python3 render.py state --still 12.5 --out DIR            one PNG at 12.5 s
  python3 render.py state --sheet --out DIR                 contact sheet, one frame per caption
  python3 render.py --captions                              rewrite captions/*.vtt
"""
import argparse, importlib, pathlib, subprocess
from PIL import Image
from lib import FPS, H, ROOT, W

NAMES = ['state', 'product', 'engineering']


def load(name):
    return importlib.import_module(name).VIDEO


def write_captions():
    (ROOT / 'captions').mkdir(exist_ok=True)
    for n in NAMES:
        (ROOT / 'captions' / f'{n}.vtt').write_text(load(n).vtt(), encoding='utf-8')


def encode(v, out):
    vtt = ROOT / 'captions' / f'{v.name}.vtt'
    if vtt.read_text(encoding='utf-8') != v.vtt():
        raise SystemExit(f'{vtt} is stale: run render.py --captions')
    path = out / f'webui-{v.name}.mp4'
    cmd = ['ffmpeg', '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
           '-i', str(vtt), '-map', '0:v', '-map', '1:s', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
           '-threads', '1', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-colorspace', 'bt709',
           '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng',
           '-disposition:s:0', '0', '-movflags', '+faststart', '-metadata', f'title={v.title}', '-t', f'{v.dur:.6f}', str(path)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for n in range(v.frames):
        p.stdin.write(v.frame(n).tobytes())
    p.stdin.close()
    if p.wait():
        raise SystemExit('ffmpeg failed')
    print(path, f'{v.dur:.2f}s', v.frames, 'frames')


def sheet(v, out):
    ims = [v.canvas(b - 0.25).im.resize((640, 360), Image.LANCZOS) for _, b, _ in v.cues()]
    im = Image.new('RGB', (1290, 370 * ((len(ims) + 1) // 2)), 'white')
    for i, x in enumerate(ims):
        im.paste(x, (650 * (i % 2), 370 * (i // 2)))
    im.save(out / f'{v.name}-sheet.png')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('name', nargs='?', choices=NAMES)
    ap.add_argument('--out', type=pathlib.Path, default=ROOT / 'out')
    ap.add_argument('--still', type=float)
    ap.add_argument('--sheet', action='store_true')
    ap.add_argument('--captions', action='store_true')
    o = ap.parse_args()
    if o.captions:
        write_captions()
    if o.name:
        o.out.mkdir(parents=True, exist_ok=True)
        v = load(o.name)
        if o.still is not None:
            v.canvas(o.still).im.reduce(2).save(o.out / f'{v.name}-{o.still:g}.png')
        elif o.sheet:
            sheet(v, o.out)
        else:
            encode(v, o.out)
