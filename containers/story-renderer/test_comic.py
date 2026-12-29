from pathlib import Path
import tempfile
import unittest

from PIL import Image, ImageDraw

from comic import balloon, comic_page, find_frames, place_strips


class ComicTest(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
