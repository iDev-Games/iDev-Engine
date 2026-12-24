"""Cut the reference sheet (marksman-ref.png: top, left and right profile of the Marksman) into a clean comparison sheet for `inspect --refs`.

The grid lines of the sheet and the muzzle of the three-quarter view that pokes into the right-profile crop would stretch the silhouettes, so thin lines are removed (a 3x3
opening) and the stray corner is blanked; the top view is rotated so the muzzle points DOWN, like the inspector's top view. Prints the --refs string.
    python tools/fixtures/marksman-sheet.py
"""
from PIL import Image
import numpy as np
import os
here = os.path.dirname(os.path.abspath(__file__))
src = Image.open(os.path.join(here, 'marksman-ref.png')).convert('RGB')
a = np.array(src).astype(int)
lum = a.mean(axis=2)

def clean(box, blank=None):
    x0, y0, x1, y1 = box
    sub = lum[y0:y1, x0:x1]
    m = sub < 200
    if blank:                                         # (x0, y0, x1, y1) in sheet pixels to clear
        bx0, by0, bx1, by1 = blank
        m[by0 - y0:by1 - y0, bx0 - x0:bx1 - x0] = False
    def er(m):
        e = m.copy()
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1): e &= np.roll(np.roll(m, dy, 0), dx, 1)
        return e
    def di(m):
        d = m.copy()
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1): d |= np.roll(np.roll(m, dy, 0), dx, 1)
        return d
    o = di(di(er(er(m))))
    out = np.full(sub.shape + (3,), 255, dtype=np.uint8)
    out[o] = a[y0:y1, x0:x1][o]
    return Image.fromarray(out)

L = clean((40, 232, 818, 442))
R = clean((40, 478, 818, 684), blank=(690, 612, 818, 684))
T = clean((40, 58, 818, 168)).rotate(90, expand=True, fillcolor=(255, 255, 255))
W = max(L.width, R.width, T.width) + 40
gap = 30
H = L.height + R.height + T.height + gap * 4
sheet = Image.new('RGB', (W, H), (255, 255, 255))
y = gap
boxes = {}
for name, im in (('left', L), ('right', R), ('top', T)):
    sheet.paste(im, (20, y)); boxes[name] = (20, y, 20 + im.width, y + im.height); y += im.height + gap
sheet.save(os.path.join(here, 'marksman-ref-sheet.png'))
print(';'.join(f"{n}@{b[0]/W:.4f},{b[1]/H:.4f},{b[2]/W:.4f},{b[3]/H:.4f}" for n, b in boxes.items()))
