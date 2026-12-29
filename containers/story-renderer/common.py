from pathlib import Path
import subprocess

from PIL import Image

Image.MAX_IMAGE_PIXELS = 16_000_000
FONT = Path(__file__).parent / "fonts/BricolageGrotesque-800.ttf"


def run(*args, timeout=85):
    subprocess.run(args, check=True, timeout=timeout, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL)
