# -*- coding: utf-8 -*-
"""Piezas comunes para construir las guías PDF de Kipora (estilo de las guías anteriores)."""
import textwrap, datetime
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import cm
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_CENTER
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfbase.pdfmetrics import registerFontFamily
from reportlab.platypus import (BaseDocTemplate, PageTemplate, Frame, Paragraph, Spacer, PageBreak,
                                Table, TableStyle, XPreformatted, CondPageBreak)
from reportlab.platypus.tableofcontents import TableOfContents
from reportlab.graphics.shapes import Drawing, Rect, String, Line, Polygon

# ---------- Typography ----------
F = "C:/Windows/Fonts/"
pdfmetrics.registerFont(TTFont("Segoe", F + "segoeui.ttf"))
pdfmetrics.registerFont(TTFont("Segoe-Bold", F + "segoeuib.ttf"))
pdfmetrics.registerFont(TTFont("Segoe-Italic", F + "segoeuii.ttf"))
pdfmetrics.registerFont(TTFont("Segoe-BoldItalic", F + "segoeuiz.ttf"))
pdfmetrics.registerFont(TTFont("Segoe-Light", F + "segoeuil.ttf"))
pdfmetrics.registerFont(TTFont("Mono", F + "consola.ttf"))
pdfmetrics.registerFont(TTFont("Mono-Bold", F + "consolab.ttf"))
registerFontFamily("Segoe", normal="Segoe", bold="Segoe-Bold", italic="Segoe-Italic", boldItalic="Segoe-BoldItalic")
registerFontFamily("Mono", normal="Mono", bold="Mono-Bold", italic="Mono", boldItalic="Mono-Bold")

# ---------- Colors (Kipora: deep indigo + warm quipu ochre) ----------
ACCENT = colors.HexColor("#3b3a7a")
ACCENT_LIGHT = colors.HexColor("#ebeaf6")
OCHRE = colors.HexColor("#b5762a")
OCHRE_LIGHT = colors.HexColor("#f7eddf")
INK = colors.HexColor("#1d1d1f")
MUTED = colors.HexColor("#6b6b70")
CODE_BG = colors.HexColor("#f4f3ef")
LINE = colors.HexColor("#dcd9d2")
WARN_BG = colors.HexColor("#fdf3dc")
WARN_LINE = colors.HexColor("#d9a400")
WHY_BG = colors.HexColor("#e9f0f8")
WHY_LINE = colors.HexColor("#4a76a8")
OK_BG = colors.HexColor("#e6efe9")
OK_LINE = colors.HexColor("#2f5d50")

base = ParagraphStyle("base", fontName="Segoe", fontSize=10.2, leading=15, textColor=INK, spaceAfter=6)
S = {
    "body": base,
    "h1": ParagraphStyle("h1", parent=base, fontName="Segoe-Bold", fontSize=20, leading=25, textColor=ACCENT, spaceBefore=4, spaceAfter=10),
    "h2": ParagraphStyle("h2", parent=base, fontName="Segoe-Bold", fontSize=13.5, leading=18, spaceBefore=12, spaceAfter=5),
    "h3": ParagraphStyle("h3", parent=base, fontName="Segoe-Bold", fontSize=11, leading=15, textColor=ACCENT, spaceBefore=8, spaceAfter=3),
    "bullet": ParagraphStyle("bullet", parent=base, leftIndent=16, bulletIndent=4, spaceAfter=3),
    "small": ParagraphStyle("small", parent=base, fontSize=8.8, leading=12, textColor=MUTED),
    "cell": ParagraphStyle("cell", parent=base, fontSize=9.2, leading=12.5, spaceAfter=0),
    "cellb": ParagraphStyle("cellb", parent=base, fontName="Segoe-Bold", fontSize=9.2, leading=12.5, spaceAfter=0, textColor=colors.white),
    "code": ParagraphStyle("code", fontName="Mono", fontSize=8.0, leading=10.4, textColor=INK, backColor=CODE_BG, borderColor=LINE,
                           borderWidth=0.6, borderPadding=(6, 7, 6, 7), spaceBefore=6, spaceAfter=12, leftIndent=7, rightIndent=7),
    "codelabel": ParagraphStyle("codelabel", parent=base, fontName="Segoe-Bold", fontSize=8.5, leading=11, textColor=MUTED, spaceBefore=6, spaceAfter=0),
    "toc1": ParagraphStyle("toc1", parent=base, fontName="Segoe-Bold", fontSize=10.5, leading=17),
    "toc2": ParagraphStyle("toc2", parent=base, fontSize=9.5, leading=13.5, leftIndent=16, textColor=MUTED),
}

# Characters that Consolas/Segoe UI do not have
GLYPHS = {"✔": "OK", "✘": "X", "💥": "*", "→": "->"}


def C(t):
    """Inline code inside running text."""
    return f'<font face="Mono" size="9" color="#3b3a7a">{escape(t)}</font>'


class Guide:
    def __init__(self, root: Path, header: str):
        self.root = root
        self.header = header
        self.story = []

    # ---------- text ----------
    def P(self, text, st="body"):
        self.story.append(Paragraph(text, S[st]))

    def H1(self, text):
        self.story.append(PageBreak())
        p = Paragraph(text, S["h1"]); p._toc = (0, text); self.story.append(p)

    def H2(self, text):
        self.story.append(CondPageBreak(3.5 * cm))
        p = Paragraph(text, S["h2"]); p._toc = (1, text); self.story.append(p)

    def H3(self, text):
        self.story.append(CondPageBreak(2.5 * cm))
        self.story.append(Paragraph(text, S["h3"]))

    def bullets(self, items):
        for it in items:
            self.story.append(Paragraph(it, S["bullet"], bulletText="•"))

    def steps(self, items):
        for i, it in enumerate(items, 1):
            self.story.append(Paragraph(it, S["bullet"], bulletText=f"{i}."))

    def space(self, h=0.3):
        self.story.append(Spacer(1, h * cm))

    # ---------- code ----------
    def code(self, text, label=None, width=98):
        for k, v in GLYPHS.items():
            text = text.replace(k, v)
        lines = []
        for line in text.rstrip("\n").split("\n"):
            line = line.replace("\t", "    ")
            if len(line) <= width:
                lines.append(line)
            else:
                indent = len(line) - len(line.lstrip()) + 4
                lines.extend(textwrap.wrap(line, width=width, subsequent_indent=" " * indent, break_long_words=True,
                                           break_on_hyphens=False, drop_whitespace=False))
        if label:
            self.story.append(CondPageBreak(2 * cm))
            self.story.append(Paragraph(label, S["codelabel"]))
        self.story.append(XPreformatted(escape("\n".join(lines)), S["code"]))

    def code_file(self, rel, label=None):
        text = (self.root / rel).read_text(encoding="utf-8-sig")
        self.code(text, label or f"Archivo: {rel.replace('/', chr(92))}")

    # ---------- boxes ----------
    def box(self, kind, title, body):
        bg, line = {"why": (WHY_BG, WHY_LINE), "warn": (WARN_BG, WARN_LINE), "tip": (ACCENT_LIGHT, ACCENT),
                    "ok": (OK_BG, OK_LINE), "analogy": (OCHRE_LIGHT, OCHRE)}[kind]
        content = [Paragraph(f'<font name="Segoe-Bold" color="{line.hexval().replace("0x", "#")}">{title}</font>',
                             ParagraphStyle("bt", parent=base, spaceAfter=2))]
        for para in body if isinstance(body, list) else [body]:
            content.append(Paragraph(para, ParagraphStyle("bb", parent=base, fontSize=9.6, leading=14, spaceAfter=3)))
        t = Table([[content]], colWidths=[17 * cm])
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), bg), ("LINEBEFORE", (0, 0), (0, -1), 3, line),
            ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 10),
            ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ]))
        self.story += [Spacer(1, 4), t, Spacer(1, 8)]

    def why(self, body, title="¿Por qué?"): self.box("why", title, body)
    def warn(self, body, title="Importante"): self.box("warn", title, body)
    def tip(self, body, title="Consejo"): self.box("tip", title, body)
    def check(self, body, title="Comprueba que funciona"): self.box("ok", title, body)
    def analogy(self, body, title="Una analogía"): self.box("analogy", title, body)

    def table(self, rows, widths, header=True):
        data = [[Paragraph(c, S["cellb"] if (header and r == 0) else S["cell"]) for c in row] for r, row in enumerate(rows)]
        t = Table(data, colWidths=[w * cm for w in widths], repeatRows=1 if header else 0)
        st = [("GRID", (0, 0), (-1, -1), 0.5, LINE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
              ("LEFTPADDING", (0, 0), (-1, -1), 6), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
              ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]
        if header:
            st.append(("BACKGROUND", (0, 0), (-1, 0), ACCENT))
        for r in range(1 if header else 0, len(rows)):
            if r % 2 == 0:
                st.append(("BACKGROUND", (0, r), (-1, r), colors.HexColor("#faf9f6")))
        t.setStyle(TableStyle(st))
        self.story += [Spacer(1, 4), t, Spacer(1, 10)]

    def drawing(self, d, caption=None):
        self.story.append(CondPageBreak(d.height + 1.2 * cm))
        self.story.append(d)
        if caption:
            self.story.append(Paragraph(caption, ParagraphStyle("cap", parent=S["small"], alignment=TA_CENTER, spaceBefore=4, spaceAfter=10)))

    # ---------- cover + TOC ----------
    def cover(self, title, subtitle, line2, footer):
        self.story.append(Spacer(1, 4.5 * cm))
        d = Drawing(17 * cm, 1.6 * cm)
        knots = [0.9, 2.2, 3.1, 4.6, 5.3, 6.9, 8.0, 9.4, 10.1, 11.7, 12.4, 13.9, 15.2, 16.1]
        d.add(Line(0.3 * cm, 0.8 * cm, 16.7 * cm, 0.8 * cm, strokeColor=OCHRE, strokeWidth=2))
        prev = None
        for i, x in enumerate(knots):
            d.add(Rect(x * cm - 5, 0.8 * cm - 5, 10, 10, rx=5, ry=5, fillColor=ACCENT if i % 3 else OCHRE, strokeColor=None))
        self.story.append(d)
        self.story.append(Spacer(1, 0.6 * cm))
        self.story.append(Paragraph(title, ParagraphStyle("t", parent=base, fontName="Segoe-Bold", fontSize=40, leading=46, textColor=ACCENT, alignment=TA_CENTER)))
        self.story.append(Paragraph(subtitle, ParagraphStyle("st", parent=base, fontName="Segoe-Light", fontSize=17, leading=24, alignment=TA_CENTER, spaceAfter=26)))
        self.story.append(Paragraph(line2, ParagraphStyle("st2", parent=base, fontSize=11, leading=17, alignment=TA_CENTER, textColor=MUTED)))
        self.story.append(Spacer(1, 5.5 * cm))
        self.story.append(Paragraph(f"{footer}<br/>Versión 0.1 · {datetime.date.today():%Y-%m-%d}",
                                    ParagraphStyle("ver", parent=base, fontSize=9, leading=13, alignment=TA_CENTER, textColor=MUTED)))
        self.story.append(PageBreak())
        self.story.append(Paragraph("Contenido", S["h1"]))
        toc = TableOfContents()
        toc.levelStyles = [S["toc1"], S["toc2"]]
        self.story.append(toc)

    def build(self, out: Path, title: str, subject: str):
        header = self.header

        class GuideDoc(BaseDocTemplate):
            def __init__(self, path):
                super().__init__(str(path), pagesize=A4, leftMargin=2 * cm, rightMargin=2 * cm, topMargin=2.2 * cm,
                                 bottomMargin=2 * cm, title=title, author="Kipora", subject=subject)
                frame = Frame(self.leftMargin, self.bottomMargin, self.width, self.height, id="f")
                self.addPageTemplates([PageTemplate(id="p", frames=[frame], onPage=self.decorate)])

            def decorate(self, canv, doc):
                if doc.page == 1:
                    return
                canv.saveState()
                canv.setFont("Segoe", 8)
                canv.setFillColor(MUTED)
                canv.drawString(2 * cm, A4[1] - 1.3 * cm, header)
                canv.drawRightString(A4[0] - 2 * cm, 1.2 * cm, f"Página {doc.page}")
                canv.setStrokeColor(LINE)
                canv.setLineWidth(0.5)
                canv.line(2 * cm, A4[1] - 1.45 * cm, A4[0] - 2 * cm, A4[1] - 1.45 * cm)
                canv.restoreState()

            def afterFlowable(self, flowable):
                info = getattr(flowable, "_toc", None)
                if info:
                    level, text = info
                    key = f"h{id(flowable)}"
                    self.canv.bookmarkPage(key)
                    self.canv.addOutlineEntry(text, key, level=level, closed=level > 0)
                    self.notify("TOCEntry", (level, text, self.page, key))

        GuideDoc(out).multiBuild(self.story)
        print("OK", out)


# =====================================================================
#  Diagrams: boxes and arrows, coordinates in cm
# =====================================================================
def diagram(width_cm, height_cm, nodes, edges, notes=()):
    """nodes: {key: (x, y, w, h, title, subtitle, fill)} with (x, y) = bottom-left corner in cm.
    edges: [(from, to, label)]. notes: [(x, y, text, size, color)]."""
    W, H = width_cm * cm, height_cm * cm
    d = Drawing(W, H)
    rects = {}
    for k, (x, y, w, h, title, sub, fill) in nodes.items():
        rects[k] = (x * cm, y * cm, w * cm, h * cm)
        d.add(Rect(x * cm, y * cm, w * cm, h * cm, rx=6, ry=6, fillColor=colors.HexColor(fill), strokeColor=ACCENT, strokeWidth=0.8))
        cx = x * cm + w * cm / 2
        subs = sub.split("\n") if sub else []
        # Text block centered vertically: title (12 pt line) + each subtitle line (9.5 pt)
        block = 12 + 9.5 * len(subs)
        top = y * cm + h * cm / 2 + block / 2
        d.add(String(cx, top - 9.5, title, fontName="Segoe-Bold", fontSize=9.5, fillColor=INK, textAnchor="middle"))
        for i, sl in enumerate(subs):
            d.add(String(cx, top - 12 - 7.6 - i * 9.5, sl, fontName="Segoe", fontSize=7.6, fillColor=MUTED, textAnchor="middle"))

    def clip(r, tx, ty):
        x, y, w, h = r
        cx, cy = x + w / 2, y + h / 2
        dx, dy = tx - cx, ty - cy
        if dx == 0 and dy == 0:
            return cx, cy
        sx = (w / 2) / abs(dx) if dx else float("inf")
        sy = (h / 2) / abs(dy) if dy else float("inf")
        s = min(sx, sy)
        return cx + dx * s, cy + dy * s

    import math
    for edge in edges:
        a, b, label = edge[:3]
        off = edge[3] if len(edge) > 3 else 0  # sideways shift, for two-way arrows between the same boxes
        ra, rb = rects[a], rects[b]
        ax, ay = ra[0] + ra[2] / 2, ra[1] + ra[3] / 2
        bx, by = rb[0] + rb[2] / 2, rb[1] + rb[3] / 2
        ln = math.hypot(bx - ax, by - ay) or 1
        px, py = -(by - ay) / ln * off, (bx - ax) / ln * off
        x1, y1 = clip(ra, bx, by)
        x2, y2 = clip(rb, ax, ay)
        x1, y1, x2, y2 = x1 + px, y1 + py, x2 + px, y2 + py
        d.add(Line(x1, y1, x2, y2, strokeColor=ACCENT, strokeWidth=1.1))
        ang = math.atan2(y2 - y1, x2 - x1)
        L = 7
        p1 = (x2 - L * math.cos(ang - 0.4), y2 - L * math.sin(ang - 0.4))
        p2 = (x2 - L * math.cos(ang + 0.4), y2 - L * math.sin(ang + 0.4))
        d.add(Polygon([x2, y2, p1[0], p1[1], p2[0], p2[1]], fillColor=ACCENT, strokeColor=ACCENT))
        if label:
            mx, my = (x1 + x2) / 2, (y1 + y2) / 2
            # With a sideways shift, put the label on that side of the arrow so two-way labels don't collide.
            left = px < 0
            d.add(String(mx + (-4 if left else 4), my + 3, label, fontName="Segoe-Italic", fontSize=7.6, fillColor=OCHRE,
                         textAnchor="end" if left else "start"))
    for (x, y, text, size, color) in notes:
        d.add(String(x * cm, y * cm, text, fontName="Segoe", fontSize=size, fillColor=colors.HexColor(color)))
    return d
