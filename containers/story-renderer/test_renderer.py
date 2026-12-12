import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
import zipfile

from PIL import Image, ImageDraw

from app import app


def artwork():
    image = Image.new("RGB", (640, 360))
    draw = ImageDraw.Draw(image)
    for i, color in enumerate(("red", "green", "blue", "yellow")):
        x, y = 320 * (i % 2), 180 * (i // 2)
        draw.rectangle((x, y, x + 319, y + 179), fill=color)
    content = io.BytesIO()
    image.save(content, format="PNG")
    return content.getvalue()


class StoryRendererTest(unittest.TestCase):
    def setUp(self):
        os.environ["STORY_RENDERER_TOKEN"] = "fixture-token"
        self.client = app.test_client()
        self.headers = {"Authorization": "Bearer fixture-token"}

    def post(self, path, mode, **files):
        payload = {key: (io.BytesIO(value), key) for key, value in files.items()}
        result = self.client.post(path, headers=self.headers, data={"format": mode, **payload})
        self.assertEqual(result.status_code, 200)
        return result.data

    def test_healthz_is_public(self):
        self.assertEqual(self.client.get("/healthz").status_code, 200)

    def test_requires_token(self):
        for endpoint in ("/split", "/render"):
            self.assertEqual(self.client.post(endpoint).status_code, 401)

    def test_splits_quadrants_in_reading_order(self):
        output = self.post("/split", "motionStory", storyboard=artwork())
        with zipfile.ZipFile(io.BytesIO(output)) as frames:
            for i, color in enumerate(((255, 0, 0), (0, 128, 0), (0, 0, 255), (255, 255, 0))):
                with Image.open(frames.open(f"frame-{i}.png")) as frame:
                    self.assertEqual(frame.size, (1280, 720))
                    self.assertEqual(frame.getpixel((640, 360)), color)

    def test_comic_and_book_have_cover_and_expected_page_count(self):
        for mode, count in (("comicBook", 2), ("childrensBook", 4)):
            with self.subTest(mode=mode):
                scenes = [{"text": "Я нашла билет.", "lettering": [{"panel": 1, "side": "left", "text": "Я нашла билет."}]}] * count
                plan = json.dumps({"language": "ru", "title": "Станция", "scenes": scenes}).encode()
                files = {"page-1": artwork(), "page-2": artwork()} if mode == "comicBook" else {
                    "split": self.post("/split", mode, storyboard=artwork())
                }
                pdf = self.post("/render", mode, cover=artwork(), plan=plan, **files)
                self.assertTrue(pdf.startswith(b"%PDF-"))
                self.assertEqual(len(re.findall(rb"/Type /Page\b", pdf)), count + 1)

    def test_motion_export_has_sixteen_seconds_and_audio(self):
        with tempfile.TemporaryDirectory() as tmp:
            music = Path(tmp) / "music.wav"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=16", str(music)], check=True)
            data = self.post("/render", "motionStory",
                             split=self.post("/split", "motionStory", storyboard=artwork()), music=music.read_bytes())
            clip = Path(tmp) / "story.mp4"
            clip.write_bytes(data)
            metadata = json.loads(subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(clip)]))
            self.assertAlmostEqual(float(metadata["format"]["duration"]), 16, places=2)
            video = next(stream for stream in metadata["streams"] if stream["codec_type"] == "video")
            self.assertEqual((video["width"], video["height"], int(video["nb_frames"])), (1280, 720, 480))
            self.assertTrue(any(stream["codec_type"] == "audio" for stream in metadata["streams"]))


if __name__ == "__main__":
    unittest.main()
