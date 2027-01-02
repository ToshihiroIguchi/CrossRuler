"""train_layers.py out.pt minutes [start.pt] : needs trainl.npz and vall.npz. Planes are interface, phase (either naming counts), spare."""
import sys, time, math, numpy as np, torch, torch.nn.functional as F
from net import Net
torch.manual_seed(0); torch.set_num_threads(8); r = np.random.default_rng(0)
Z = np.load('trainl.npz'); X, D, T = Z['x'], Z['d'], Z['t']; V = np.load('vall.npz')
def pack(x, d, t): return torch.tensor(np.stack(x)[:, None] / 25., dtype=torch.float32), torch.tensor(np.stack(d) / 16., dtype=torch.float32), torch.tensor(np.stack(t))
def batch(n=8):
    o = [[], [], []]
    for k in r.integers(len(X), size=n):
        a = [X[k], D[k], T[k]]
        i, j = r.integers(0, 65, 2); a = [q[i:i + 192, j:j + 192] for q in a]
        if r.random() < .5: a = [q[:, ::-1] for q in a]
        if r.random() < .5: a = [q[::-1] for q in a]
        for l, q in zip(o, a): l.append(q.copy())
    x, d, t = pack(*o); s = torch.tensor(r.uniform(.8, 1.2, n) * r.choice([-1, 1], n), dtype=torch.float32).view(-1, 1, 1, 1); return x * s, d, t
def parts(p, d, t):
    w = (t >> 1).float(); y = torch.exp(-.5 * (d / .8) ** 2); q = torch.sigmoid(p[:, 0])
    b = (F.binary_cross_entropy_with_logits(p[:, 0], y, pos_weight=torch.tensor(3.), reduction='none') * w).mean() + .5 * (1 - (2 * (q * y * w).sum() + 1) / ((q * w).sum() + (y * w).sum() + 1))
    z = (t & 1).float(); m = lambda g: (F.binary_cross_entropy_with_logits(p[:, 1], g, reduction='none') * w).sum((1, 2)) / (w.sum((1, 2)) + 1); return b, torch.minimum(m(z), m(1 - z)).mean()
net = Net()
if len(sys.argv) > 3:
    a = torch.load(sys.argv[3], map_location='cpu'); a = {k: v for k, v in a.items() if not k.startswith('out')}; print(net.load_state_dict(a, strict=False), flush=True)
net = net.to(memory_format=torch.channels_last); opt = torch.optim.AdamW(net.parameters(), 2e-3, weight_decay=1e-3); mins = float(sys.argv[2]); t0 = time.time(); k = 0; last = 0; log = []
while (f := (time.time() - t0) / 60 / mins) < 1:
    for g in opt.param_groups: g['lr'] = 2e-3 * min(1, (k + 1) / 100) * (.02 + .98 * .5 * (1 + math.cos(math.pi * f)))
    net.train(); x, d, t = batch(); a, b = parts(net(x.contiguous(memory_format=torch.channels_last)), d, t); l = a + b; opt.zero_grad(); l.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(), 2.); opt.step(); k += 1; log.append((a.item(), b.item()))
    if time.time() - last > mins * 60 / 12 or k == 20:
        net.eval(); last = time.time()
        with torch.no_grad():
            e = []
            for i in range(0, 96, 16):
                x, d, t = pack(V['x'][i:i + 16], V['d'][i:i + 16], V['t'][i:i + 16]); p = net(x); q = [v.item() for v in parts(p, d, t)]; w = t >> 1; h = ((p[:, 1] > 0) == (t & 1)) * w; s = h.sum((1, 2)) / (w.sum((1, 2)) + 1); e.append(q + [torch.maximum(s, 1 - s).mean().item()])
        print(f'{(time.time() - t0) / 60:.1f} min step {k} train {np.mean(log[-200:], 0).round(3)} val interface/phase loss, phase agreement {np.mean(e, 0).round(3)}', flush=True); torch.save(net.state_dict(), sys.argv[1])
torch.save(net.state_dict(), sys.argv[1]); print('done', k)
