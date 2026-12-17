"""Makes docs/banner.jpg, the GitHub banner: the plaza at midday with the name over it.
Usage: python3 tools/make-banner.py <midday still, 3840x2160> docs/banner.jpg"""
import sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

src, out = sys.argv[1], sys.argv[2]
W, H, K = 1280, 400, 2                       # drawn at 2x for sharp text
w, h = W * K, H * K
im = Image.open(src).convert('RGB')
# crop a wide band around the plaza, characters a bit right of centre
s = w / im.width * 1.25
im = im.resize((int(im.width * s), int(im.height * s)), Image.LANCZOS)
cx, cy = int(im.width * 0.45), int(im.height * 0.50)   # the pair sits right of the words
L = max(0, min(cx - int(w * 0.58), im.width - w)); T = cy - int(h * 0.55)
im = im.crop((L, T, L + w, T + h))
# a soft dark wash on the left for the words
wash = Image.new('L', (w, h))
for x in range(w):
    t = x / w
    a = 0.78 * max(0.0, 1 - t / 0.6) ** 1.4   # dark behind the words, clear by 60%
    for_y = int(255 * a)
    wash.paste(for_y, (x, 0, x + 1, h))
im = Image.composite(Image.new('RGB', (w, h), (10, 32, 58)), im, wash)
d = ImageDraw.Draw(im)
R = '/System/Library/Fonts/SFNSRounded.ttf'
def f(size, wt):
    ft = ImageFont.truetype(R, size * K)
    try: ft.set_variation_by_axes([wt])
    except Exception: pass
    return ft
fT, fS, fP = f(100, 900), f(28, 600), f(19, 700)
x0, y0 = 64 * K, 96 * K
# title, with "N" in ice blue and a soft drop shadow
parts = [('Drop', (255, 255, 255)), ('N', (143, 216, 255)), ('Sprig', (255, 255, 255))]
sh = Image.new('RGBA', (w, h)); ds = ImageDraw.Draw(sh); x = x0
for t, c in parts: ds.text((x, y0 + 5 * K), t, font=fT, fill=(6, 20, 40, 170)); x += d.textlength(t, font=fT)
im.paste(sh.filter(ImageFilter.GaussianBlur(3 * K)), (0, 0), sh.filter(ImageFilter.GaussianBlur(3 * K)))
x = x0
for t, c in parts: d.text((x, y0), t, font=fT, fill=c); x += d.textlength(t, font=fT)
ty = y0 + 128 * K
for i, line in enumerate(["A tiny jelly pet and its robot-elf buddy,", "living on your Mac's desktop."]):
    d.text((x0 + 2 * K, ty + i * 38 * K), line, font=fS, fill=(240, 248, 255))
pill = 'Free live wallpaper  ·  macOS 26+'
pw = d.textlength(pill, font=fP); py = ty + 96 * K
ov = Image.new('RGBA', (w, h)); do = ImageDraw.Draw(ov)
do.rounded_rectangle((x0, py, x0 + pw + 40 * K, py + 40 * K), radius=20 * K, fill=(255, 255, 255, 46), outline=(255, 255, 255, 140), width=2 * K)
im.paste(ov, (0, 0), ov)
d.text((x0 + 20 * K, py + 20 * K), pill, font=fP, fill=(255, 255, 255), anchor='lm')
im.resize((W * 2, H * 2), Image.LANCZOS).save(out, quality=90)   # 2560x800 for Retina
print('wrote', out)
