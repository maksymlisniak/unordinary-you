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

from app import app, balloon, comic_page, find_frames, place_strips, prose_px


def artwork():
    image = Image.new("RGB", (640, 360))
    draw = ImageDraw.Draw(image)
    for i, color in enumerate(("red", "green", "blue", "yellow")):
        x, y = 320 * (i % 2), 180 * (i // 2)
        draw.rectangle((x, y, x + 319, y + 179), fill=color)
    content = io.BytesIO()
    image.save(content, format="PNG")
    return content.getvalue()


def board_of_six(colors):
    image = Image.new("RGB", (2048, 1728))
    for i, color in enumerate(colors):
        image.paste(color, (1024 * (i % 2), 576 * (i // 2), 1024 * (i % 2) + 1024, 576 * (i // 2) + 576))
    content = io.BytesIO()
    image.save(content, format="PNG")
    return content.getvalue()


class StoryRendererTest(unittest.TestCase):
    def setUp(self):
        os.environ["STORY_RENDERER_TOKEN"] = "fixture-token"
        self.client = app.test_client()
        self.headers = {"Authorization": "Bearer fixture-token"}

    def post(self, path, mode, **files):
        payload = {key: value if isinstance(value, str) else (io.BytesIO(value), key) for key, value in files.items()}
        result = self.client.post(path, headers=self.headers, data={"format": mode, **payload})
        self.assertEqual(result.status_code, 200)
        return result.data

    def test_health_is_public(self):
        self.assertEqual(self.client.get("/health").status_code, 200)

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

    def test_balloons_share_the_strip_and_mark_outside_voices(self):
        short = {"panel": 1, "side": "left", "text": "No.", "voice": "outside"}
        long = {"panel": 1, "side": "right", "text": "<b>" + "word " * 15}
        self.assertIn('class="balloon left outside"', balloon(short, [short, long]))
        self.assertIn("max-width:30%", balloon(short, [short, long]))
        self.assertIn("max-width:62%", balloon(long, [short, long]))
        self.assertIn("&lt;b&gt;", balloon(long, [short, long]))

    def test_balloon_tails_aim_at_the_planned_position(self):
        line = {"panel": 1, "side": "left", "text": "Hi.", "at": 0.25}
        self.assertIn("--at:25", balloon(line, [line]))
        self.assertIn('class="balloon left aimed"', balloon(line, [line]))
        self.assertIn("--at:25", balloon({**line, "side": "right", "at": 0.75}, [line]))
        self.assertIn("--at:25;--lean:1", balloon(line, [line]))
        self.assertIn("--at:75;--lean:-1", balloon({**line, "at": 0.75}, [line]))
        self.assertNotIn("--lean", balloon({**line, "voice": "hidden"}, [line]))
        self.assertIn('class="balloon left hidden aimed"', balloon({**line, "voice": "hidden"}, [line]))
        stored = balloon({"panel": 1, "side": "left", "text": "Hi."}, [])
        self.assertIn('class="balloon left"', stored)
        self.assertNotIn("--at", stored)

    def test_prose_shrinks_for_speaker_breaks(self):
        self.assertEqual(prose_px("Short."), 26.5)
        self.assertLess(prose_px("\n".join(["A line."] * 9)), prose_px("A line. " * 9))

    def test_splits_six_shots_in_reading_order(self):
        colors = ((255, 0, 0), (0, 128, 0), (0, 0, 255), (255, 255, 0), (0, 0, 0), (128, 0, 128))
        output = self.post("/split", "motionStory", storyboard=board_of_six(colors), shots="6")
        with zipfile.ZipFile(io.BytesIO(output)) as frames:
            self.assertEqual(len(frames.namelist()), 6)
            for i, color in enumerate(colors):
                with Image.open(frames.open(f"frame-{i}.png")) as frame:
                    self.assertEqual(frame.size, (1280, 720))
                    self.assertEqual(frame.getpixel((640, 360)), color)

    def test_cuts_a_gutter_drawn_off_its_division(self):
        board = Image.new("RGB", (2048, 1728), "white")
        for i in range(6):
            left, top = 1024 * (i % 2), (0, 560, 1135)[i // 2]
            board.paste("navy", (left, top, left + 1024, (545, 1120, 1728)[i // 2]))
        content = io.BytesIO()
        board.save(content, format="PNG")
        output = self.post("/split", "motionStory", storyboard=content.getvalue(), shots="6")
        with zipfile.ZipFile(io.BytesIO(output)) as frames:
            for i in range(6):
                with Image.open(frames.open(f"frame-{i}.png")) as frame:
                    self.assertEqual(frame.size, (1280, 720))
                    self.assertLess(max(frame.getpixel((640, y))[0] for y in range(720)), 40)

    def test_rejects_other_shot_counts(self):
        for count in ("5", "0", "six"):
            data = {"format": "motionStory", "shots": count, "storyboard": (io.BytesIO(artwork()), "board")}
            self.assertEqual(self.client.post("/split", headers=self.headers, data=data).status_code, 400)

    def test_comic_strips_sit_below_their_balloons(self):
        page = Image.new("RGB", (1024, 1536), "white")
        draw = ImageDraw.Draw(page)
        for top, bottom in ((16, 500), (520, 960), (980, 1520)):
            draw.rectangle((16, top, 1007, bottom - 1), fill="navy")
        frames = find_frames(page)
        for (left, top, right, bottom), (start, end) in zip(frames, ((16, 500), (520, 960), (980, 1520))):
            self.assertAlmostEqual(top * 1536, start, delta=3)
            self.assertAlmostEqual(bottom * 1536, end, delta=3)
            self.assertAlmostEqual(left * 1024, 16, delta=3)
            self.assertAlmostEqual(right * 1024, 1008, delta=3)
        lines = [{"panel": 2, "side": "left", "text": "word " * 20}]
        quiet, spoken = place_strips(frames, [], 1.5), place_strips(frames, lines, 1.5)
        self.assertGreater(spoken[1][1] - spoken[0][1] - spoken[0][3], quiet[1][1] - quiet[0][1] - quiet[0][3] + 5)
        for strips in (quiet, spoken):
            self.assertGreaterEqual(strips[0][1], -0.01)
            self.assertLessEqual(strips[2][1] + strips[2][3], 141.01)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "page-1.png"
            page.save(path)
            self.assertEqual(comic_page(path, lines).count('class="strip"'), 3)
            Image.new("RGB", (1024, 1536), "navy").save(path)  # no gutters: the page stays whole
            self.assertNotIn('class="strip"', comic_page(path, lines))

    def test_motion_export_has_the_length_of_its_shots_and_audio(self):
        for shots, seconds in ((None, 16), ("4", 16), ("6", 12)):
            with self.subTest(shots=shots):
                self.check_film(shots, seconds)

    def check_film(self, shots, seconds):
        extra = {"shots": shots} if shots else {}
        board = board_of_six(("red", "green", "blue", "yellow", "black", "purple")) if shots == "6" else artwork()
        with tempfile.TemporaryDirectory() as tmp:
            music = Path(tmp) / "music.wav"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}", str(music)], check=True)
            data = self.post("/render", "motionStory",
                             split=self.post("/split", "motionStory", storyboard=board, **extra), music=music.read_bytes(), **extra)
            clip = Path(tmp) / "story.mp4"
            clip.write_bytes(data)
            metadata = json.loads(subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", str(clip)]))
            self.assertAlmostEqual(float(metadata["format"]["duration"]), seconds, places=2)
            video = next(stream for stream in metadata["streams"] if stream["codec_type"] == "video")
            self.assertEqual((video["width"], video["height"], int(video["nb_frames"])), (1280, 720, seconds * 30))
            self.assertTrue(any(stream["codec_type"] == "audio" for stream in metadata["streams"]))


if __name__ == "__main__":
    unittest.main()
