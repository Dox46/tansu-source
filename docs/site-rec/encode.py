# Turns the recorder's frames (rec/<name>/frames.json) into site/media/<name>.mp4 and .webm, at native pixels.
# Run from the repository root: python docs/site-rec/encode.py site/media hero previews quick
import json, os, sys, subprocess
from PIL import Image, ImageDraw, ImageFilter
M = sys.argv[1]  # site/media
def compose_quick():
    d = json.load(open('quick/frames.json')); os.makedirs('quickc', exist_ok=True)
    W, H = 1920, 1152
    bg = Image.new('RGB', (W, H), (17, 20, 17))
    glow = Image.new('L', (W, H), 0); ImageDraw.Draw(glow).ellipse((W*0.15, -H*0.4, W*0.85, H*0.55), fill=70)
    glow = glow.filter(ImageFilter.GaussianBlur(120))
    bg = Image.composite(Image.new('RGB', (W, H), (29, 90, 64)), bg, glow)
    out = []
    for i, f in enumerate(d['frames']):
        im = Image.open('quick/' + f['name']).convert('RGBA'); w, h = im.size
        mask = Image.new('L', (w, h), 0); ImageDraw.Draw(mask).rounded_rectangle((0, 0, w-1, h-1), 27, fill=255)
        a = Image.eval(im.getchannel('A'), lambda v: v); a = Image.composite(a, Image.new('L', (w, h), 0), mask); im.putalpha(a)
        x, y = (W - w)//2, 150
        sh = Image.new('L', (W, H), 0); ImageDraw.Draw(sh).rounded_rectangle((x, y+20, x+w, y+h+20), 27, fill=150)
        sh = sh.filter(ImageFilter.GaussianBlur(40))
        c = Image.composite(Image.new('RGB', (W, H), (0, 0, 0)), bg, sh)
        c.paste(im, (x, y), im)
        n = f'quickc/q-{i:05d}.jpg'; c.save(n, quality=92); out.append({'name': os.path.basename(n), 't': f['t']})
    json.dump({'frames': out}, open('quickc/frames.json', 'w'))
def encode(src, name, scale, crf_x264, crf_vp9):
    d = json.load(open(src + '/frames.json'))['frames']
    with open(src + '/list.txt', 'w') as L:
        L.write('ffconcat version 1.0\n')
        for i, f in enumerate(d):
            dur = (d[i+1]['t'] - f['t']) / 1000 if i + 1 < len(d) else 0.5
            L.write(f"file '{f['name']}'\nduration {dur:.3f}\n")
        L.write(f"file '{d[-1]['name']}'\n")
    vf = "fps=30,format=yuv420p"  # native pixels, never scaled
    base = ['ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', src + '/list.txt', '-vf', vf, '-an']
    subprocess.run(base + ['-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', str(crf_x264), '-movflags', '+faststart', f'{M}/{name}.mp4'], check=True)
    subprocess.run(base + ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', str(crf_vp9), '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', f'{M}/{name}.webm'], check=True)
    for e in ('mp4', 'webm'): print(name, e, os.path.getsize(f'{M}/{name}.{e}') // 1024, 'KB')
what = sys.argv[2:]
if 'quick' in what: compose_quick(); encode('quickc', 'quick', None, 18, 26)
if 'hero' in what: encode('hero', 'hero', None, 18, 26)
if 'previews' in what: encode('previews', 'previews', None, 19, 27)
