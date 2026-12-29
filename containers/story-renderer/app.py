import hmac
import os
from pathlib import Path
import tempfile

from flask import Flask, abort, request, Response

from film import render_video
from pdf import render_pdf
from storyboard import InvalidFrames, pack, split, unpack

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 46 * 1024 * 1024


def upload(name, path):
    file = request.files.get(name)
    if not file:
        abort(400)
    file.save(path)
    return path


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
        return Response(pack(folder, count).read_bytes(), mimetype="application/zip")


@app.post("/render")
def render():
    mode = request.form.get("format")
    if mode not in {"comicBook", "childrensBook", "motionStory"}:
        abort(400)
    count = shot_count(mode)
    with tempfile.TemporaryDirectory() as path:
        folder = Path(path)
        if mode != "comicBook":
            try:
                unpack(upload("split", folder / "frames.zip"), folder, count)
            except InvalidFrames:
                abort(400)
        if mode == "motionStory":
            upload("music", folder / "music.wav")
            return Response(render_video(folder, count).read_bytes(), mimetype="video/mp4")
        upload("plan", folder / "plan.json")
        upload("cover", folder / "cover.png")
        if mode == "comicBook":
            for i in (1, 2):
                upload(f"page-{i}", folder / f"page-{i}.png")
        return Response(render_pdf(folder, mode == "comicBook").read_bytes(), mimetype="application/pdf")
