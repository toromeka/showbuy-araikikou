"""帳票用の「斜線の無い0」だけのフォント（SlipZero）を作る。

IPAゴシック（ipag.ttf）の半角「0」は斜線入り。その外側の輪郭を、内側（斜線で2つに分かれた穴）の
外接範囲に縮めた輪郭で穴を作り直し、斜線を取り除く。文字幅・線の太さ・高さは元のIPAゴシックのまま。
「0」だけの小さなフォントにして、CSSの unicode-range: U+0030 でIPAゴシックの前に置いて使う。
IPAフォントライセンスv1.0 に従い、名前に「IPA」を含めない（public/fonts/IPA_Font_License_v1.0.txt）。

  pip install fonttools
  python3 scripts/make_slip_zero_font.py /usr/share/fonts/opentype/ipafont-gothic/ipag.ttf public/fonts/slip-zero.ttf
  （その後 src/lib/print/slip-zero-font.ts の base64 も作り直す: 末尾の出力を参照）
"""

import base64
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables import ttProgram
from fontTools.ttLib.tables._g_l_y_f import GlyphCoordinates

src, dst = sys.argv[1], sys.argv[2]
f = TTFont(src)
gname = f.getBestCmap()[0x30]
glyf = f["glyf"]
gl = glyf[gname]
coords, ends, flags = gl.getCoordinates(glyf)
assert len(ends) == 3, "外側の輪郭1つ＋斜線で分かれた穴2つ を想定"
outer = list(coords[: ends[0] + 1])
oflags = list(flags[: ends[0] + 1])
hole = list(coords[ends[0] + 1 :])
ox0, ox1 = min(p[0] for p in outer), max(p[0] for p in outer)
oy0, oy1 = min(p[1] for p in outer), max(p[1] for p in outer)
ix0, ix1 = min(p[0] for p in hole), max(p[0] for p in hole)
iy0, iy1 = min(p[1] for p in hole), max(p[1] for p in hole)


def shrink(p):
    return (
        round(ix0 + (p[0] - ox0) * (ix1 - ix0) / (ox1 - ox0)),
        round(iy0 + (p[1] - oy0) * (iy1 - iy0) / (oy1 - oy0)),
    )


inner = [shrink(p) for p in outer][::-1]  # 穴は逆回り
gl.coordinates = GlyphCoordinates(outer + inner)
gl.endPtsOfContours = [len(outer) - 1, len(outer) * 2 - 1]
gl.flags = bytearray(oflags + oflags[::-1])
gl.numberOfContours = 2
gl.program = ttProgram.Program()
gl.program.fromBytecode(b"")
gl.recalcBounds(glyf)

opts = subset.Options()
opts.hinting = False
opts.name_IDs = []
opts.notdef_outline = True
opts.layout_features = []
sub = subset.Subsetter(opts)
sub.populate(unicodes=[0x30])
sub.subset(f)

name = f["name"]
name.names = []
for nid, val in [
    (0, 'Derived from IPAGothic (IPA Font License Agreement v1.0). Glyph "0" only, slash removed.'),
    (1, "SlipZero"),
    (2, "Regular"),
    (3, "SlipZero-Regular"),
    (4, "SlipZero"),
    (5, "Version 1.0"),
    (6, "SlipZero-Regular"),
]:
    name.setName(val, nid, 3, 1, 0x409)
f.save(dst)
print(base64.b64encode(open(dst, "rb").read()).decode())
