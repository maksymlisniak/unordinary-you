import json
import re
import unittest

from pdf import prose_px
from test_app import RendererTestCase, artwork


class PdfTest(RendererTestCase):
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

    def test_prose_shrinks_for_speaker_breaks(self):
        self.assertEqual(prose_px("Short."), 26.5)
        self.assertLess(prose_px("\n".join(["A line."] * 9)), prose_px("A line. " * 9))


if __name__ == "__main__":
    unittest.main()
