"""Build every Tansu icon from the owner's logo artwork.

Usage: python -I scripts/make-icons.py <source image>
The source is the owner's original (a green power symbol on black). The black
background is kept; images are only cropped, cleaned and resampled.
"""
import sys
from pathlib import Path
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
# Centre of the ring in the original 736x1308 artwork. The drips hang below it,
# so centring on the whole symbol would push the ring up.
RING_X, RING_Y = 378, 634
FULL_SIDE = 440   # ring plus the top of the drips
TIGHT_SIDE = 340  # ring only, for sizes where the drips turn to noise


def crop(src: Image.Image, side: int) -> Image.Image:
    h = side // 2
    return src.crop((RING_X - h, RING_Y - h, RING_X + h, RING_Y + h))


def clean(im: Image.Image, size: int) -> Image.Image:
    im = im.filter(ImageFilter.MedianFilter(3)).resize((size, size), Image.LANCZOS)
    if size >= 128:
        im = im.filter(ImageFilter.UnsharpMask(radius=2, percent=60, threshold=3))
    return _blacken(im)


def _blacken(im: Image.Image) -> Image.Image:
    """Turn the JPEG noise in the background into true black."""
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            if max(r, g, b) < 16:
                px[x, y] = (0, 0, 0)
    return im


def main() -> None:
    src = Image.open(sys.argv[1]).convert("RGB")
    full = clean(crop(src, FULL_SIDE), 1024)
    tight = clean(crop(src, TIGHT_SIDE), 256)

    def at(size: int) -> Image.Image:
        base = tight if size <= 64 else full
        return base.resize((size, size), Image.LANCZOS)

    full.save(ROOT / "brand/logo-1024.png")
    full.save(ROOT / "build/icon.png")
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    for ico in ("build/icon.ico", "island/Assets/icon.ico"):
        at(256).save(ROOT / ico, sizes=[(s, s) for s in ico_sizes],
                     append_images=[at(s) for s in ico_sizes[:-1]])
    for name, size in (("build/tray.png", 16), ("build/tray@1.5x.png", 24), ("build/tray@2x.png", 32),
                       ("src/assets/logo.png", 128), ("src/assets/logo-small.png", 64)):
        # The site keeps the earlier three-bar mark as its favicon, by the owner's choice.
        at(size).save(ROOT / name)


if __name__ == "__main__":
    main()
