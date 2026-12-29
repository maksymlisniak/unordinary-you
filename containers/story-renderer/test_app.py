import io
import os
import unittest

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


def board_of_six(colors):
    image = Image.new("RGB", (2048, 1728))
    for i, color in enumerate(colors):
        image.paste(color, (1024 * (i % 2), 576 * (i // 2), 1024 * (i % 2) + 1024, 576 * (i // 2) + 576))
    content = io.BytesIO()
    image.save(content, format="PNG")
    return content.getvalue()


class RendererTestCase(unittest.TestCase):
    """Requests with a token, for the tests of every file."""

    def setUp(self):
        os.environ["STORY_RENDERER_TOKEN"] = "fixture-token"
        self.client = app.test_client()
        self.headers = {"Authorization": "Bearer fixture-token"}

    def post(self, path, mode, **files):
        payload = {key: value if isinstance(value, str) else (io.BytesIO(value), key) for key, value in files.items()}
        result = self.client.post(path, headers=self.headers, data={"format": mode, **payload})
        self.assertEqual(result.status_code, 200)
        return result.data


class StoryRendererTest(RendererTestCase):
    def test_health_is_public(self):
        self.assertEqual(self.client.get("/health").status_code, 200)

    def test_requires_token(self):
        for endpoint in ("/split", "/render"):
            self.assertEqual(self.client.post(endpoint).status_code, 401)

    def test_rejects_other_shot_counts(self):
        for count in ("5", "0", "six"):
            data = {"format": "motionStory", "shots": count, "storyboard": (io.BytesIO(artwork()), "board")}
            self.assertEqual(self.client.post("/split", headers=self.headers, data=data).status_code, 400)


if __name__ == "__main__":
    unittest.main()
