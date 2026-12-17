#!/usr/bin/env python3
"""Regenerate the SheepTrack logo files from the hand-drawn geometry below.

Writes docs/brand/{logo-mark,logo,logo-mono}.svg and apps/dashboard/public/{favicon.svg,favicon-32.png,apple-touch-icon.png}.
Needs: python3 with fontTools + brotli (pip install fonttools brotli), rsvg-convert (librsvg),
and `pnpm install` done (Inter Variable comes from @fontsource-variable/inter).
Run from anywhere: python3 docs/brand/build.py
"""
import pathlib, subprocess, tempfile
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

ROOT = pathlib.Path(__file__).resolve().parents[2]
FONT = ROOT / 'apps/dashboard/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'

# Mark: a trail of two cloven hoofprints, keep in sync with apps/dashboard/src/app/ui/logo.ts. Grid in BRAND.md.
REAR = ('<path d="M17 30V54A5 5 0 0 1 7 54A33.8 33.8 0 0 1 17 30Z"/>'
        '<path d="M21 28V52A5 5 0 0 0 31 52A33.8 33.8 0 0 0 21 28Z"/>')
FRONT = ('<path d="M43 7V31A5 5 0 0 1 33 31A33.8 33.8 0 0 1 43 7Z"/>'
         '<path d="M47 5V29A5 5 0 0 0 57 29A33.8 33.8 0 0 0 47 5Z"/>')
CLAWS = REAR + FRONT
GRID = """<!--
  SheepTrack mark: two cloven hoofprints in stride, the track a sheep leaves. Grid 64 x 64 u.
  Claw = straight inner edge (24 u) + heel half-circle (r 5 = w/2, w = 10) + outer arc R 33.8, tangent to the heel and
  meeting the tip: R = (w^2 + h^2) / 2w with h = 24. Gap 4 u, inner edges parallel; the left claw sits 2 u back.
  Prints are identical, centred on x = 19 and x = 45 (tips y 28 and 5): one step = +26 x, -23 y.
  Optical box 7..57 x 5..59, centred on 32,32. Four paths, four segments each.
-->"""
MARK_L, MARK_D = '#007c80', '#3ed6d0'   # teal accent, --primary light / dark
INK_L, INK_D = '#000000', '#ffffff'     # --text light / dark
WEIGHT, TRACK, CAP = 600, -0.01, 26     # Inter weight, tracking (em), cap height (grid units)
TEXT_X, PAD = 71, 6                     # wordmark start (mark right edge 57 + 14), right padding


def outline(text):
    """Text -> one SVG path (font units, y up flipped, baseline 0), with GPOS pair kerning and tracking."""
    f = instantiateVariableFont(TTFont(FONT), {'wght': WEIGHT})
    cmap, gs, upm = f.getBestCmap(), f.getGlyphSet(), f['head'].unitsPerEm
    names = [cmap[ord(c)] for c in text]

    def kern(a, b):
        total = 0
        for lk in f['GPOS'].table.LookupList.Lookup:
            for st in lk.SubTable:
                if lk.LookupType == 9: st = st.ExtSubTable
                if getattr(st, 'LookupType', lk.LookupType) != 2 or a not in st.Coverage.glyphs: continue
                if st.Format == 1:
                    for pv in st.PairSet[st.Coverage.glyphs.index(a)].PairValueRecord:
                        if pv.SecondGlyph == b and pv.Value1: total += getattr(pv.Value1, 'XAdvance', 0) or 0; break
                else:
                    v = st.Class1Record[st.ClassDef1.classDefs.get(a, 0)].Class2Record[st.ClassDef2.classDefs.get(b, 0)].Value1
                    if v: total += getattr(v, 'XAdvance', 0) or 0
                break  # first subtable covering the glyph wins within a lookup
        return total

    pen, x = SVGPathPen(gs, ntos=lambda v: f'{v:.0f}'), 0.0
    for i, n in enumerate(names):
        gs[n].draw(TransformPen(pen, (1, 0, 0, -1, x, 0)))
        x += gs[n].width + (track := TRACK * upm) + (kern(n, names[i + 1]) if i + 1 < len(names) else 0)
    return pen.getCommands(), x - track, f['OS/2'].sCapHeight


def svg(w, body, style=''):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} 64" role="img" aria-labelledby="t">'
            f'<title id="t">SheepTrack</title>{style}{body}</svg>\n')


def main():
    d, width, cap_h = outline('SheepTrack')
    k = CAP / cap_h
    word = f'<path transform="translate({TEXT_X} {32 + CAP / 2:g}) scale({k:.6f})" d="{d}"/>'
    W = round(TEXT_X + width * k + PAD)
    mark_css = f'.m{{fill:{MARK_L}}}@media (prefers-color-scheme:dark){{.m{{fill:{MARK_D}}}}}'
    both_css = f'.m{{fill:{MARK_L}}}.w{{fill:{INK_L}}}@media (prefers-color-scheme:dark){{.m{{fill:{MARK_D}}}.w{{fill:{INK_D}}}}}'

    brand, pub = ROOT / 'docs/brand', ROOT / 'apps/dashboard/public'
    (brand / 'logo-mark.svg').write_text(svg(64, f'{GRID}<g class="m">{CLAWS}</g>', f'<style>{mark_css}</style>'))
    (brand / 'logo.svg').write_text(svg(W, f'<g class="m">{CLAWS}</g><g class="w">{word}</g>', f'<style>{both_css}</style>'))
    (brand / 'logo-mono.svg').write_text(svg(W, f'<g fill="currentColor">{CLAWS}{word}</g>'))
    (pub / 'favicon.svg').write_text(svg(64, f'<g class="m">{CLAWS}</g>', f'<style>{mark_css}</style>'))

    # PNG fallbacks: white mark on a teal tile (5.0:1), readable on any tab bar or home screen (iOS masks the corners itself).
    with tempfile.TemporaryDirectory() as tmp:
        for name, size, rx in (('favicon-32.png', 32, 14), ('apple-touch-icon.png', 180, 0)):
            src = pathlib.Path(tmp) / 'tile.svg'
            src.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="{rx}" fill="{MARK_L}"/>'
                           f'<g fill="#fff" transform="translate(32 32) scale(.8) translate(-32 -32)">{CLAWS}</g></svg>')
            subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), str(src), '-o', str(pub / name)], check=True)
    print(f'logo.svg width {W}')


if __name__ == '__main__':
    main()
