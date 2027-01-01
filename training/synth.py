"""Synthetic images of packed grains with exact boundaries, for training. Independent of the generator used by the tests of the app."""
import numpy as np
from scipy import ndimage as nd
from scipy.spatial import cKDTree
from PIL import Image, ImageDraw, ImageFont

def smooth(r, n, s):
    f = nd.gaussian_filter(r.standard_normal((n, n)), s, mode='wrap'); return f / (f.std() + 1e-9)

def typical(lab):
    """Median diameter of the labelled parts, without specks; 0 if there are none. Blur beyond a share of it hides the outlines."""
    a = np.unique(lab, return_counts=True)[1]; a = a[a > 20]; return float(np.sqrt(4 * np.median(a) / np.pi)) if len(a) else 0.

def seeds(r, n, size):
    """Random packing of discs: large ones first, on a hash grid."""
    spread = r.choice([0.15, 0.3, 0.5, 0.75], p=[.2, .4, .25, .15]); pad = 1.5 * size; L = n + 2 * pad
    rad = np.sort(0.42 * size * np.exp(np.clip(r.standard_normal(int(1.3 * L * L / size ** 2)), -2, 2) * spread))[::-1]
    if size > 28 and r.random() < .3:
        q = size * r.uniform(.15, .35); q = max(q, 7); big = rad[rad > .3 * size]; big = big[r.random(len(big)) < r.uniform(.25, .8)]
        rad = np.sort(np.r_[big, .42 * q * np.exp(np.clip(r.standard_normal(min(3500, int(1.3 * L * L / q ** 2))), -2, 2) * .3)])[::-1]
    P, R = np.zeros((len(rad), 2)), np.zeros(len(rad)); k = 0
    for q in rad:
        c = r.random((24, 2)) * L - pad
        if k:
            d = np.hypot(c[:, None, 0] - P[None, :k, 0], c[:, None, 1] - P[None, :k, 1]) - 0.92 * (R[None, :k] + q)
            ok = np.nonzero(d.min(1) > 0)[0]
            if not len(ok): continue
            c = c[ok[0]]
        else: c = c[0]
        P[k], R[k] = c, q; k += 1
    return P[:k], R[:k]

def grains(r, n=256):
    size = np.exp(r.uniform(np.log(12), np.log(80))); P, R = seeds(r, n, size)
    if r.random() < .25: P = P.copy(); stretch = r.uniform(1, 1.8)
    else: stretch = 1
    a = r.random() * np.pi; ca, sa = np.cos(a), np.sin(a)
    y, x = np.mgrid[:n, :n].astype(float)
    w = r.uniform(0, .06) * size; x = x + w * smooth(r, n, .25 * size + 1); y = y + w * smooth(r, n, .25 * size + 1)
    u, v = (x * ca + y * sa) / stretch, -x * sa + y * ca
    Q = np.c_[(P[:, 0] * ca + P[:, 1] * sa) / stretch, -P[:, 0] * sa + P[:, 1] * ca]
    d, i = cKDTree(Q).query(np.c_[u.ravel(), v.ravel()], k=min(14, len(R))); d = d - R[i]
    o = np.argsort(d, 1)[:, :3]; d = np.take_along_axis(d, o, 1).reshape(n, n, 3); i = np.take_along_axis(i, o, 1).reshape(n, n, 3)
    return size, i, d

FONT = [ImageFont.truetype(f'C:/Windows/Fonts/{f}', s) for f in ('arial.ttf', 'times.ttf', 'arialbd.ttf') for s in (14, 20, 30, 44)]
def text(r, n):
    im = Image.new('L', (n, n)); g = ImageDraw.Draw(im); box = np.zeros((n, n), bool); val = 255 if r.random() < .75 else 0
    for _ in range(r.integers(1, 4)):
        x, y = int(r.integers(-10, n - 30)), int(r.integers(-5, n - 15)); k = r.random(); f = FONT[r.integers(len(FONT))]
        if k < .6:
            t = str(r.choice(['(a)', '(b)', 'c)', '1 µm', '10 µm', '500 nm', 'D: 0.53 µm', 'x=0.3', 'Pore', 'GS-1', 'SE 10 kV x20,000']))
            if r.random() < .4: b = g.textbbox((x, y), t, f); box[max(0, b[1] - 4):b[3] + 4, max(0, b[0] - 4):b[2] + 4] = True
            g.text((x, y), t, 255, font=f)
        elif k < .85:
            e = (x + int(r.integers(-60, 60)), y + int(r.integers(-60, 60))); g.line([(x, y), e], 255, int(r.integers(1, 5))); g.regular_polygon((*e, 6), 3, int(r.integers(360)), 255)
        else: g.rectangle([x, y, x + int(r.integers(20, 90)), y + int(r.integers(3, 8))], fill=255)
    return np.asarray(im) / 255., box, val

THICK = ('arialbd.ttf', 'arial.ttf', 'ariblk.ttf', 'timesbd.ttf', 'calibrib.ttf', 'consolab.ttf', 'impact.ttf')
def thick(r, n):
    """Mask of large lettering and bars, as in images whose lettering is out of focus too or that are enlarged: strokes of some 4 to 30 pixels."""
    im = Image.new('L', (n, n)); g = ImageDraw.Draw(im); f = ImageFont.truetype('C:/Windows/Fonts/' + str(r.choice(THICK)), int(np.exp(r.uniform(np.log(32), np.log(170)))))
    t = str(r.choice(['(a)', '(b)', 'c)', 'A', 'B', 'E', 'F2', 'H', 'Fig. 3', '10 µm', '500 nm', '1 mm', 'x200', 'T=40', 'N 7', 'SEM', '20 kV', 'L/K'])); x0, y0, x1, y1 = g.textbbox((0, 0), t, f); w, h = x1 - x0, y1 - y0
    g.text((r.uniform(-.5 * w, n - .5 * w) - x0, r.uniform(-.3 * h, n - .7 * h) - y0), t, 255, font=f)
    if r.random() < .35: a, b = (int(v) for v in r.integers(-20, n - 20, 2)); g.rectangle([a, b, a + int(r.integers(40, 200)), b + int(r.integers(5, 20))], fill=255)
    return np.asarray(im) / 255.

def blobs(r, n):
    """Mask of large pores with curved or straight sides, so that not everything thick and black is lettering."""
    y, x = np.mgrid[:n, :n]; m = np.zeros((n, n), bool); big = r.uniform(5, 28); rim = r.uniform(0, .3) * smooth(r, n, .4 * big + 1)
    for _ in range(r.integers(2, 14)):
        t = r.random() * np.pi; u, v = x - r.uniform(0, n), y - r.uniform(0, n); u, v = u * np.cos(t) + v * np.sin(t), v * np.cos(t) - u * np.sin(t); p = r.choice([1, 1.5, 2, 3])
        m |= np.abs(u / (big * r.uniform(.4, 1))) ** p + np.abs(v / (big * r.uniform(.3, 1))) ** p < 1 + rim
    return m

def ink(r, g, cls, blur):
    """Lay thick lettering, mostly black, over an image that is blurred afterwards by `blur`. Returns the image; `cls` is changed."""
    t = thick(r, g.shape[0]); own = r.uniform(0, 2.5); lo, hi = g.min(), g.max(); d = hi - lo; f = lo - r.uniform(0, .3) * d if r.random() < .8 else hi + r.uniform(0, .3) * d
    cls[nd.gaussian_filter(t, np.hypot(own, blur)) > .3] = 2; t = nd.gaussian_filter(t, own); return g * (1 - t) + f * t

def sample(r, n=256):
    """Returns the image (float, any scale), boundary target 0..1 and class mask: 0 grain, 1 pore, 2 lettering."""
    size, i, d = grains(r, n); lab = i[..., 0]; e = (d[..., 1] - d[..., 0]) / 2; m = lab.max() + 1 if lab.size else 1; m = max(m, i.max() + 1)
    y, x = np.mgrid[:n, :n]; g = np.zeros((n, n)); lw = max(.6, r.uniform(.015, .06) * size) if size > 25 else r.uniform(.6, 1.4)
    c1 = np.stack([nd.mean(x, lab, np.arange(m)), nd.mean(y, lab, np.arange(m))], -1); c1 = np.nan_to_num(c1)
    # per boundary: strength and height difference between the neighbours, so that one side of an interface can shine
    a, b = np.minimum(lab, i[..., 1]), np.maximum(lab, i[..., 1]); H = r.standard_normal(m); pair = np.sin(a * 12.9898 + b * 78.233 + r.random() * 9) * 43758.5; pair = pair - np.floor(pair)
    style = r.choice(['dark', 'bright', 'relief', 'halo', 'tone', 'mix'], p=[.23, .17, .14, .12, .2, .14]); amp = np.exp(r.uniform(np.log(.5), np.log(3)))
    vis = np.clip(1 - r.choice([0, .4, .9]) * pair, .05, 1); core = np.exp(-.5 * (e / lw) ** 2)
    if style in ('dark', 'halo', 'mix'): g -= amp * vis * core
    if style == 'bright': g += amp * vis * core
    if style in ('halo', 'mix'): g += r.uniform(.3, 1.6) * amp * np.exp(-.5 * ((e - r.uniform(1.8, 3) * lw) / lw) ** 2) * (1 if r.random() < .5 else (H[lab] > H[i[..., 1]]))
    if style == 'relief' or r.random() < .2:
        t = r.random() * 2 * np.pi; dx, dy = x - c1[lab, 0], y - c1[lab, 1]; q = np.hypot(dx, dy) + 1
        g += amp * r.uniform(.3, 1) * np.exp(-e / (r.uniform(.05, .2) * size)) * (dx * np.cos(t) + dy * np.sin(t)) / q
        g -= amp * r.uniform(.2, .8) * core
    if style == 'tone' or r.random() < .45: g += r.uniform(.2, 1.6) * H[lab] * (.5 if style != 'tone' else 1)
    if r.random() < .35:                                                                      # rough surfaces, different from grain to grain
        k = r.uniform(.8, 3); th = r.random() * np.pi; q = nd.gaussian_filter(r.standard_normal((n, n)), (k, k * r.uniform(1, 4))); q = nd.rotate(np.tile(q, (2, 2)), np.degrees(th), reshape=False, order=1)[n // 2:n // 2 + n, n // 2:n // 2 + n]
        if r.random() < .4: q = -np.maximum(0, q / q.std() - r.uniform(.5, 1.5))
        g += r.uniform(.25, 1.1) * amp * q / (q.std() + 1e-9) * (r.random(m) ** r.uniform(.3, 3))[lab]
    if style != 'tone' and r.random() < .15:                                                  # facets: flat parts of one grain, not separate grains
        th = r.random(m) * 2 * np.pi; f = (x - c1[lab, 0]) * np.cos(th)[lab] + (y - c1[lab, 1]) * np.sin(th)[lab] + (.25 * size * (r.random(m) - .5))[lab]
        g += r.uniform(.2, .6) * amp * (f > 0) * (r.random(m) < r.uniform(.2, .8))[lab]
    if r.random() < .08: g += amp * r.uniform(.6, 1.5) * (e < r.uniform(.08, .2) * size) * (H[lab] > H[i[..., 1]] + r.uniform(-.5, 1))    # wide bright side walls
    if r.random() < .2: g += r.uniform(.8, 3) * (r.random(m) < r.uniform(.1, .6))[lab]       # second kind of grains
    if r.random() < .35:                                                                      # steps on grain surfaces
        th = r.random(m) * np.pi; p = r.uniform(3, 9); s = np.sin((x * np.cos(th)[lab] + y * np.sin(th)[lab]) * 2 * np.pi / p + 1.5 * smooth(r, n, 12))
        g += r.uniform(.2, .9) * amp * s * (r.random(m) < r.uniform(.1, .6))[lab]
    if r.random() < .4: g += r.uniform(.05, .35) * smooth(r, n, r.uniform(1, 3))
    if r.random() < .25:                                                                      # scratches
        for _ in range(r.integers(1, 5)):
            t = r.random() * np.pi; g += r.choice([-1, 1]) * amp * .5 * np.exp(-.5 * (((x - r.random() * n) * np.cos(t) + (y - r.random() * n) * np.sin(t)) / .8) ** 2)
    cls = np.zeros((n, n), np.uint8)
    heavy = r.random() < .15                                                                  # thick lettering, often beside pores
    if r.random() < (.8 if heavy else .45):                                                   # pores at junctions, and spots inside
        tri = (d[..., 2] - d[..., 0]) / 2; pore = tri + .1 * size * smooth(r, n, size / 2) * .5 < r.uniform(0, .12) * size * (smooth(r, n, size) > r.uniform(-.5, 1.5))
        if r.random() < .35: pore |= nd.gaussian_filter((r.random((n, n)) < r.uniform(.05, .6) / size ** 2).astype(float), .05 * size + .7) > .3 / (2 * np.pi * (.05 * size + .7) ** 2)
        if r.random() < (.5 if heavy else .12): pore |= blobs(r, n)
        g = np.where(pore, g.min() - r.uniform(0, 3) + r.uniform(0, .8) * smooth(r, n, r.uniform(2, 10)), g); cls[pore] = 1
        if r.random() < .4: g += r.uniform(.5, 2) * np.exp(-nd.distance_transform_edt(~pore) / 2) * ~pore
    s = r.uniform(.3, 1.6) if r.random() < .7 else min(8, r.uniform(.04, .17) * typical(lab))
    if heavy: g = ink(r, g, cls, s)
    g = nd.gaussian_filter(g, s)                                                              # some are far out of focus
    g = g + r.uniform(0, 1.2) * smooth(r, n, r.uniform(40, 120)); g = g * (1 + r.uniform(0, .5) * np.clip(smooth(r, n, 80), -1, 1))
    z = r.standard_normal((n, n)); z = nd.gaussian_filter(z, r.uniform(.3, .9)); g = g + np.exp(r.uniform(np.log(.03), np.log(.7))) * z / z.std()
    if r.random() < .35:
        t, box, val = text(r, n); lo, hi = g.min(), g.max(); lo, hi = lo - .2 * (hi - lo), hi + .2 * (hi - lo); f, k = (hi, lo) if val else (lo, hi)
        g = np.where(box, k, g); g = g * (1 - t) + f * t; cls[(nd.maximum_filter(t, 3) > .1) | box] = 2
    if r.random() < .3: q = r.uniform(.4, .9); s = max(8, int(n * q)); im = Image.fromarray(g.astype(np.float32)); g = np.asarray(im.resize((s, s), 2).resize((n, n), 3))
    edge = np.zeros((n, n), bool); edge[:, 1:] |= lab[:, 1:] != lab[:, :-1]; edge[1:] |= lab[1:] != lab[:-1]; edge[:, :-1] |= lab[:, 1:] != lab[:, :-1]; edge[:-1] |= lab[1:] != lab[:-1]
    return g.astype(np.float32), edge, cls, lab

def normalise(g, s=None):
    s = s or max(g.shape) / 8; m = nd.gaussian_filter(g, s, mode='nearest'); v = nd.gaussian_filter((g - m) ** 2, s, mode='nearest')
    return np.clip((g - m) / np.sqrt(v + .1 * v.mean() + 1e-6), -5, 5).astype(np.float32)

if __name__ == '__main__':
    import time, sys
    r = np.random.default_rng(1); t = time.time(); N = 24; T = []
    for k in range(N):
        g, e, c, l = sample(r); q = np.uint8(np.clip(normalise(g) * 45 + 128, 0, 255)); o = np.stack([q] * 3, -1); o[e] = (255, 40, 0); o[c == 1] = (0, 90, 255); o[c == 2] = (0, 200, 0); T.append(np.hstack([np.stack([q] * 3, -1), o]))
    print((time.time() - t) / N, 's per image'); Image.fromarray(np.vstack([np.hstack(T[k:k + 4]) for k in range(0, N, 4)])).save(sys.argv[1])
