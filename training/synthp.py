"""Synthetic images of separate, touching and overlapping particles with exact outlines, for training."""
import numpy as np
from scipy import ndimage as nd
from scipy.spatial import cKDTree
from PIL import Image
from synth import smooth, text, normalise

def cells(r, n, size):
    """A net of lines, as on the surface of solidified particles: not a boundary between particles."""
    k = max(4, int(2 * (n / size) ** 2)); P = r.random((k, 2)) * n; y, x = np.mgrid[:n, :n].astype(float)
    d, _ = cKDTree(P).query(np.c_[(x + 1.5 * smooth(r, n, size / 2)).ravel(), (y + 1.5 * smooth(r, n, size / 2)).ravel()], k=2); e = (d[:, 1] - d[:, 0]).reshape(n, n) / 2
    return np.exp(-.5 * (e / r.uniform(.6, 1.4)) ** 2)

def outline(r, kind, rough):
    """Radius over the angle, 1 on average, as a table of 256 values; elongation is applied elsewhere."""
    t = np.arange(256) / 256 * 2 * np.pi; q = np.ones(256)
    if kind in ('angular', 'plate'):
        k = r.integers(3, 9); a = np.sort((np.arange(k) + r.uniform(-.35, .35, k)) / k * 2 * np.pi + r.random() * 7); h = r.uniform(.75, 1.1, k)
        q = np.min(h[:, None] / np.maximum(.05, np.cos(t[None] - a[:, None])), 0); q = np.minimum(q, 1.8)
        q = nd.gaussian_filter1d(q, r.uniform(1, 6), mode='wrap')
    for k in range(2, 12): q = q + rough * r.standard_normal() / k * np.cos(k * t + r.random() * 7) * (1.4 if k < 5 else 1)
    return np.maximum(q, .25) / np.sqrt(np.mean(np.maximum(q, .25) ** 2))

def sample(r, n=256):
    """Image, outline, class (0 particle, 1 background, 2 lettering) and number of the particle, 0 is background."""
    y, x = np.mgrid[:n, :n].astype(float); size = np.exp(r.uniform(np.log(6), np.log(75))); spread = r.choice([.12, .35, .6, .9], p=[.25, .3, .25, .2])
    tem = r.random() < .16; fam = r.choice(['round', 'smooth', 'angular', 'plate', 'rod', 'mix'], p=[.32, .18, .2, .1, .08, .12])
    cover = r.choice([np.exp(r.uniform(np.log(.01), np.log(.5))), r.uniform(.5, 1.2), r.uniform(1.2, 3.5)], p=[.3, .4, .3] if not tem else [.6, .4, 0])
    rad = []; area = 0
    while area < cover * (n + 2 * size) ** 2 and len(rad) < 900:
        q = max(2.5, .5 * size * np.exp(np.clip(r.standard_normal(), -2.2, 2.2) * spread)); rad.append(q); area += np.pi * q * q
    rad = np.array(rad)
    if r.random() < .6: rad = np.sort(rad)[::-1] if r.random() < .5 else rad                       # small ones on top, or any order
    m = len(rad) + 1; C = r.uniform(-size, n + size, (m - 1, 2))
    if r.random() < .35: k = r.integers(1, 7); c = r.random((k, 2)) * n; C = c[r.integers(k, size=m - 1)] + r.standard_normal((m - 1, 2)) * r.uniform(.8, 3) * size * np.sqrt(m / k) / 3     # clusters
    elif r.random() < .6 and m < 500:                                                             # touching rather than overlapping
        for _ in range(25):
            d = C[:, None] - C[None]; l = np.hypot(d[..., 0], d[..., 1]) + 1e-6; s = np.maximum(0, .97 * (rad[:, None] + rad[None]) - l); np.fill_diagonal(s, 0); C = C + (d / l[..., None] * s[..., None] * .35).sum(1)
    lab = np.zeros((n, n), np.int32); g = np.zeros((n, n)); mode = r.choice(['dark', 'mid', 'bright'], p=[.5, .28, .22]); amp = np.exp(r.uniform(np.log(.6), np.log(2.5)))
    back = {'dark': -r.uniform(.6, 3), 'mid': -r.uniform(-.2, .9), 'bright': r.uniform(.4, 2)}[mode]; bg = back + r.uniform(0, .4) * smooth(r, n, r.uniform(8, 60)) + r.uniform(0, .3) * smooth(r, n, r.uniform(1, 4))
    k = r.random()                                                                                # grounds that are not particles
    if k < .2:                                                                                    # a filter with holes, sparse or dense
        c = int(n * n * np.exp(r.uniform(np.log(2e-4), np.log(8e-3)))) + 2; p = r.random((c, 2)) * n; d, i = cKDTree(p).query(np.c_[x.ravel(), y.ravel()]); q = r.uniform(1.5, min(9, .45 * n / np.sqrt(c) + 1.5)) * r.uniform(.6, 1.2, c)
        bg = bg - amp * r.uniform(.4, 2) * (1 / (1 + np.exp((d - q[i]) / .5))).reshape(n, n)
        if r.random() < .3: bg = bg + amp * r.uniform(.1, .5) * np.exp(-.5 * ((d - q[i] - 1) / .8) ** 2).reshape(n, n)
    elif k < .38:                                                                                 # a grainy film: much weaker than the particles on it
        c = int(n * n / r.uniform(4, 22) ** 2) + 2; p = r.random((c, 2)) * n; d, i = cKDTree(p).query(np.c_[(x + smooth(r, n, 4)).ravel(), (y + smooth(r, n, 4)).ravel()], k=2); f = r.uniform(.05, .35) * amp
        bg = bg + f * r.standard_normal(c)[i[:, 0]].reshape(n, n) - f * r.uniform(0, 1.5) * np.exp(-.5 * ((d[:, 1] - d[:, 0]) / 1.5) ** 2).reshape(n, n)
    elif k < .46:                                                                                 # rectangles left by earlier scans, stains, scratches
        for _ in range(r.integers(1, 4)):
            a, b, c, d = r.uniform(-.3 * n, n, 2).tolist() + r.uniform(.2 * n, n, 2).tolist(); bg = bg + r.uniform(-.4, .4) * amp * ((x > a) & (x < a + c) & (y > b) & (y < b + d))
        if r.random() < .6: q = smooth(r, n, r.uniform(8, 40)) > r.uniform(.6, 1.8); bg = bg + r.uniform(-.5, .3) * amp * nd.gaussian_filter(q.astype(float), r.uniform(.7, 4))
        for _ in range(r.integers(0, 4)): a = r.random() * np.pi; bg = bg + r.uniform(-.4, .4) * amp * np.exp(-.5 * (((x - r.random() * n) * np.cos(a) + (y - r.random() * n) * np.sin(a)) / r.uniform(.6, 2)) ** 2)
    g = bg.copy(); net = cells(r, n, r.uniform(5, 16)); tex = smooth(r, n, r.uniform(.8, 4)); light = r.random() * 2 * np.pi; rim = r.uniform(0, 1.6) * amp; lit = r.uniform(0, .8) * amp; tone = r.choice([.1, .35, .8], p=[.4, .35, .25]); depth = r.choice([0, r.uniform(.3, 1.8)])
    netted, rough = r.uniform(0, 1) if r.random() < .5 else 0, r.uniform(0, 1) if r.random() < .5 else 0; shade = r.uniform(0, 1.3) * amp if r.random() < .7 else 0; dens = np.zeros((n, n)); uneven = r.choice([.0, .05, .12, .22]); lumpy = r.choice([0, .1, .6], p=[.55, .3, .15])
    for k in range(m - 1):
        f = fam if fam != 'mix' else r.choice(['round', 'smooth', 'angular', 'plate', 'rod']); R = rad[k]; st = {'round': r.uniform(1, 1.12), 'smooth': r.uniform(1, 1.7), 'angular': r.uniform(1, 1.8), 'plate': r.uniform(1, 4), 'rod': r.uniform(2, 6)}[f]
        ext = int(R * np.sqrt(st) * 1.9 + 6); cx, cy = C[k]; x0, x1, y0, y1 = max(0, int(cx) - ext), min(n, int(cx) + ext), max(0, int(cy) - ext), min(n, int(cy) + ext)
        if x0 >= x1 or y0 >= y1: continue
        s = np.s_[y0:y1, x0:x1]; t = r.random() * np.pi; dx, dy = x[s] - cx, y[s] - cy; u, v = (dx * np.cos(t) + dy * np.sin(t)) / np.sqrt(st), (-dx * np.sin(t) + dy * np.cos(t)) * np.sqrt(st)
        o = outline(r, f, 0 if f == 'round' and r.random() < .7 else uneven if f != 'round' else .04); rho = np.hypot(u, v) / (R * o[np.int32((np.arctan2(v, u) / (2 * np.pi) % 1) * 256) % 256]); q = rho < 1
        if q.sum() < 6: continue
        if tem:
            a = r.uniform(.5, 1.3); dens[s] += q * a * (np.sqrt(np.maximum(0, 1 - rho ** 2)) if f in ('round', 'smooth') else 1) * (1 + .3 * r.uniform(0, 1) * tex[s]); lab[s][q] = k + 1; continue
        if shade: g[s] -= ~q * shade * np.exp(-np.maximum(0, rho - 1) * R / (.12 * R + 1.5)) * (.4 if r.random() < .5 else 1)       # darker around a particle in front
        z = np.sqrt(np.maximum(0, 1 - rho ** 2)); h = tone * amp * r.standard_normal() - depth * (1 - (k + 1) / m) * amp * r.uniform(.6, 1)
        w = h + rim * (np.exp(-(1 - rho) * R / (.07 * R + 1)) if f not in ('plate',) else np.exp(-(1 - rho) * R / 1.5)) + lit * rho * np.cos(np.arctan2(dy, dx) - light)
        if f in ('angular', 'plate') and r.random() < .7:                                         # facets
            for _ in range(r.integers(1, 5)): a = r.random() * 7; w = w + amp * r.uniform(-.5, .5) * ((dx * np.cos(a) + dy * np.sin(a)) > R * r.uniform(-.6, .6))
        w = w + amp * netted * r.uniform(0, 1.4) * r.choice([-1, 1], p=[.6, .4]) * net[s] + amp * rough * r.uniform(0, .8) * tex[s]
        if f == 'round' and R > 14 and r.random() < .35:                                          # small balls that sit on the surface belong to it
            for _ in range(r.integers(1, 5)):
                a, b, c = r.random() * 7, R * r.uniform(0, .75), R * r.uniform(.06, .18); e = np.hypot(dx - b * np.cos(a), dy - b * np.sin(a)) / c; w = np.where(e < 1, w + amp * r.uniform(.1, .6) + rim * .6 * np.exp(-(1 - e) * c / 1.2), w - .5 * amp * np.exp(-np.maximum(0, e - 1) * c / 1.5))
        if f in ('round', 'smooth') and R > 16 and r.random() < lumpy:                              # one particle with a surface full of bumps
            c = max(6, int((ext / r.uniform(3, max(4, .22 * R))) ** 2)); p = r.uniform(-ext, ext, (min(c, 1500), 2)); d, _ = cKDTree(p).query(np.c_[dx.ravel(), dy.ravel()]); d = d.reshape(dx.shape); w = w + amp * r.uniform(.4, 1.4) * (.5 - np.minimum(d / (np.median(d) * 2 + 1e-6), 1.2))
        g[s] = np.where(q, w, g[s]); lab[s][q] = k + 1
    if tem: g = bg * .3 - dens * r.uniform(.8, 3) * amp
    for l, cnt in zip(*np.unique(lab, return_counts=True)):                                        # parts too small to see belong to the ground
        if l and cnt < 8: lab[lab == l] = 0
    cls = np.uint8(lab == 0); g = nd.gaussian_filter(g, r.uniform(.3, 1.5)); g = g + r.uniform(0, 1) * smooth(r, n, r.uniform(40, 120)); g = g * (1 + r.uniform(0, .4) * np.clip(smooth(r, n, 80), -1, 1))
    z = nd.gaussian_filter(r.standard_normal((n, n)), r.uniform(.3, .9)); g = g + np.exp(r.uniform(np.log(.03), np.log(.7))) * z / z.std()
    if r.random() < .2: a = np.percentile(g, r.uniform(.5, 10)); b = np.percentile(g, r.uniform(90, 99.8)); g = np.clip(g, a, max(b, a + .1))    # too much contrast
    if r.random() < .3:
        t, box, val = text(r, n); lo, hi = g.min(), g.max(); lo, hi = lo - .2 * (hi - lo), hi + .2 * (hi - lo); f, k = (hi, lo) if val else (lo, hi)
        g = np.where(box, k, g); g = g * (1 - t) + f * t; cls[(nd.maximum_filter(t, 3) > .1) | box] = 2
    if r.random() < .3: q = r.uniform(.4, .9); s = max(8, int(n * q)); im = Image.fromarray(g.astype(np.float32)); g = np.asarray(im.resize((s, s), 2).resize((n, n), 3))
    edge = np.zeros((n, n), bool); a = lab[:, 1:] != lab[:, :-1]; edge[:, 1:] |= a; edge[:, :-1] |= a; a = lab[1:] != lab[:-1]; edge[1:] |= a; edge[:-1] |= a
    return g.astype(np.float32), edge, cls, lab

if __name__ == '__main__':
    import time, sys
    r = np.random.default_rng(int(sys.argv[2]) if len(sys.argv) > 2 else 1); t = time.time(); N = 24; T = []
    for k in range(N):
        g, e, c, l = sample(r); q = np.uint8(np.clip(normalise(g) * 45 + 128, 0, 255)); o = np.stack([q] * 3, -1); o[c == 1] = o[c == 1] // 2 + (0, 0, 90); o[c == 2] = (0, 200, 0); o[e] = (255, 40, 0); T.append(np.hstack([np.stack([q] * 3, -1), o]))
    print((time.time() - t) / N, 's per image'); Image.fromarray(np.vstack([np.hstack(T[k:k + 4]) for k in range(0, N, 4)])).save(sys.argv[1])
