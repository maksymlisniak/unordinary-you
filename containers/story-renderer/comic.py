import html
import math

from PIL import Image

import common  # noqa: F401  sets the Pillow pixel limit

# Balloon tails, as in the viewer: a wedge towards a visible speaker, a bolt for a hidden voice,
# and a wedge out over the picture's edge for a voice outside it.
TAILS = {
    "": "<i></i>",
    "hidden": '<svg viewBox="0 0 24 20"><path d="M6 0L11 10L6 11L21 25L16 11L21 9L18 0"/></svg>',
    "outside": '<svg viewBox="0 0 28 22"><path d="M22 4L1 20.5L26 14L31 9L28 1Z"/><path d="M21 4L0 21L26.5 14"/></svg>',
}


def balloon_width(line, lines):
    # Mirrors the viewer's balloonWidth: two balloons in one strip share the width by length of text.
    other = next((len(item["text"]) for item in lines if item is not line and item["panel"] == line["panel"]), None)
    size = len(line["text"])
    return 62 if other is None else round(min(62, max(30, 92 * size / max(size + other, 1))))


def find_frames(image):
    """Edges (left, top, right, bottom) of the three drawn strips as fractions, or None. Mirrors comic-strips.ts."""
    page = image.convert("L").resize((512, 768), Image.Resampling.BOX)

    def paper(lines):
        # A line is paper when the averages of its 64 parts are all light and nearly equal.
        width, height = lines.size
        values = lines.tobytes()
        rows = (values[y * width:(y + 1) * width] for y in range(height))
        return [min(row) > 200 and max(row) - min(row) < 30 for row in rows]

    def margin(lines, most):
        return next((i for i in range(most) if not lines[i]), most)

    rows = paper(page.resize((64, 768), Image.Resampling.BOX))
    columns = paper(page.resize((512, 64), Image.Resampling.BOX).transpose(Image.Transpose.TRANSPOSE))
    edges = [margin(rows, 40)]
    for third in (256, 512):
        runs, y = [], third - 50
        while y < third + 50:
            start = y
            while y < third + 50 and rows[y]:
                y += 1
            if 2 <= y - start <= 26:
                runs.append((start, y))
            y += 1
        if not runs:
            return None
        edges += min(runs, key=lambda run: abs((run[0] + run[1]) / 2 - third))
    edges.append(768 - margin(rows[::-1], 40))
    left, right = margin(columns, 26) / 512, 1 - margin(columns[::-1], 26) / 512
    return [(left, edges[i] / 768, right, edges[i + 1] / 768) for i in (0, 2, 4)]


OVERLAP = 0.8


def place_strips(frames, lines, ratio):
    """Strips as (left, top, width, height) under their balloon bands, in percent of the page width. Mirrors comic-strips.ts."""
    full, tall, gap = 95.8, 141, 1.4
    shape = [(bottom - top) * ratio / (right - left) for left, top, right, bottom in frames]
    width, bands = full, []
    for _ in range(3):
        bands = []
        for panel in (1, 2, 3):
            counts = [math.ceil(len(line["text"]) * 1.35 / (balloon_width(line, lines) * width / 100 - 4.5)) for line in lines if line["panel"] == panel]
            bands.append(max(counts) * 3 + 2.9 - OVERLAP if counts else 0)
        width = min(full, (tall - 2 * gap - sum(bands)) / sum(shape))
    top = (tall - sum(shape) * width - sum(bands) - 2 * gap) / 2
    strips = []
    for value, band in zip(shape, bands):
        top += band
        strips.append(((full - width) / 2, top, width, value * width))
        top += value * width + gap
    return strips


def comic_page(path, lines):
    # Cuts the strips out below their balloons; a page without clear gutters stays as drawn, with the balloons on top.
    with Image.open(path) as image:
        frames, (w, h) = find_frames(image), image.size
        if not frames:
            return f'<img src="{path.as_uri()}">' + "".join(balloon(line, lines) for line in lines)
        content = ""
        for i, ((left, top, right, bottom), (x, y, width, height)) in enumerate(zip(frames, place_strips(frames, lines, h / w))):
            cut = path.with_name(f"{path.stem}-strip-{i + 1}.png")
            image.crop((round(left * w), round(top * h), round(right * w), round(bottom * h))).save(cut)
            marks = "".join(balloon(line, lines, f"bottom:calc(100% - {OVERLAP * 5.76}px)") for line in lines if line["panel"] == i + 1)
            box = ";".join(f"{name}:{value * 5.76:.2f}px" for name, value in (("left", x), ("top", y), ("width", width), ("height", height)))
            content += f'<div class="strip" style="{box};--unit:{width * 0.0576:.4f}px"><img src="{cut.as_uri()}">{marks}</div>'
        return content


def balloon(line, lines, place=None):
    width = balloon_width(line, lines)
    voice = line.get("voice") if line.get("voice") in TAILS else ""
    kind = line["side"] + (f" {voice}" if voice else "")
    aim = ""
    if isinstance(line.get("at"), (int, float)):
        # Mirrors the viewer's tailAt: distance of the target from the balloon's own edge of the strip.
        kind += " aimed"
        at = round((line["at"] if line["side"] == "left" else 1 - line["at"]) * 100)
        aim = f";--at:{at}"
        if voice != "hidden":
            # Drawn heads drift from the plan mostly towards the middle; a wedge leans that way.
            aim += f";--lean:{(at < 50) - (at > 50)}"
    place = place or f'top:{(line["panel"] - 1) * 100 / 3 - 0.7}%'  # straddles the gutter
    return f'<span class="balloon {html.escape(kind)}" dir="auto" style="{place};max-width:{width}%{aim}">{html.escape(str(line["text"]))}{TAILS[voice]}</span>'
