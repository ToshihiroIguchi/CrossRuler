"""layers.py out.npz count seed : synthetic layered images with little or no difference in brightness. Layers run horizontally.
Target bits: 1 interface distance is stored apart (uint8, 8 per px), phase 0/1, weight 0 where nothing can be known."""
import sys, numpy as np
from scipy import ndimage as nd
from multiprocessing import Pool
from synth import sample, smooth
N = 256
def unit(q): q = q - q.mean(); return q / (q.std() + 1e-6)
def texture(r):
    """One phase: smooth, noisy, speckled, or grains of some size, without a mean of its own."""
    k = r.random()
    if k < .22: return np.zeros((N, N)), 0.
    if k < .42: s = np.exp(r.uniform(np.log(.6), np.log(6))); return unit(nd.gaussian_filter(r.standard_normal((N, N)), (s, s * r.uniform(1, 2)), mode='wrap')), np.exp(r.uniform(np.log(.1), np.log(1.2)))
    if k < .55:                                                                          # particles in a matrix
        s = np.exp(r.uniform(np.log(1), np.log(5))); q = nd.gaussian_filter(r.standard_normal((N, N)), s, mode='wrap'); return unit(nd.gaussian_filter((q > q.std() * r.uniform(-.8, .8)) * 1., .5)), r.uniform(.3, 1.5)
    if k < .78:                                                                          # grains that differ in brightness only, 4 px and larger
        s = np.exp(r.uniform(np.log(4), np.log(30))); m = int((N + 40) ** 2 / s ** 2) + 4; p = r.random((m, 2)) * (N + 40) - 20; y, x = np.mgrid[:N, :N]
        from scipy.spatial import cKDTree
        d, i = cKDTree(p).query(np.c_[y.ravel(), x.ravel()], k=2); t = r.standard_normal(m)[i[:, 0]].reshape(N, N); e = (d[:, 1] - d[:, 0]).reshape(N, N)
        return unit(t + r.choice([0, 0, -1.5, 1.5]) * np.exp(-e / 1.2)), np.exp(r.uniform(np.log(.2), np.log(1.3)))
    return unit(np.clip(unit(sample(r, N)[0]), -3, 3)), np.exp(r.uniform(np.log(.2), np.log(1.3)))
def line(r, n, s): q = nd.gaussian_filter1d(r.standard_normal(n + 200), s)[100:-100]; return q / (q.std() + 1e-9)
def make(seed):
    r = np.random.default_rng(seed); x = np.arange(N); y = np.arange(N)[:, None]
    plain = r.random() < .05
    ta, tb = np.exp(r.uniform(np.log(7), np.log(75), 2)); var = r.uniform(0, .2); tilt = np.tan(np.radians(r.normal(0, 1.5)))
    wave = r.uniform(0, 3) * line(r, N, r.uniform(25, 80)) + tilt * (x - N / 2)
    E, v, k = [], -r.uniform(0, ta + tb), 0
    while v < N + 20:
        t = (ta, tb)[k % 2]; rough = min(.14 * min(ta, tb), np.exp(r.uniform(np.log(.1), np.log(4)))) * line(r, N, np.exp(r.uniform(np.log(2), np.log(25))))
        E.append(v + wave + rough); v += max(6, t * np.exp(var * r.standard_normal())); k += 1
    E = np.stack(E); E = np.maximum.accumulate(E + 3 * np.arange(len(E))[:, None], 0) - 3 * np.arange(len(E))[:, None]
    lab = (y[None] + .0 >= E[:, None]).sum(0) % 2; d = np.abs(y[None] - E[:, None]).min(0)
    if plain: lab[:] = 0; d[:] = 99
    ga, sa = texture(r); gb, sb = texture(r); contrast = 0 if r.random() < .5 else r.choice([-1, 1]) * np.exp(r.uniform(np.log(.1), np.log(1.5)))
    has = not plain and r.random() < (.45 if abs(contrast) < .25 else .2)
    if max(sa, sb) < .25 and abs(contrast) < .25: has = True                             # something must be visible
    w = np.ones((N, N)); gap = np.zeros((N, N), bool)
    if not plain and r.random() < .35:                                                   # interruptions of phase 1, filled by phase 0 or void
        for j in range(len(E) - 1):
            if (j + 1) % 2 == 0: continue
            for _ in range(r.poisson(.8)):
                c, h = r.uniform(0, N), r.uniform(3, 22); gap |= (y >= E[j] - .5) & (y < E[j + 1] + .5) & (np.abs(x - c + 2 * line(r, N, 6)[:, None]) < h)
    void = gap & (r.random() < .5); lab2 = np.where(gap, 0, lab)
    g = np.where(lab2 == 1, ga * sa + contrast, gb * sb)
    if has:
        q = r.choice([-1, 1], p=[.6, .4]) * r.uniform(.6, 2.5) * np.exp(-.5 * (d / r.uniform(.6, 1.6)) ** 2) * np.where(gap, 0, 1)
        if r.random() < .5: q = q * (nd.gaussian_filter(r.standard_normal((N, N)), 6) * 21 > r.uniform(-2, -.3))   # broken in places
        g = g + q
    if r.random() < .4:                                                                  # pores
        s = r.uniform(1, 5); p = smooth(r, N, s) > r.uniform(2, 3.2); void = void | p
    g = np.where(void, g.min() - r.uniform(0, 3), g); w[nd.binary_dilation(void)] = 0; w[nd.binary_dilation(gap, iterations=3)] = 0
    g = nd.gaussian_filter(g, r.uniform(.3, 2.2)); g = g + r.uniform(0, .8) * smooth(r, N, r.uniform(40, 120))
    z = nd.gaussian_filter(r.standard_normal((N, N)), r.uniform(.05, .8)); g = g + np.exp(r.uniform(np.log(.03), np.log(.6))) * z / z.std()
    s = N / 8; m = nd.gaussian_filter(g, s, mode='nearest'); q = nd.gaussian_filter((g - m) ** 2, s, mode='nearest'); g = np.clip((g - m) / np.sqrt(q + .1 * q.mean() + 1e-6), -5, 5)
    return np.int8(np.round(g * 25)), np.uint8(np.clip(d * 16, 0, 255)), np.uint8(lab + 2 * (w > 0))
if __name__ == '__main__':
    out, n, s0 = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]); X, D, T = (np.empty((n, N, N), t) for t in (np.int8, np.uint8, np.uint8))
    with Pool(6) as p:
        for k, (a, b, c) in enumerate(p.imap(make, range(s0, s0 + n), 8)): X[k], D[k], T[k] = a, b, c
    np.savez(out, x=X, d=D, t=T)
