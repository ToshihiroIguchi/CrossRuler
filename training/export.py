"""export.py model.pt out.bin : write the network for the app: levels, widths and output planes as uint32, then all weights as float16."""
import sys, struct, numpy as np, torch
sd = {k: v.double().numpy() for k, v in torch.load(sys.argv[1], map_location='cpu').items() if 'num_batches' not in k}
def merged(p, i):
    """A convolution together with the normalisation behind it."""
    k = sd[f'{p}.{i}.weight']; g = sd[f'{p}.{i + 1}.weight'] / np.sqrt(sd[f'{p}.{i + 1}.running_var'] + 1e-5)
    return k * g[:, None, None, None], sd[f'{p}.{i + 1}.bias'] - sd[f'{p}.{i + 1}.running_mean'] * g
levels = sum(k.startswith('down.') and k.endswith('.0.weight') for k in sd); widths = [sd[f'down.{i}.0.weight'].shape[0] for i in range(levels)]; out = []
for p in [f'down.{i}' for i in range(levels)] + [f'up.{i}' for i in range(levels - 1)]:
    for i in (0, 3):
        k, b = merged(p, i)
        for o in range(0, len(b), 8): out += [b[o:o + 8], k[o:o + 8].transpose(2, 3, 1, 0).ravel()]
k, b = sd['out.weight'], sd['out.bias']
for p in range(len(b)): out += [b[p:p + 1], k[p].ravel()]
w = np.concatenate(out); assert np.abs(w).max() < 6e4
open(sys.argv[2], 'wb').write(struct.pack(f'<{levels + 2}I', levels, *widths, len(b)) + w.astype('<f2').tobytes()); print(widths, len(w), 'weights, largest', np.abs(w).max())
