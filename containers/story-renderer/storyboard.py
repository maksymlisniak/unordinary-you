import zipfile

from PIL import Image

import common  # noqa: F401  sets the Pillow pixel limit


class InvalidFrames(Exception):
    """A frame in the zip is too large."""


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


def pack(folder, count=4):
    result = folder / "frames.zip"
    with zipfile.ZipFile(result, "w") as archive:
        for i in range(count):
            name = f"frame-{i}.png"
            archive.write(folder / name, name)
    return result


def unpack(path, folder, count=4):
    with zipfile.ZipFile(path) as archive:
        for i in range(count):
            name = f"frame-{i}.png"
            if archive.getinfo(name).file_size > 8 * 1024 * 1024:
                raise InvalidFrames(name)
            (folder / name).write_bytes(archive.read(name))
