import html
import json
import math
from pathlib import Path

from comic import comic_page
from common import FONT, run

# The one rule that needs the font's path goes after the first line, the page size.
STYLES = (Path(__file__).parent / "pdf.css").read_text(encoding="utf-8").replace(
    "\n", f"\n@font-face{{font-family:Wordmark;src:url('{FONT.as_uri()}')}}\n", 1)


def prose_px(text):
    # Mirrors the viewer's proseFit; sizes are percent of the page width, which is 576px.
    lines = str(text).split("\n")
    for tenths in range(46, 28, -1):
        size = tenths / 10
        count = sum(max(1, math.ceil(len(line) * size * 0.52 / 86)) for line in lines)
        if count * size * 1.42 <= 43:
            return round(size * 5.76, 1)
    return round(2.8 * 5.76, 1)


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
{STYLES}</style>{''.join(pages)}""", encoding="utf-8")
    result = folder / "story.pdf"
    run("chromium", "--headless", "--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking",
        "--no-pdf-header-footer", f"--user-data-dir={folder / 'chromium'}",
        f"--print-to-pdf={result}", path.as_uri(), timeout=45)
    return result
