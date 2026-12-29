import io
import unittest
import zipfile

from PIL import Image

from test_app import RendererTestCase, artwork, board_of_six


class StoryboardTest(RendererTestCase):
    def test_splits_quadrants_in_reading_order(self):
        output = self.post("/split", "motionStory", storyboard=artwork())
        with zipfile.ZipFile(io.BytesIO(output)) as frames:
            for i, color in enumerate(((255, 0, 0), (0, 128, 0), (0, 0, 255), (255, 255, 0))):
                with Image.open(frames.open(f"frame-{i}.png")) as frame:
                    self.assertEqual(frame.size, (1280, 720))
                    self.assertEqual(frame.getpixel((640, 360)), color)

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


if __name__ == "__main__":
    unittest.main()
