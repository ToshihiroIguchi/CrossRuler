"""generate.py out.npz count seed [particles | piles | mixed] : a set of synthetic samples, made in parallel. Three in ten of `mixed` are piles, the others packed grains. Sets of up to 1000 also hold the grain labels."""
import sys, warnings, numpy as np
from multiprocessing import Pool
from synth import normalise
if sys.argv[4:] == ['particles']: from synthp import sample
elif sys.argv[4:] == ['piles']: from synthpile import sample
elif sys.argv[4:] == ['mixed']:
    import synth, synthpile
    def sample(r): return (synthpile if r.random() < .3 else synth).sample(r)
else: from synth import sample
def one(s):
    warnings.simplefilter('ignore'); r = np.random.default_rng(s);
    for _ in range(5):
        try: g, e, c, l = sample(r); break
        except Exception: continue
    x = normalise(g); assert np.isfinite(x).all(); return np.int8(np.round(x * 25)), np.uint8(e + 2 * (c == 1) + 4 * (c == 2)), np.int16(np.unique(l, return_inverse=True)[1].reshape(l.shape))
if __name__ == '__main__':
    o, n, s = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    with Pool(10) as p: R = p.map(one, range(s, s + n), chunksize=16)
    np.savez(o, x=np.stack([r[0] for r in R]), t=np.stack([r[1] for r in R]), **({} if n > 1000 else {'l': np.stack([r[2] for r in R])}))
