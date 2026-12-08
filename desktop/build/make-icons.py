"""icon.png (1024x1024) -> icon.icns (Mac) and icon.ico (Windows, 16-256 px). Needs Pillow."""
from pathlib import Path
from PIL import Image

here = Path(__file__).parent
img = Image.open(here / "icon.png").convert("RGBA")
img.save(here / "icon.icns")
# Windows shows icons small: crop the Mac margin away so the gavel fills more of the square
win = img.crop((84, 84, 940, 940))
win.save(here / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icon.icns and icon.ico written")
