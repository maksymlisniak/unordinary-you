import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_app import RendererTestCase, artwork, board_of_six


class FilmTest(RendererTestCase):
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
