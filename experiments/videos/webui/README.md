# smithers-webui videos

Three silent, captioned explainers about smithers-webui at commit `2874d52497dae7ae7b310ef4c027b4d6e2dd00b2`.

| Video | Source | Story |
| --- | --- | --- |
| State | `state.py` | How far the project has come, how much it is used, and what else exists |
| Product | `product.py` | An approval request, from document to exit code |
| Engineering | `engineering.py` | One `POST /__signal__`, followed from click to printed line |

Captions are burned in, stored as an MP4 text track (off by default), and written to `captions/*.vtt` for a later voiceover.

## Render

Needs Python 3.10+, Pillow (`requirements.txt`), and ffmpeg with libx264. It also needs the Inter and DejaVu Sans Mono fonts
under `/usr/share/fonts` (Debian: `fonts-inter`, `fonts-dejavu`). To use other font files, edit `FONT_FILES` in `lib.py`.

```sh
python3 render.py --captions                  # after any caption edit
python3 render.py state --out out             # also: product, engineering
python3 render.py state --sheet --out out     # contact sheet, one frame per caption
python3 checks/check.py --movies out --repo /path/to/webui
```

Built with Python 3.13.18, Pillow 13.0.0 and ffmpeg 6.1.1.

## Refresh the evidence

Every figure on screen comes from `evidence/`. `SOURCES.md` lists where each file came from. To run the product example again:

```sh
mkdir -p /tmp/webui-profile    # use a new, empty Chrome profile directory for each run
bun checks/run_example.ts /path/to/webui /usr/bin/google-chrome /tmp/webui-profile evidence/example_run.json
```

The checkout needs `bun install` first. Set `OFFLINE_CDN=1` where esm.sh is blocked. The page then gets React from the
checkout's `node_modules` and runs without Tailwind styling. The recorded run used that mode.

Captions quote some figures. If you refresh the evidence, `checks/check.py` fails until those captions agree.
