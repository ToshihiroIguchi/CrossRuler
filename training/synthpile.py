"""Synthetic images of piled particles with exact outlines, for training: they cover each other, and hardly any background is left."""
import numpy as np
from scipy import ndimage as nd
from PIL import Image
from synth import smooth, text, ink, normalise
from synthp import outline

def pile(r, n, size, soft):
    """Surface of a heap of rounded bodies seen from above: height, number of the body on top (from 1), distance from its centre, 0 to 1, and
    for crystals the slope of each face in x and y, its own brightness and how close its edge is."""
    spread = r.choice([.1, .2, .35, .55], p=[.25, .35, .25, .15]); layers = r.uniform(2.5, 5); rad = []; area = 0
    while area < layers * (n + 2 * size) ** 2 and len(rad) < 5000:
        q = max(3, .5 * size * np.exp(np.clip(r.standard_normal(), -2, 2) * spread)); rad.append(q); area += np.pi * q * q
    # Each body comes to rest on those below, at the lowest of a few random places. They touch or are joined by short necks.
    near = r.uniform(.65, .85) if soft else r.uniform(.78, .98); rad = np.array(rad); P = np.zeros((len(rad), 3)); tries = r.integers(2, 12)
    for k, q in enumerate(rad):
        c = r.uniform(-size, n + size, (tries, 2)); d = (c[:, None, 0] - P[None, :k, 0]) ** 2 + (c[:, None, 1] - P[None, :k, 1]) ** 2; m = (near * (q + rad[:k])) ** 2 - d
        z = np.max(np.where(m > 0, P[:k, 2] + np.sqrt(np.maximum(0, m)), q), 1, initial=q); b = z.argmin(); P[k] = *c[b], z[b]
    angular = r.choice([0, .25, 1], p=[.5, .3, .2]); long = r.choice([1.1, 1.4, 2], p=[.45, .4, .15]); rough = r.choice([0, .04, .1]); crystal = r.choice([0, .4, 1], p=[.5, .2, .3])
    top = np.full((n, n), -1e9); lab = np.zeros((n, n), np.int32); rho = np.ones((n, n)); C = np.r_[[[0, 0]], P[:, :2]]; face = np.zeros((4, n, n))
    for k, q in enumerate(rad, 1):
        cx, cy, cz = P[k - 1]; e = np.sqrt(r.uniform(1, long)); ext = int(1.8 * q * e + 3); x0, x1, y0, y1 = max(0, int(cx) - ext), min(n, int(cx) + ext), max(0, int(cy) - ext), min(n, int(cy) + ext)
        if x0 >= x1 or y0 >= y1: continue
        s = np.s_[y0:y1, x0:x1]; y, x = np.mgrid[s]; a = r.random() * np.pi; dx, dy = x - cx, y - cy; u, v = (dx * np.cos(a) + dy * np.sin(a)) / e, (dy * np.cos(a) - dx * np.sin(a)) * e
        flat = r.random() < crystal; o = outline(r, 'angular' if r.random() < (.7 if flat else angular) else 'round', rough); p = np.hypot(u, v) / (q * o[np.int32((np.arctan2(v, u) / (2 * np.pi) % 1) * 256) % 256])
        z = q * np.sqrt(np.maximum(0, 1 - p ** 2)); f = None
        if flat:                                                                              # cut by planes; the face on top is the one that cuts deepest
            m = r.integers(5, 16); t = r.random(m) * 2 * np.pi; c = r.uniform(.25, 1, m); N = np.c_[np.sqrt(1 - c * c) * np.cos(t), np.sqrt(1 - c * c) * np.sin(t)]
            Z = (q * r.uniform(.6, .95, m)[:, None, None] - N[:, 0, None, None] * dx - N[:, 1, None, None] * dy) / c[:, None, None]; w = Z.argmin(0); a, b = np.partition(Z, 1, axis=0)[:2]
            z = np.maximum(0, np.minimum(z, a)); f = np.stack([N[w, 0], N[w, 1], r.standard_normal(m)[w], np.exp(-(b - a) / 1.5)])
        z = cz + z; i = (p < 1) & (z > top[s]); top[s][i] = z[i]; face[(slice(None), *s)][:, i] = 0 if f is None else f[:, i]; lab[s][i] = k; rho[s][i] = p[i]
    top[lab == 0] = top[lab > 0].min() - .5 * size
    return top, lab, rho, C, np.r_[1, rad], face

def tidy(lab, least):
    """Every visible part gets a number of its own; parts too small to see join what is next to them."""
    while True:
        out = np.zeros(lab.shape, np.int32); count = 0
        for k, s in enumerate(nd.find_objects(lab), 1):
            if s is not None: a, m = nd.label(lab[s] == k); out[s] += (a + count) * (a > 0); count += m
        small = (np.bincount(out.ravel(), minlength=count + 1) < least)[out]; small[out == 0] = False
        if not small.any() or small.all(): return out
        lab = out[tuple(nd.distance_transform_edt(small, return_distances=False, return_indices=True))]

def edges(lab, hole):
    """Outlines between parts. As in synth.py, the border of a pore is none."""
    e = np.zeros(lab.shape, bool); ok = ~hole; a = (lab[:, 1:] != lab[:, :-1]) & ok[:, 1:] & ok[:, :-1]; e[:, 1:] |= a; e[:, :-1] |= a; a = (lab[1:] != lab[:-1]) & ok[1:] & ok[:-1]; e[1:] |= a; e[:-1] |= a; return e

def sample(r, n=256):
    """Image, outline, class (0 particle, 1 pore, 2 lettering) and number of the part, as in synth.py."""
    size = np.exp(r.uniform(np.log(14), np.log(85))); soft = r.random() < .4; top, body, rho, C, rad, face = pile(r, n, size, soft); y, x = np.mgrid[:n, :n]  # soft: high magnification, blurred, lit from one side
    amp = np.exp(r.uniform(np.log(.5), np.log(1.8))); R = rad[body]; on = body > 0; light = r.random() * 2 * np.pi; H = r.standard_normal(len(rad)); dx, dy = x - C[body, 0], y - C[body, 1]
    # How far a place lies below its surroundings: fewer electrons get out of it
    deep = np.zeros((n, n))
    for s, w in ((.05, .6), (.12, .6), (.35, .8), (.8, .5)): deep += w * np.maximum(0, nd.gaussian_filter(top, s * size) - top) / size
    deep = deep / (1 + deep)
    g = -amp * r.uniform(1, 4) * deep + r.uniform(0, .5) * amp * (top - top.mean()) / size
    g += on * amp * r.uniform(.1, 1.6) * np.exp(-(1 - rho) * R / (r.uniform(.05, .22) * R + .8)) * (1 if r.random() < .4 else np.clip(.5 + .7 * np.cos(np.arctan2(dy, dx) - light), 0, 1))  # bright rims, all around or on one side
    g += on * (amp * r.uniform(0, .8) * rho * np.cos(np.arctan2(dy, dx) - light) + amp * r.choice([.05, .2, .45], p=[.5, .35, .15]) * H[body])    # the ground has neither rim nor shading
    # Faces of a crystal differ in brightness and may have bright edges, but they are one particle
    g += amp * (r.uniform(.2, 1.2) * (face[0] * np.cos(light) + face[1] * np.sin(light)) + r.uniform(0, .5) * face[2] + r.choice([0, r.uniform(.1, .7)]) * face[3])
    if r.random() < .2:                                                                       # specks on the surface
        q = nd.gaussian_filter((r.random((n, n)) < r.uniform(.5, 4) / size ** 2).astype(float), r.uniform(.8, 2)); g += amp * r.uniform(.5, 1.5) * q / (q.max() + 1e-9)
    if r.random() < .25: g += amp * r.uniform(.1, .4) * smooth(r, n, r.uniform(1, 3))         # rough surfaces
    if r.random() < .3: g += amp * r.uniform(.5, 1.5) * np.maximum(0, smooth(r, n, size) - 1)  # parts that shine
    if soft: g += on * amp * r.uniform(.8, 2.5) * np.exp(-(1 - rho) * R / (r.uniform(.15, .4) * R + 1)) * np.clip(np.cos(np.arctan2(dy, dx) - light), 0, 1) ** r.uniform(1, 3) * np.clip(1 + .6 * H[body], 0, 2)
    lab = tidy(body, max(12, .01 * size ** 2)); cls = np.zeros((n, n), np.uint8)
    # Only the deepest parts are pores, each as a whole; dim particles that can still be seen are not
    part = np.bincount(lab.ravel()); mean = np.bincount(lab.ravel(), deep.ravel()) / np.maximum(1, part); mean[0] = 9; o = np.argsort(-mean); o = o[part[o] > 0]
    hole = np.isin(lab, o[(np.cumsum(part[o]) < r.choice([0, r.uniform(0, .15)], p=[.2, .8]) * n * n) & (mean[o] > .45)]) | (lab == 0)
    g = np.where(hole, g - r.uniform(0, .8) * amp, g); cls[hole] = 1
    s = r.uniform(.03, .08) * size if soft else r.uniform(.4, max(.8, min(3, .05 * size)))
    if r.random() < .15: g = ink(r, g, cls, s)
    g = nd.gaussian_filter(g, s)                     # out of focus
    g = g + r.uniform(0, .6) * smooth(r, n, r.uniform(40, 120)); g = g / g.std()
    if r.random() < .35: q = r.standard_normal((n, 1)); q = r.uniform(.1, .5) * (q if r.random() < .5 else np.abs(q)) * (r.random((n, 1)) < r.choice([r.uniform(.03, .2), r.uniform(.2, 1)])); g = g + (q if r.random() < .8 else nd.gaussian_filter1d(q, 1, axis=0))      # lines of the scan
    z = nd.gaussian_filter(r.standard_normal((n, n)), r.uniform(.3, .9)); g = g + np.exp(r.uniform(np.log(.05), np.log(.7))) * z / z.std()
    if r.random() < .15: g = np.clip(g, np.percentile(g, r.uniform(.5, 5)), np.percentile(g, r.uniform(93, 99.8)))    # too much contrast
    if r.random() < .2:
        t, box, val = text(r, n); lo, hi = g.min(), g.max(); lo, hi = lo - .2 * (hi - lo), hi + .2 * (hi - lo); f, k = (hi, lo) if val else (lo, hi)
        g = np.where(box, k, g); g = g * (1 - t) + f * t; cls[(nd.maximum_filter(t, 3) > .1) | box] = 2
    if r.random() < .3: q = r.uniform(.4, .9); s = max(8, int(n * q)); im = Image.fromarray(g.astype(np.float32)); g = np.asarray(im.resize((s, s), 2).resize((n, n), 3))
    return g.astype(np.float32), edges(lab, hole), cls, lab

if __name__ == '__main__':
    import time, sys
    r = np.random.default_rng(int(sys.argv[2]) if len(sys.argv) > 2 else 1); t = time.time(); N = 24; T = []
    for k in range(N):
        g, e, c, l = sample(r); q = np.uint8(np.clip(normalise(g) * 45 + 128, 0, 255)); o = np.stack([q] * 3, -1); o[e] = (255, 40, 0); o[c == 1] = (0, 90, 255); o[c == 2] = (0, 200, 0); T.append(np.hstack([np.stack([q] * 3, -1), o]))
    print((time.time() - t) / N, 's per image'); Image.fromarray(np.vstack([np.hstack(T[k:k + 4]) for k in range(0, N, 4)])).save(sys.argv[1])
