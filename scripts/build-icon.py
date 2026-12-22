"""
Writes src/app/icon.svg, the tab icon: the "R." monogram. The R is DM Sans
(weight 500, optical size 40) in #265944, drawn as an outline because tab
icons do not load web fonts; the full stop is the wordmark's pen-dot diamond
(src/components/Logo.tsx) in #6BA688; both sit on a #CADDD2 rounded square.
Then run scripts/build-icon.mjs for favicon.ico and apple-icon.png.

    python3 -m pip install "fonttools[woff]"
    python3 scripts/build-icon.py
"""
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen

font_path = 'node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-opsz-normal.woff2'
out_svg = 'src/app/icon.svg'
inst = instantiateVariableFont(TTFont(font_path), {'wght': 500, 'opsz': 40}, inplace=False)
gs = inst.getGlyphSet()
R = gs[inst.getBestCmap()[ord('R')]]
bp = BoundsPen(gs); R.draw(bp)
rx0, ry0, rx1, ry1 = bp.bounds            # font units, y up; cap height 700
CAP = 700.0

# The wordmark's full stop (src/components/Logo.tsx), in its own units (cap height 53.2, y down),
# placed after the R with the wordmark's gap (4 units), scaled to this font's cap height.
k = CAP / 53.2
dot_src = [(358.84, -7.04), (366.84, -14.0), (373.64, -6.16), (365.65, 0.8)]
gap = 4.0 * k
x_start = rx1 + gap
dot = [(x_start + (x - 358.84) * k, -y * k) for x, y in dot_src]   # y up

# Fit: the R and its dot centred in the box, the cap height centred vertically.
BOX = 512.0
left = rx0
right = max(p[0] for p in dot)
width = right - left
s = 0.62 * BOX / width                    # the pair spans 62% of the box
tx = (BOX - width * s) / 2 - left * s
ty = BOX / 2 + (CAP / 2) * s              # y up -> y down: y' = ty - y*s

def T(x, y):
    return (round(tx + x * s, 2), round(ty - y * s, 2))

pen = SVGPathPen(gs, ntos=lambda v: ('%.2f' % v).rstrip('0').rstrip('.'))
R.draw(TransformPen(pen, (s, 0, 0, -s, tx, ty)))
r_path = pen.getCommands()
d = 'M' + 'L'.join('%s %s' % T(x, y) for x, y in dot) + 'Z'

def svg(rounded):
    # build-icon.mjs drops rx for the Apple icon, which iOS rounds itself.
    rect = '<rect width="512" height="512" rx="104" fill="#CADDD2"/>' if rounded else '<rect width="512" height="512" fill="#CADDD2"/>'
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
            + rect
            + f'<path fill="#265944" d="{r_path}"/>'
            + f'<path fill="#6BA688" d="{d}"/>'
            + '</svg>\n')

open(out_svg, 'w').write(svg(True))
print('scale', round(s, 4), 'cap px in 512:', round(CAP * s, 1), 'pair width px:', round(width * s, 1))
print('margins x:', round(tx + left * s, 1), 'top:', round(ty - CAP * s, 1), 'bottom:', round(BOX - ty, 1))
