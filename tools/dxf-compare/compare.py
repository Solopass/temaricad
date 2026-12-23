"""Compare two DXF files, by picture and by what is in them.

    pip install "ezdxf[draw]" pymupdf pillow
    python tools/dxf-compare/compare.py original.dxf ours.dxf --out some-folder

Both files are read and drawn by ezdxf, which shares no code with TemariCad. The folder gets
`report.md`, `side.png` (first file left, second right) and `diff.png` (gray: the same, red: only in
the first, blue: only in the second).

--align    the drawings don't share an origin or size: compare them fitted to the same frame
--scale N  model size over paper size (48 for 1/4" = 1'-0"), so line weights look as they plot
--sheet S  compare this paper-space sheet instead of the model
"""
import argparse
import collections
import io
import math
import os

import ezdxf
from ezdxf import bbox, colors, recover
from ezdxf.addons.drawing import Frontend, RenderContext, config, layout, pymupdf
from ezdxf.math import BoundingBox2d
from PIL import Image, ImageChops, ImageDraw, ImageFont

MM = {0: 1.0, 1: 25.4, 2: 304.8, 4: 1.0, 5: 10.0, 6: 1000.0}


def read(path):
    problems = []
    try:
        ezdxf.readfile(path)
    except (ezdxf.DXFError, ValueError) as err:
        problems = [f"needed repair to open: {err}"]
    # The repairing reader also decodes \\U+XXXX characters, which the plain one leaves as they are.
    doc, aud = recover.readfile(path)
    problems += [e.message for e in aud.errors]
    aud = doc.audit()
    return doc, problems + [e.message for e in aud.errors] + [e.message for e in aud.fixes]


def true_color(doc, e):
    """The colour an entity shows in, and whether it is its own or its layer's."""
    if e.rgb is not None:
        return "#%02x%02x%02x" % tuple(e.rgb), "own"
    aci = e.dxf.get("color", 256)
    if aci in (0, 256):
        lay = doc.layers.get(e.dxf.layer) if doc.layers.has_entry(e.dxf.layer) else None
        if lay is None:
            return "ACI 7", "layer"
        return ("#%02x%02x%02x" % tuple(lay.rgb)) if lay.rgb else f"ACI {abs(lay.color)}", "layer"
    return "#%02x%02x%02x" % tuple(colors.aci2rgb(aci)), "own"


def weight_of(doc, e):
    w = e.dxf.get("lineweight", -1)
    if w == -1 and doc.layers.has_entry(e.dxf.layer):
        w = doc.layers.get(e.dxf.layer).dxf.get("lineweight", -3)
    return "default" if w < 0 else f"{w / 100:.2f} mm"


def dash_of(doc, e):
    t = e.dxf.get("linetype", "BYLAYER")
    if t.upper() == "BYLAYER" and doc.layers.has_entry(e.dxf.layer):
        t = doc.layers.get(e.dxf.layer).dxf.get("linetype", "Continuous")
    return t.upper()


def walk(ents, depth=0):
    """Entities with blocks opened up."""
    for e in ents:
        yield e
        if e.dxftype() == "INSERT" and depth < 8:
            yield from (a for a in e.attribs if not a.is_invisible)
            try:
                yield from walk(e.virtual_entities(), depth + 1)
            except Exception:  # a block that can't be opened is reported by the audit
                pass
        elif e.dxftype() in ("MULTILEADER", "MLEADER", "ACAD_TABLE") and depth < 8:
            yield from walk(e.virtual_entities(), depth + 1)


def font_of(doc, e):
    name = e.dxf.get("style", "Standard")
    if not doc.styles.has_entry(name):
        return name
    s = doc.styles.get(name)
    ext = s.get_extended_font_data() if hasattr(s, "get_extended_font_data") else ("", False, False)
    return (ext[0] or s.dxf.font or name).lower() + (" bold" if ext[1] else "")


def texts_of(doc, ents, k):
    out = []
    for e in ents:
        t = e.dxftype()
        if t in ("TEXT", "ATTRIB"):
            lines, size, pos = [e.plain_text()], e.dxf.height, (e.dxf.align_point if e.dxf.hasattr("align_point") and e.dxf.get("halign", 0) + e.dxf.get("valign", 0) else e.dxf.insert)
        elif t == "MTEXT":
            lines, size, pos = e.plain_text(split=True), e.dxf.char_height, e.dxf.insert
        else:
            continue
        font = font_of(doc, e)
        for i, line in enumerate(lines):
            if " ".join(line.split()):
                out.append(dict(text=" ".join(line.split()), size=size * k, x=pos.x * k, y=(pos.y - i * size * 1.6) * k, font=font, color=true_color(doc, e)[0], layer=e.dxf.layer))
    return out


def contents(doc, space):
    k = MM.get(doc.units, 1.0)
    top = list(space)
    every = list(walk(top))
    c = collections.Counter
    hatches = [e for e in every if e.dxftype() in ("HATCH", "MPOLYGON")]
    dims = [e for e in top if e.dxftype() == "DIMENSION"]

    def words(d):
        block = d.get_geometry_block()
        drawn = [" ".join(t.plain_text().split()) for t in block if t.dxftype() in ("MTEXT", "TEXT")] if block else []
        return " ".join(drawn) or d.dxf.get("text", "") or f"{d.get_measurement():.4g}"

    return {
        "k": k,
        "texts": texts_of(doc, every, k),
        "tables": {
            "File": {"version": doc.acad_release, "unit": doc.units, "objects": len(top)},
            "Kinds of object": c(e.dxftype() for e in top),
            "Layers": {
                l.dxf.name: ", ".join(filter(None, [("#%02x%02x%02x" % tuple(l.rgb)) if l.rgb else f"ACI {abs(l.color)}", l.dxf.linetype, "off" if l.is_off() else "", "frozen" if l.is_frozen() else "", "no plot" if not l.dxf.get("plot", 1) else "", f"weight {l.dxf.get('lineweight', -3)}"]))
                for l in doc.layers
            },
            "Objects per layer": c(e.dxf.layer for e in top),
            "Colors in use": c(true_color(doc, e)[0] for e in every if e.dxftype() not in ("INSERT", "DIMENSION", "VIEWPORT")),
            "Line weights in use": c(weight_of(doc, e) for e in every if e.dxftype() not in ("INSERT", "DIMENSION", "HATCH", "TEXT", "MTEXT", "VIEWPORT")),
            "Line types in use": c(dash_of(doc, e) for e in every if e.dxftype() not in ("INSERT", "DIMENSION", "HATCH", "TEXT", "MTEXT", "VIEWPORT")),
            "Fonts in use": c(font_of(doc, e) for e in every if e.dxftype() in ("TEXT", "MTEXT", "ATTRIB")),
            "Hatches": c((f"fade {h.gradient.name}" if h.has_gradient_data else h.dxf.pattern_name) for h in hatches),
            "Dimensions": c(words(d) for d in dims),
            "Dimension styles in use": c(d.dxf.get("dimstyle", "Standard") for d in dims),
            "Blocks": c(e.dxf.name for e in every if e.dxftype() == "INSERT"),
            "Groups": {"count": len(doc.groups)},
            "Sheets": {n: f"{doc.layouts.get(n).dxf.paper_width:.0f} x {doc.layouts.get(n).dxf.paper_height:.0f}, {max(0, len(doc.layouts.get(n).query('VIEWPORT')) - 1)} windows" for n in doc.layout_names_in_taborder() if n != "Model"},
        },
    }


def table_diff(name, a, b):
    rows = [(key, a.get(key, "-"), b.get(key, "-")) for key in dict.fromkeys([*a, *b]) if a.get(key) != b.get(key)]
    if not rows:
        return [f"- **{name}**: the same ({len(a)})"]
    out = [f"- **{name}**: {len(rows)} of {len({*a, *b})} differ", "", "  | | first | second |", "  |---|---|---|"]
    out += [f"  | {str(r[0]).replace('|', '/')} | {r[1]} | {r[2]} |" for r in rows[:60]]
    if len(rows) > 60:
        out.append(f"  | and {len(rows) - 60} more | | |")
    return out + [""]


def match_texts(a, b, frame_a, frame_b):
    """Pair equal words, nearest first. `frame` maps to a shared 0..1 frame."""
    left = collections.defaultdict(list)
    for t in b:
        left[t["text"]].append(t)
    missing, pairs = [], []
    for t in a:
        same = left.get(t["text"])
        if not same:
            missing.append(t)
            continue
        p = frame_a(t["x"], t["y"])
        best = min(same, key=lambda s: math.dist(p, frame_b(s["x"], s["y"])))
        same.remove(best)
        pairs.append((t, best, math.dist(p, frame_b(best["x"], best["y"]))))
    return missing, [t for v in left.values() for t in v], pairs


def box_of(space):
    box = bbox.extents(space, fast=True)
    return (box.extmin.x, box.extmin.y, box.extmax.x, box.extmax.y) if box.has_data else (0.0, 0.0, 1.0, 1.0)


def picture(doc, space, box, scale, width):
    """The area `box` (drawing units), drawn on white with plotted line weights."""
    k = MM.get(doc.units, 1.0) / scale
    # A page the renderer can take: big drawings are shrunk, which makes their lines look heavier than they plot.
    k *= min(1.0, 3000 / max((box[2] - box[0]) * k, (box[3] - box[1]) * k, 1e-9))
    w, h = (box[2] - box[0]) * k, (box[3] - box[1]) * k
    out = pymupdf.PyMuPdfBackend()
    cfg = config.Configuration(background_policy=config.BackgroundPolicy.WHITE, lineweight_policy=config.LineweightPolicy.ABSOLUTE, hatching_timeout=30)
    Frontend(RenderContext(doc), out, config=cfg).draw_layout(space)
    # The renderer crops to what it drew unless told the frame.
    page = layout.Page(w, h, layout.Units.mm, margins=layout.Margins.all(0))
    png = out.get_pixmap_bytes(page, fmt="png", settings=layout.Settings(fit_page=False, scale=k), dpi=max(20, round(width / (w / 25.4))), render_box=BoundingBox2d([(box[0], box[1]), (box[2], box[3])]))
    return Image.open(io.BytesIO(png)).convert("RGB")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("first")
    ap.add_argument("second")
    ap.add_argument("--out", default="dxf-compare")
    ap.add_argument("--align", action="store_true")
    ap.add_argument("--scale", type=float, default=1.0)
    ap.add_argument("--sheet")
    ap.add_argument("--width", type=int, default=2400)
    o = ap.parse_args()
    os.makedirs(o.out, exist_ok=True)

    docs, spaces, problems = [], [], []
    for path in (o.first, o.second):
        doc, bad = read(path)
        docs.append(doc)
        problems.append(bad)
        spaces.append(doc.layouts.get(o.sheet) if o.sheet else doc.modelspace())
    c = [contents(d, s) for d, s in zip(docs, spaces)]
    boxes = [box_of(s) for s in spaces]
    if not o.align:
        mm = [[v * x["k"] for v in b] for b, x in zip(boxes, c)]
        both = [min(mm[0][0], mm[1][0]), min(mm[0][1], mm[1][1]), max(mm[0][2], mm[1][2]), max(mm[0][3], mm[1][3])]
        boxes = [tuple(v / x["k"] for v in both) for x in c]
    size = math.hypot(boxes[0][2] - boxes[0][0], boxes[0][3] - boxes[0][1]) or 1.0
    grow = (math.hypot(boxes[1][2] - boxes[1][0], boxes[1][3] - boxes[1][1]) * c[1]["k"]) / (size * c[0]["k"])

    def frame(b, k):
        return lambda x, y: ((x / k - b[0]) / ((b[2] - b[0]) or 1), (y / k - b[1]) / ((b[3] - b[1]) or 1))

    report = [f"# {os.path.basename(o.first)} and {os.path.basename(o.second)}", ""]
    for name, bad in zip(("First", "Second"), problems):
        report.append(f"- {name} file: " + (f"{len(bad)} problems. " + "; ".join(dict.fromkeys(bad[:5])) if bad else "opens without a problem"))
    report += ["", "## Contents", ""]
    for name in c[0]["tables"]:
        report += table_diff(name, c[0]["tables"][name], c[1]["tables"][name])

    missing, extra, pairs = match_texts(c[0]["texts"], c[1]["texts"], frame(boxes[0], c[0]["k"]), frame(boxes[1], c[1]["k"]))
    moved = [p for p in pairs if p[2] > 0.01]
    resized = [p for p in pairs if abs(p[1]["size"] / grow / p[0]["size"] - 1) > 0.03]
    refont = [p for p in pairs if p[0]["font"] != p[1]["font"]]
    recolor = [p for p in pairs if p[0]["color"] != p[1]["color"]]
    report += ["", "## Words", "", f"{len(pairs)} lines of text are in both. Only in the first: {len(missing)}. Only in the second: {len(extra)}. In another place: {len(moved)}. Another size: {len(resized)}. Another font: {len(refont)}. Another color: {len(recolor)}.", ""]
    show = lambda title, rows: [f"### {title}", "", *[f"- {r}" for r in rows[:80]], *([f"- and {len(rows) - 80} more"] if len(rows) > 80 else []), ""] if rows else []
    report += show("Only in the first", [t["text"] for t in missing])
    report += show("Only in the second", [t["text"] for t in extra])
    report += show("Moved (share of the drawing's size)", [f"{p[0]['text']}: {p[2]:.1%}" for p in sorted(moved, key=lambda p: -p[2])])
    report += show("Resized", [f"{p[0]['text']}: {p[0]['size']:.2f} mm, then {p[1]['size']:.2f} mm" for p in resized])

    a, b = (picture(d, s, bx, o.scale, o.width) for d, s, bx in zip(docs, spaces, boxes))
    a = a.resize((o.width, max(1, round(a.height * o.width / a.width))))
    b = b.resize(a.size)
    side = Image.new("RGB", (a.width * 2 + 30, a.height + 50), "white")
    side.paste(a, (0, 50))
    side.paste(b, (a.width + 30, 50))
    pen = ImageDraw.Draw(side)
    font = ImageFont.load_default(28)
    pen.text((8, 8), os.path.basename(o.first), "black", font)
    pen.text((a.width + 38, 8), os.path.basename(o.second), "black", font)
    pen.rectangle((a.width, 0, a.width + 29, side.height), "#888888")
    side.save(os.path.join(o.out, "side.png"))
    ga, gb = a.convert("L"), b.convert("L")
    # Ink only in the first shows red, ink only in the second blue, ink in both gray.
    Image.merge("RGB", (gb, ImageChops.darker(ga, gb), ga)).save(os.path.join(o.out, "diff.png"))
    far = sum(ImageChops.difference(a, b).convert("L").point(lambda v: 255 if v > 40 else 0).histogram()[255:])
    ink = sum(ImageChops.darker(ga, gb).point(lambda v: 255 if v < 245 else 0).histogram()[255:]) or 1
    report += ["## Picture", "", f"{far / ink:.1%} of the drawn area looks clearly different. See side.png and diff.png.", ""]
    with open(os.path.join(o.out, "report.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(report))
    print("\n".join(report))


if __name__ == "__main__":
    main()
