import hmac
import html
import json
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


def split(board, folder, wide):
    size = (2560, 1440) if wide else (1536, 1536)
    from PIL import ImageOps
    with Image.open(board) as image:
        normalized = ImageOps.fit(image.convert("RGB"), size, Image.Resampling.LANCZOS)
        w, h = size[0] // 2, size[1] // 2
        for index in range(4):
            x, y = (index % 2) * w, (index // 2) * h
            normalized.crop((x, y, x + w, y + h)).save(folder / f"frame-{index}.png")


def unpack(path, folder):
    with zipfile.ZipFile(path) as archive:
        for i in range(4):
            name = f"frame-{i}.png"
            if archive.getinfo(name).file_size > 8 * 1024 * 1024:
                abort(400)
            (folder / name).write_bytes(archive.read(name))


def render_video(folder):
    inputs = []
    filters = []
    for i in range(4):
        inputs += ["-i", str(folder / f"frame-{i}.png")]
        frames = 120 if i == 3 else 147
        t = f"(on/{frames - 1})"
        ease = f"{t}*{t}*(3-2*{t})"
        zoom = f"1.015+0.055*({ease})" if i % 2 == 0 else f"1.07-0.055*({ease})"
        filters.append(
            f"[{i}:v]scale=2560:1440,zoompan=z='{zoom}':"
            f"x='(iw-iw/zoom)*{0.46 if i % 2 == 0 else 0.54}':y='(ih-ih/zoom)/2':"
            f"d={frames}:s=2560x1440:fps=30,scale=1280:720:flags=lanczos,setsar=1[v{i}]")
    previous = "v0"
    for i in range(1, 4):
        mix = "P*P*(3-2*P)"
        filters.append(f"[{previous}][v{i}]xfade=transition=custom:duration=0.9:offset={4*i}:"
                       f"expr='A*({mix})+B*(1-({mix}))'[x{i}]")
        previous = f"x{i}"
    filters.append(f"[x3]drawtext=fontfile='{FONT}':text='Unordinary You':fontcolor=0xfff3e0:"
                   "fontsize=24:borderw=1:bordercolor=0x251d1a@0.7:x=w-tw-36:y=h-th-30,format=yuv420p[out]")
    result = folder / "story.mp4"
    run("ffmpeg", "-v", "error", "-filter_complex_threads", "1", *inputs,
        "-i", str(folder / "music.wav"), "-filter_complex", ";".join(filters),
        "-map", "[out]", "-map", "4:a", "-af",
        "highpass=f=40,lowpass=f=12500,apad,afade=t=in:st=0:d=0.75,afade=t=out:st=14:d=2",
        "-t", "16", "-c:v", "libx264", "-threads", "2", "-preset", "veryfast",
        "-c:a", "aac", "-movflags", "+faststart", str(result))
    return result


def prose_px(text):
    # Mirrors the viewer's proseFit: shrink by area so 400 Cyrillic chars fit below the square image.
    return round(min(26.5, max(20.2, 403 / max(len(text), 1) ** 0.5)), 1)


def render_pdf(folder, comic):
    with (folder / "plan.json").open() as source:
        plan = json.load(source)
    esc = lambda value: html.escape(str(value), quote=True)
    source = lambda name: (folder / name).as_uri()
    cover = f'<section class="cover" style="background-image:url({source("cover.png")})"><div><b>Unordinary You</b><h1>{esc(plan["title"])}</h1></div></section>'
    pages = [cover]
    for i, scene in enumerate(plan["scenes"]):
        if comic:
            marks = "".join(
                f'<span class="balloon {esc(line["side"])}" style="top:{(line["panel"]-1)*100/3+2}%">{esc(line["text"])}</span>'
                for line in scene["lettering"])
            content = f'<div class="comic"><img src="{source(f"page-{i+1}.png")}">{marks}</div>'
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
.comic{{position:absolute;inset:10px 12px 42px}}.comic img{{width:100%;height:100%;object-fit:fill}}
.balloon{{position:absolute;max-width:45%;background:#fffcf3;border:2px solid #25201c;border-radius:20px;padding:8px 11px;font-size:15px;line-height:1.2;text-align:center;overflow-wrap:anywhere}}
.balloon:after{{content:'';position:absolute;bottom:-9px;width:13px;height:13px;background:#fffcf3;border-right:2px solid;border-bottom:2px solid}}
.left{{left:3%}}.right{{right:3%}}
.left:after{{left:24%;transform:skewY(18deg) rotate(45deg)}}.right:after{{right:24%;transform:skewY(-18deg) rotate(45deg)}}.illustration{{display:block;width:90%;margin:5% auto 0}}
.illustration{{flex:none}}p{{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;justify-content:center;margin:16px 5% 38px;text-align:center;text-wrap:balance;font:20px/1.42 "Noto Serif",serif;overflow-wrap:anywhere}}footer{{position:absolute;right:24px;bottom:15px}}
</style>{''.join(pages)}""", encoding="utf-8")
    result = folder / "story.pdf"
    run("chromium", "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking",
        "--no-pdf-header-footer", f"--user-data-dir={folder / 'chromium'}",
        f"--print-to-pdf={result}", path.as_uri(), timeout=45)
    return result


@app.get("/healthz")
def healthz():
    return "ok"


@app.before_request
def authorize():
    if request.path == "/healthz" and request.method in {"GET", "HEAD"}:
        return None
    expected = os.environ.get("STORY_RENDERER_TOKEN", "")
    supplied = request.headers.get("Authorization", "")
    if not expected or not hmac.compare_digest(supplied, f"Bearer {expected}"):
        abort(401)


@app.post("/split")
def split_route():
    mode = request.form.get("format")
    if mode not in {"childrensBook", "motionStory"}:
        abort(400)
    with tempfile.TemporaryDirectory() as path:
        folder = Path(path)
        split(upload("storyboard", folder / "board.png"), folder, mode == "motionStory")
        result = folder / "frames.zip"
        with zipfile.ZipFile(result, "w") as archive:
            for i in range(4):
                name = f"frame-{i}.png"
                archive.write(folder / name, name)
        return Response(result.read_bytes(), mimetype="application/zip")


@app.post("/render")
def render():
    mode = request.form.get("format")
    if mode not in {"comicBook", "childrensBook", "motionStory"}:
        abort(400)
    with tempfile.TemporaryDirectory() as path:
        folder = Path(path)
        if mode != "comicBook":
            unpack(upload("split", folder / "frames.zip"), folder)
        if mode == "motionStory":
            upload("music", folder / "music.wav")
            return Response(render_video(folder).read_bytes(), mimetype="video/mp4")
        upload("plan", folder / "plan.json")
        upload("cover", folder / "cover.png")
        if mode == "comicBook":
            for i in (1, 2):
                upload(f"page-{i}", folder / f"page-{i}.png")
        return Response(render_pdf(folder, mode == "comicBook").read_bytes(), mimetype="application/pdf")
