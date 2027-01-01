"""train.py out.pt minutes [train.npz] [start.pt] [--particles] : trains for a given time and writes a checkpoint at every report.

Needs val.npz. Photographs in real/ are used too if there are any: NAME.pgm with NAME.lab, the grain number of every pixel as int32, plus 65536 under lettering.
For separate particles these are valp.npz and realp/, where 0 is the background."""
import sys, time, math, glob, numpy as np, torch, torch.nn.functional as F
from scipy import ndimage as nd
from net import Net
from synth import normalise, typical
particles = '--particles' in sys.argv
if particles: sys.argv.remove('--particles')
out, minutes = sys.argv[1], float(sys.argv[2]); data = sys.argv[3] if len(sys.argv) > 3 else 'train.npz'; start = sys.argv[4] if len(sys.argv) > 4 else None
torch.manual_seed(0); torch.set_num_threads(10); r = np.random.default_rng(int(time.time()) if start else 0)
Z = np.load(data); X, T = Z['x'], Z['t']; V = np.load('valp.npz' if particles else 'val.npz'); VX = torch.tensor(V['x'][:96, None] / 25., dtype=torch.float32); VT = torch.tensor(V['t'][:96])
def pgm(f):
    b = open(f, 'rb').read(); h = b.split(b'\n', 3)[:3]; w, k = map(int, h[1].split()); return np.frombuffer(b[-w * k:], np.uint8).reshape(k, w).astype(np.float32)
REAL = [(g := pgm(f[:-3] + 'pgm'), np.fromfile(f, '<i4').reshape(g.shape)) for f in sorted(glob.glob('realp/*.lab' if particles else 'real/*.lab'))]
def edges(l):
    e = np.zeros(l.shape, bool); a = l[:, 1:] != l[:, :-1]; e[:, 1:] |= a; e[:, :-1] |= a; a = l[1:] != l[:-1]; e[1:] |= a; e[:-1] |= a; return e
def real(n=256):
    g, l = REAL[r.integers(len(REAL))]; z = np.exp(r.uniform(np.log(.6), np.log(3 if particles else 1.8))); y, x = np.mgrid[:n, :n] / z; H, W = g.shape
    y = y + r.uniform(0, max(0, H - n / z)); x = x + r.uniform(0, max(0, W - n / z)); per = lambda q, m: np.abs((q + m - 1) % (2 * m - 2) - (m - 1)) if m > 1 else q * 0
    y, x = (H - 1) - per(y, H), (W - 1) - per(x, W)
    q = nd.map_coordinates(nd.gaussian_filter(g, .4 / z) if z < 1 else g, [y, x], order=1); t = l[np.rint(y).astype(int), np.rint(x).astype(int)]
    q = normalise(q); q = nd.gaussian_filter(q, r.uniform(0, 1.2) if particles or r.random() < .7 else r.uniform(1.2, max(1.2, min(5, .22 * typical(t[t < 65536]))))); u = nd.gaussian_filter(r.standard_normal((n, n)), r.uniform(.3, .9)); q = q + np.exp(r.uniform(np.log(.03), np.log(.8))) * u / u.std()
    if r.random() < .3: q = q + r.uniform(.5, 2) * nd.gaussian_filter(r.standard_normal((n, n)), 40) * 100
    if particles: return normalise(q), np.uint8(edges(t) + 2 * (t == 0))
    return normalise(q), np.uint8(edges(t & 0xffff) * (t < 65536) + 8 + 4 * (t >= 65536))
def batch(n=8):
    xs, ts = [], []
    for _ in range(n):
        if REAL and r.random() < (.25 if particles else .2): x, t = real()
        else: k = r.integers(len(X)); x, t = X[k] / 25., T[k]
        k = r.integers(4); x, t = np.rot90(x, k), np.rot90(t, k)
        if r.random() < .5: x, t = x[:, ::-1], t[:, ::-1]
        x = x * r.uniform(.8, 1.2) + r.uniform(-.2, .2); xs.append(x.copy()); ts.append(t.copy())
    return torch.tensor(np.stack(xs)[:, None], dtype=torch.float32), torch.tensor(np.stack(ts))
def loss(p, t):
    y = torch.stack([t & 1, (t >> 1) & 1, (t >> 2) & 1], 1).float(); w = (1 - .8 * y[:, 2]) * (1 - y[:, 1])   # no outline can be seen inside a pore
    b = (F.binary_cross_entropy_with_logits(p[:, 0], y[:, 0], pos_weight=torch.tensor(2.), reduction='none') * w).mean(); q = torch.sigmoid(p[:, 0]) * w; yy = y[:, 0] * w
    known = ((t >> 3) & 1 == 0).float()[:, None]; c = F.binary_cross_entropy_with_logits(p[:, 1:], y[:, 1:], pos_weight=torch.tensor(3.).view(1, 1, 1), reduction='none')
    return b + .5 * (1 - (2 * (q * yy).sum() + 1) / (q.sum() + yy.sum() + 1)) + .3 * (c * known).mean()
net = Net().to(memory_format=torch.channels_last); print('parameters', sum(p.numel() for p in net.parameters()), 'real', len(REAL), flush=True)
if start: net.load_state_dict(torch.load(start))
opt = torch.optim.AdamW(net.parameters(), 3e-3 if not start else 1.5e-3, weight_decay=1e-3); lr0 = opt.param_groups[0]['lr']; t0 = time.time(); step = 0; last = t0; run = 0; c = 0
while True:
    f = (time.time() - t0) / 60 / minutes
    if f >= 1: break
    opt.param_groups[0]['lr'] = lr0 * min(1, (step + 1) / 50) * (.02 + .98 * (1 + math.cos(math.pi * f)) / 2)
    x, t = batch(); opt.zero_grad(); l = loss(net(x.to(memory_format=torch.channels_last)), t); l.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(), 2); opt.step(); step += 1; run += l.item(); c += 1
    if time.time() - last > min(900, minutes * 60 / 4):
        net.eval()
        with torch.no_grad(): v = np.mean([loss(net(VX[k:k + 16]), VT[k:k + 16]).item() for k in range(0, 96, 16)])
        net.train(); print(f'{(time.time() - t0) / 60:.1f} min  step {step}  train {run / c:.3f}  val {v:.3f}', flush=True); run = c = 0; last = time.time(); torch.save(net.state_dict(), out)
net.eval()
with torch.no_grad(): v = np.mean([loss(net(VX[k:k + 16]), VT[k:k + 16]).item() for k in range(0, 96, 16)])
torch.save(net.state_dict(), out); print(f'end step {step} val {v:.3f}')
