import torch, torch.nn as nn, torch.nn.functional as F
def block(a, b): return nn.Sequential(nn.Conv2d(a, b, 3, padding=1, bias=False), nn.BatchNorm2d(b), nn.ReLU(True), nn.Conv2d(b, b, 3, padding=1, bias=False), nn.BatchNorm2d(b), nn.ReLU(True))
class Net(nn.Module):
    """Small U-Net. Output: logits of boundary, pore, lettering, or of other classes. js/core/network.js runs it in the app."""
    def __init__(s, c=(16, 32, 64, 96, 128), planes=3):
        super().__init__(); s.down = nn.ModuleList([block(a, b) for a, b in zip((1,) + c[:-1], c)])
        s.up = nn.ModuleList([block(a + b, b) for a, b in zip(c[:0:-1], c[-2::-1])]); s.out = nn.Conv2d(c[0], planes, 1)
    def forward(s, x):
        k = []
        for i, d in enumerate(s.down): x = d(F.max_pool2d(x, 2) if i else x); k.append(x)
        for u, y in zip(s.up, k[-2::-1]): x = u(torch.cat([F.interpolate(x, scale_factor=2, mode='nearest'), y], 1))
        return s.out(x)
