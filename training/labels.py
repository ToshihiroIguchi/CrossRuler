"""labels.py out_folder parts [seed] : synthetic pictures of printed lengths beside scale bars, 250 in every part, made in parallel.

The target holds one class per pixel, set in the middle of each character only: 0 to 9, point, micro sign or u, m, n, c, any other
character, background. 255 marks characters that can hardly be seen; they are not taught."""
import io, os, sys, warnings, numpy as np
from multiprocessing import Pool
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage as nd
import synth
H, W = 128, 320
CHARS = '0123456789.umnc'           # u stands for the micro sign as well; then 15 other glyph; 16 background
OTHER, BG = 15, 16
F = 'C:/Windows/Fonts/'
NAMES = ['arial','arialbd','ariali','arialbi','ARIALN','ARIALNB','times','timesbd','timesi','timesbi','calibri','calibrib','calibrii','tahoma','tahomabd','verdana','verdanab','segoeui','segoeuib','seguisb','consola','consolab','cambriab','georgia','georgiab','cour','courbd','bahnschrift','trebuc','trebucbd','framd','lucon','micross','pala','palab','constan','corbel','candara','sylfaen','l_10646']
WEIGHT = {'arial': 6, 'arialbd': 5, 'ariali': 2, 'arialbi': 2, 'times': 3, 'timesbd': 2, 'segoeui': 2, 'calibri': 2, 'tahoma': 2}
FILES = [n for n in NAMES if os.path.exists(F + n + '.ttf')]; P = np.array([WEIGHT.get(n, 1) for n in FILES], float); P /= P.sum()
CACHE = {}
def font(n, s):
    if (n, s) not in CACHE: CACHE[n, s] = ImageFont.truetype(F + n + '.ttf', s)
    return CACHE[n, s]
def number(r):
    k = r.random()
    if k < .45: v = str(r.choice([1, 2, 3, 4, 5, 10, 20, 25, 30, 40, 50, 100, 200, 250, 300, 400, 500, 1000, 2000, 5000]))
    elif k < .78: v = r.choice(['{:.2f}', '{:.1f}']).format(r.choice([1, 2, 3, 4, 5, 6, 8, 10, 20, 30, 40, 50, 100, 500, .5, .2, .1, .25]))
    elif k < .88: v = f'{r.uniform(0, 100):.{r.integers(0, 3)}f}'
    else: v = ''.join(r.choice(list('0123456789'), r.integers(1, 5)))
    return v
def label(r):
    s = number(r) + str(r.choice(['', ' ', ' '])); u = str(r.choice(['µm', 'μm', 'um', 'nm', 'mm', 'cm'], p=[.36, .1, .12, .24, .14, .04]))
    return s + ('[' + u + ']' if r.random() < .05 else u)
def other(r):
    k = r.random()
    if k < .3: return f'{r.choice(["", "x", "X", "x ", "Mag = "])}{r.choice(["1,000", "20,000", "2.20 K X", "50", "300", "15.0k", "1.0k", "5000"])}'
    if k < .55: return f'{number(r)}{r.choice(["kV", " kV", " keV", "Pa", " pA", "°", " °C", " %", "V"])}'
    if k < .7: return str(r.choice(['WD', 'WD = ', 'HV', 'SE(U)', 'SEI', 'EHT = ', 'mag', 'Signal A = SE2', 'BSE-COMPO', 'SU3500', 'TM3030', 'HMMD8.0', '(a)', '(b)', 'c', 'd', '(d)', 'e2', 'NONE', 'HFW', '6-turn', '3 min', '10 nA', '4 inch', '2 min', '20 Hz', '100 rpm', '5 mol', '300 K', '1 in', '40 mV', 'Distance (nm)', 'Size (µm)', '100 nm/s']))
    if k < .8: return f'{r.integers(1, 13)}/{r.integers(1, 29)}/20{r.integers(10, 27)}'
    return ''.join(r.choice(list('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -/:=(),'), r.integers(2, 12)))
def write(d, t, s, x, y, f, gap):
    """Draw glyph by glyph; the core of a glyph is the middle of its ink sideways and of the digit height upright."""
    b = f.getbbox('0'); top, bot = y + b[1], y + b[3]; boxes = []
    for i, c in enumerate(s):
        a = f.getlength(c)
        if c != ' ':
            q = f.getbbox(c); d.text((x, y), c, 255, font=f); x0, x1 = x + q[0], x + q[2]; k = CHARS.find({'µ': 'u', 'μ': 'u'}.get(c, c))
            m, w = (x0 + x1) / 2, max(3, .5 * (x1 - x0)); h = bot - top
            if c == '.': u, v = bot - max(3, .22 * h), bot + 1
            else: u, v = top + .3 * h, bot - .15 * h
            boxes.append((m - w / 2, u, m + w / 2, v, k if k >= 0 else OTHER))
        x += a + gap
    for q in boxes: t.rectangle([round(q[0]), round(q[1]), round(q[2]) - 1, round(q[3]) - 1], fill=q[4])
    return x, top, bot
def back(r, pool):
    k = r.random()
    if k < .25: g = np.full((H, W), r.choice([0, 0, 0, 20, 45, 235, 255, 255]).astype(float))
    elif k < .65 and len(pool):
        p = pool[r.integers(len(pool))]; z = r.uniform(.5, 2.2); n = p.shape[0]; y, x = np.mgrid[:H, :W] / z; m = lambda q: np.abs((q + n - 1) % (2 * n - 2) - (n - 1))
        g = nd.map_coordinates(p.astype(np.float32), [m(y + r.uniform(0, n)), m(x + r.uniform(0, n))], order=1); g = (g - g.mean()) / (g.std() + 1e-6) * r.uniform(8, 55) + r.uniform(20, 225)
    else:
        g = np.zeros((H, W))
        for _ in range(r.integers(1, 4)):
            q = nd.gaussian_filter(r.standard_normal((H, W)), np.exp(r.uniform(np.log(.5), np.log(20), 2))); q /= q.std() + 1e-9
            if r.random() < .3: q = np.tanh(4 * (q - r.uniform(-1, 1)))
            g += q * r.uniform(.2, 1)
        g = g / (g.std() + 1e-9) * r.uniform(5, 60) + r.uniform(10, 240)
    if r.random() < .4: # an information bar or a panel edge
        e = int(r.integers(10, H - 10)); v = r.choice([0, 0, 30, 60, 255, 255]); g[e:] = v
        if r.random() < .4: g[e:e + r.integers(1, 3)] = 255 - v
    return np.clip(g, 0, 255)
def sample(r, pool):
    g = back(r, pool); T = Image.new('L', (W, H), BG); dt = ImageDraw.Draw(T)
    s = np.exp(r.uniform(np.log(11), np.log(46))); name = FILES[r.choice(len(FILES), p=P)]; pix = r.random() < .12
    lines = r.integers(1, 4); y = r.uniform(-4, 40); im = Image.new('L', (W, H)); d = ImageDraw.Draw(im); d.fontmode = '1' if r.random() < .12 else 'L'; box = []
    for l in range(lines):
        size = max(9, int(s * (r.uniform(.6, 1.3) if l else 1))); f = font(name if r.random() < .8 else FILES[r.choice(len(FILES), p=P)], size); x = r.uniform(-20, W * .7); x0 = x
        for w in range(r.integers(1, 4)):
            t = label(r) if r.random() < .65 else other(r); a, top, bot = write(d, dt, t, x, y, f, r.uniform(-.02, .06) * size)
            box.append((x, top, a, bot)); x = a + size * r.uniform(.6, 2.5)
            if x > W: break
        k = r.random()
        if k < .55: # bar, plain, with end marks, ticks or arrows, at some distance from the text
            yb = bot + size * r.uniform(.2, .8); th = max(1, size * r.uniform(.04, .35)); xa, xb = sorted(r.uniform(-60, W + 60, 2))
            if xb - xa > 25:
                if r.random() < .25:
                    for q in np.linspace(xa, xb, 11): d.rectangle([q, yb, q + max(1, size * .1), yb + size * .35], fill=255)
                else:
                    d.rectangle([xa, yb, xb, yb + th], fill=255)
                    if r.random() < .5:
                        e = size * r.uniform(.2, .6)
                        for q in (xa, xb): d.rectangle([q, yb - e, q + max(1, th * .7), yb + th + e], fill=255)
                yb += th
            y = yb + size * r.uniform(.1, .5)
        else:
            if k < .7: # bar in line with the text
                m = (top + bot) / 2; e = size * r.uniform(.3, .8); d.line([x0 - e - r.uniform(20, 150), m, x0 - e, m], 255, max(1, int(size * .1))); d.line([a + e, m, a + e + r.uniform(20, 150), m], 255, max(1, int(size * .1)))
            y = bot + size * r.uniform(.1, 1)
        if y > H - 8: break
    a = np.asarray(im) / 255.
    if pix and s < 30 and r.random() < .5: # letters made of separate dots
        c = int(r.integers(2, 4)); q = im.resize((W // c + 1, H // c + 1), Image.BOX); a = np.kron(np.asarray(q) > r.uniform(70, 130), np.ones((c, c)))[:H, :W].astype(float)
        if c > 2 or r.random() < .5: m = np.ones((c, c)); m[-1] = m[:, -1] = r.uniform(0, .7); a = a * np.tile(m, (H // c + 1, W // c + 1))[:H, :W]
        a = nd.gaussian_filter(a, r.uniform(0, .8))
    elif pix: k = r.uniform(1.3, 3); q = im.resize((int(W / k), int(H / k)), Image.BOX); a = np.asarray(q.resize((W, H), Image.NEAREST if r.random() < .6 else Image.BICUBIC)) / 255.; a = np.clip(a * r.uniform(1, 1.6), 0, 1)
    b0 = box[0]; dark = r.random() < .5
    if r.random() < .3: # label with its own background
        p = r.uniform(2, 14); v = 255. if dark else 0.; yy = slice(int(max(0, b0[1] - p)), int(max(1, b0[3] + p + r.uniform(0, 20)))); xx = slice(int(max(0, b0[0] - p)), int(max(1, b0[2] + p))); g[yy, xx] = v; g = g.copy()
    here = nd.uniform_filter(g, 25); loc = here[int(np.clip((b0[1] + b0[3]) / 2, 0, H - 1)), int(np.clip((b0[0] + b0[2]) / 2, 0, W - 1))]
    if r.random() < .9: dark = loc > 135
    ink = r.uniform(0, 60) if dark else r.uniform(195, 255)
    if r.random() < .12: # outlined letters
        o = nd.maximum_filter(nd.gaussian_filter(a, .5), 2 * int(r.integers(1, 3)) + 1); g = g * (1 - o) + (255 - ink) * o
    T = np.asarray(T).copy(); T[(np.abs(nd.uniform_filter(g, 9) - ink) < 45) & (T != BG)] = 255   # hardly visible: not taught
    g = g * (1 - a) + ink * a; g = nd.gaussian_filter(g, r.choice([0, r.uniform(.3, 1), r.uniform(.8, .035 * s + .9)]))
    if r.random() < .5: # the photograph is stored small and enlarged again by the app
        k = r.uniform(1, max(1.05, min(3, s / 8))); q = Image.fromarray(np.uint8(np.clip(g, 0, 255))).resize((int(W / k), int(H / k)), Image.BILINEAR if r.random() < .5 else Image.LANCZOS)
        if r.random() < .6: q = jpeg(r, q)
        g = np.asarray(q.resize((W, H), Image.BICUBIC), float)
    if r.random() < .25: # specks away from the letters
        g = g.copy()
        for _ in range(r.integers(1, 12)):
            u, v, e = int(r.integers(0, H - 4)), int(r.integers(0, W - 4)), int(r.integers(1, 4))
            if (T[max(0, u - 9):u + 10, max(0, v - 12):v + 13] == BG).all(): g[u:u + e, v:v + e] = r.choice([0, 255])
    if r.random() < .5: g = g + r.standard_normal((H, W)) * r.uniform(0, 14)
    if r.random() < .3: g = np.asarray(jpeg(r, Image.fromarray(np.uint8(np.clip(g, 0, 255)))), float)
    return np.uint8(np.clip(g, 0, 255)), T
def jpeg(r, q):
    b = io.BytesIO(); q.save(b, 'JPEG', quality=int(r.integers(35, 95))); return Image.open(b).convert('L')
def grain_image(seed):
    """An image of grains as background."""
    warnings.simplefilter('ignore')
    try: g = synth.normalise(synth.sample(np.random.default_rng(seed))[0]); return np.float16(np.clip(g, -4, 4)) if np.isfinite(g).all() else None
    except Exception: return None
def part(a):
    folder, k, seed = a; r = np.random.default_rng(seed + k); pool = np.load(f'{folder}/grains.npy'); R = [sample(r, pool) for _ in range(250)]
    np.savez(f'{folder}/part{k}.npz', x=np.stack([x for x, _ in R]), t=np.stack([t for _, t in R]))
if __name__ == '__main__':
    folder, parts = sys.argv[1], int(sys.argv[2]); seed = int(sys.argv[3]) if len(sys.argv) > 3 else 0; os.makedirs(folder, exist_ok=True)
    with Pool(9) as p:
        np.save(f'{folder}/grains.npy', np.stack([g for g in p.map(grain_image, range(5000000, 5000360)) if g is not None]))
        p.map(part, [(folder, k, seed) for k in range(parts)], chunksize=1)
