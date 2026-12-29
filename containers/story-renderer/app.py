import hmac
import html
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

from flask import Flask, abort, request, Response
from PIL import Image

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 46 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 16_000_000
FONT = Path(__file__).parent / "fonts/BricolageGrotesque-800.ttf"


def run(*args, timeout=85):
    subprocess.run(args, check=True, timeout=timeout, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL)


def upload(name, path):
    file = request.files.get(name)
    if not file:
        abort(400)
    file.save(path)
    return path


def trim_paper(frame):
    """Cuts a white gutter drawn off its division, with any sliver of the next picture: up to 5% from each edge."""
    gray = frame.convert("L")

    def depth(line, most):
        for i in reversed(range(most)):
            low, high = gray.crop(line(i)).getextrema()
            if low >= 235 and high - low <= 12:
                return i + 3  # the rows next to a gutter blend paper and picture
        return 0

    w, h = gray.size
    return frame.crop((
        depth(lambda i: (i, 0, i + 1, h), w // 20), depth(lambda i: (0, i, w, i + 1), h // 20),
        w - depth(lambda i: (w - 1 - i, 0, w - i, h), w // 20), h - depth(lambda i: (0, h - 1 - i, w, h - i), h // 20)))


def split(board, folder, wide, count=4):
    # Cells run left to right, then down, two in a row; a film of six has three rows.
    from PIL import ImageOps
    w, h = (1280, 720) if wide else (768, 768)
    with Image.open(board) as image:
        normalized = ImageOps.fit(image.convert("RGB"), (w * 2, h * (count // 2)), Image.Resampling.LANCZOS)
        for index in range(count):
            x, y = (index % 2) * w, (index // 2) * h
            # The drawn divisions can carry a thin white gutter; trimming the edges keeps it off the page.
            inset_x, inset_y = w // 64, h // 64
            frame = trim_paper(normalized.crop((x + inset_x, y + inset_y, x + w - inset_x, y + h - inset_y)))
            ImageOps.fit(frame, (w, h), Image.Resampling.LANCZOS).save(folder / f"frame-{index}.png")


def unpack(path, folder, count=4):
    with zipfile.ZipFile(path) as archive:
        for i in range(count):
            name = f"frame-{i}.png"
            if archive.getinfo(name).file_size > 8 * 1024 * 1024:
                abort(400)
            (folder / name).write_bytes(archive.read(name))


# Films by number of shots, at 30 fps: frames from one shot's start to the next, frames of cross-fade, zoom, and audio fades in seconds.
FILMS = {
    4: {"shot": 120, "fade": 27, "zoom": 0.055, "fade_in": 0.75, "fade_out": 2},
    6: {"shot": 60, "fade": 9, "zoom": 0.03, "fade_in": 0.5, "fade_out": 1.5},
}


def render_video(folder, count=4):
    film = FILMS[count]
    shot, fade, zoom = film["shot"], film["fade"], film["zoom"]
    seconds = shot * count // 30
    inputs = []
    filters = []
    for i in range(count):
        inputs += ["-i", str(folder / f"frame-{i}.png")]
        frames = shot if i == count - 1 else shot + fade
        t = f"(on/{frames - 1})"
        ease = f"{t}*{t}*(3-2*{t})"
        scale = f"1.015+{zoom}*({ease})" if i % 2 == 0 else f"{1.015 + zoom:.3f}-{zoom}*({ease})"
        filters.append(
            f"[{i}:v]scale=2560:1440,zoompan=z='{scale}':"
            f"x='(iw-iw/zoom)*{0.46 if i % 2 == 0 else 0.54}':y='(ih-ih/zoom)/2':"
            f"d={frames}:s=2560x1440:fps=30,scale=1280:720:flags=lanczos,setsar=1[v{i}]")
    previous = "v0"
    for i in range(1, count):
        mix = "P*P*(3-2*P)"
        filters.append(f"[{previous}][v{i}]xfade=transition=custom:duration={fade / 30}:offset={shot * i // 30}:"
                       f"expr='A*({mix})+B*(1-({mix}))'[x{i}]")
        previous = f"x{i}"
    filters.append(f"[{previous}]drawtext=fontfile='{FONT}':text='Unordinary You':fontcolor=0xfff3e0:"
                   "fontsize=24:borderw=1:bordercolor=0x251d1a@0.7:x=w-tw-36:y=h-th-30,format=yuv420p[out]")
    result = folder / "story.mp4"
    run("ffmpeg", "-v", "error", "-filter_complex_threads", "1", *inputs,
        "-i", str(folder / "music.wav"), "-filter_complex", ";".join(filters),
        "-map", "[out]", "-map", f"{count}:a", "-af",
        f"highpass=f=40,lowpass=f=12500,apad,afade=t=in:st=0:d={film['fade_in']},afade=t=out:st={seconds - film['fade_out']}:d={film['fade_out']}",
        "-t", str(seconds), "-c:v", "libx264", "-threads", "2", "-preset", "veryfast",
        "-c:a", "aac", "-movflags", "+faststart", str(result))
    return result


def prose_px(text):
    # Mirrors the viewer's proseFit; sizes are percent of the page width, which is 576px.
    lines = str(text).split("\n")
    for tenths in range(46, 28, -1):
        size = tenths / 10
        count = sum(max(1, math.ceil(len(line) * size * 0.52 / 86)) for line in lines)
        if count * size * 1.42 <= 43:
            return round(size * 5.76, 1)
    return round(2.8 * 5.76, 1)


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


def render_pdf(folder, comic):
    with (folder / "plan.json").open() as source:
        plan = json.load(source)
    esc = lambda value: html.escape(str(value), quote=True)
    source = lambda name: (folder / name).as_uri()
    cover = f'<section class="cover" style="background-image:url({source("cover.png")})"><div><b>Unordinary You</b><h1>{esc(plan["title"])}</h1></div></section>'
    pages = [cover]
    for i, scene in enumerate(plan["scenes"]):
        if comic:
            content = f'<div class="comic">{comic_page(folder / f"page-{i+1}.png", scene["lettering"])}</div>'
        else:
            content = f'<img class="illustration" src="{source(f"frame-{i}.png")}"><p dir="auto" style="font-size:{prose_px(scene["text"])}px">{esc(scene["text"])}</p>'
        pages.append(f'<section>{content}<footer>Unordinary You</footer></section>')
    path = folder / "book.html"
    path.write_text(f"""<!doctype html><meta charset="utf-8"><html lang="{esc(plan["language"])}">
<style>
@page{{size:6in 9in;margin:0}}
@font-face{{font-family:Wordmark;src:url('{FONT.as_uri()}')}}
*{{box-sizing:border-box}}body{{margin:0;color:#28231f;font-family:"Noto Sans",sans-serif}}
section{{position:relative;display:flex;flex-direction:column;width:6in;height:9in;background:#faf4e9;break-after:page;overflow:hidden}}
section:last-child{{break-after:auto}}
.cover{{background-size:cover;background-position:center}}
.cover div{{padding:26px 34px 50px;background:linear-gradient(#fff4deda,#fff4de80,transparent)}}
h1{{font:800 42px/1.05 "Noto Sans",sans-serif;margin:12px 0 0;overflow-wrap:anywhere}}b,footer{{font:800 14px Wordmark,sans-serif}}
.comic{{position:absolute;inset:10px 12px 42px}}.comic img{{width:100%;height:100%;object-fit:fill}}.strip{{position:absolute}}
.balloon{{position:absolute;background:#fffcf3;border:2px solid #25201c;border-radius:20px;padding:6px 11px;font-size:14.4px;line-height:1.2;text-align:center;text-wrap:balance;overflow-wrap:anywhere}}
.left{{left:3%}}.right{{right:3%}}
.balloon i,.balloon svg{{position:absolute;top:100%;left:0;right:0;height:19.6px;--base:68%;--tip:calc(68% + 10.4px)}}
.aimed i,.aimed svg{{--target:calc((var(--at) - 3)*var(--unit,5.52px));--shift:calc(var(--lean,0)*6.3px);--base:clamp(25.3px,var(--target) - var(--shift),100% - 25.3px);--tip:clamp(var(--base) - 19.6px,var(--target) + var(--shift),var(--base) + 19.6px)}}
.right i,.right svg{{transform:scaleX(-1)}}
.balloon i::before,.balloon i::after{{position:absolute;content:"";inset:0}}
.balloon i::before{{background:#25201c;clip-path:polygon(calc(var(--base) - 8.1px) 0,calc(var(--base) + 8.1px) 0,var(--tip) 100%)}}
.balloon i::after{{background:#fffcf3;clip-path:polygon(calc(var(--base) - 5.8px) 0,calc(var(--base) + 5.8px) 0,calc(var(--base)*.28 + var(--tip)*.72) 72%)}}
.balloon svg{{width:19.6px;height:16.3px;overflow:visible;fill:#fffcf3;stroke:#25201c;stroke-width:2.45;stroke-linejoin:round}}
.hidden{{border-radius:6px}}.hidden.left svg{{left:calc(var(--base) - 9.8px);right:auto}}.hidden.right svg{{left:auto;right:calc(var(--base) - 9.8px)}}
.balloon.outside svg{{top:auto;bottom:-6px;left:-22px;right:auto;width:28px;height:22px;stroke-width:2}}.balloon.outside.right svg{{left:auto;right:-22px}}
.outside path:first-child{{stroke:none}}.outside path:last-child{{fill:none}}
.illustration{{display:block;width:90%;margin:5% auto 0}}
.illustration{{flex:none}}p{{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;justify-content:center;margin:16px 5% 38px;text-align:center;text-wrap:balance;white-space:pre-line;font:20px/1.42 "Noto Serif",serif;overflow-wrap:anywhere}}footer{{position:absolute;right:24px;bottom:15px}}
</style>{''.join(pages)}""", encoding="utf-8")
    result = folder / "story.pdf"
    run("chromium", "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking",
        "--no-pdf-header-footer", f"--user-data-dir={folder / 'chromium'}",
        f"--print-to-pdf={result}", path.as_uri(), timeout=45)
    return result


@app.get("/health")
def health():
    return "ok"


@app.before_request
def authorize():
    if request.path == "/health" and request.method in {"GET", "HEAD"}:
        return None
    expected = os.environ.get("STORY_RENDERER_TOKEN", "")
    supplied = request.headers.get("Authorization", "")
    if not expected or not hmac.compare_digest(supplied, f"Bearer {expected}"):
        abort(401)


def shot_count(mode):
    # Only films vary; a Worker that doesn't send the count makes films of four.
    if mode != "motionStory":
        return 4
    count = request.form.get("shots", "4")
    if count not in {"4", "6"}:
        abort(400)
    return int(count)


@app.post("/split")
def split_route():
    mode = request.form.get("format")
    if mode not in {"childrensBook", "motionStory"}:
        abort(400)
    count = shot_count(mode)
    with tempfile.TemporaryDirectory() as path:
        folder = Path(path)
        split(upload("storyboard", folder / "board.png"), folder, mode == "motionStory", count)
        result = folder / "frames.zip"
        with zipfile.ZipFile(result, "w") as archive:
            for i in range(count):
                name = f"frame-{i}.png"
                archive.write(folder / name, name)
        return Response(result.read_bytes(), mimetype="application/zip")


@app.post("/render")
def render():
    mode = request.form.get("format")
    if mode not in {"comicBook", "childrensBook", "motionStory"}:
        abort(400)
    count = shot_count(mode)
    with tempfile.TemporaryDirectory() as path:
        folder = Path(path)
        if mode != "comicBook":
            unpack(upload("split", folder / "frames.zip"), folder, count)
        if mode == "motionStory":
            upload("music", folder / "music.wav")
            return Response(render_video(folder, count).read_bytes(), mimetype="video/mp4")
        upload("plan", folder / "plan.json")
        upload("cover", folder / "cover.png")
        if mode == "comicBook":
            for i in (1, 2):
                upload(f"page-{i}", folder / f"page-{i}.png")
        return Response(render_pdf(folder, mode == "comicBook").read_bytes(), mimetype="application/pdf")
