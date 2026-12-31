"""train_labels.py folder out.pt minutes [start.pt] : trains the network that reads printed lengths with the pictures made by labels.py."""
import sys, glob, time, math, numpy as np, torch, torch.nn.functional as F
from net import Net
folder, out, minutes = sys.argv[1], sys.argv[2], float(sys.argv[3]); start = sys.argv[4] if len(sys.argv) > 4 else None
torch.manual_seed(0); torch.set_num_threads(10); r=np.random.default_rng(int(time.time()))
D=[np.load(f) for f in sorted(glob.glob(f'{folder}/part*.npz'))]; X=np.concatenate([d['x'] for d in D]); T=np.concatenate([d['t'] for d in D]); del D
nv=250; net=Net((8,16,32,64,96),17).to(memory_format=torch.channels_last); print(sum(p.numel() for p in net.parameters()),len(X),flush=True)
if start: net.load_state_dict(torch.load(start))
opt=torch.optim.AdamW(net.parameters(),3e-3,weight_decay=1e-3); w=torch.ones(17); w[16]=.15
def nz(x): x=x.astype(np.float32); m=x.mean((1,2),keepdims=True); return (x-m)/(x.std((1,2),keepdims=True)+4)
def loss(p,t): return F.cross_entropy(p,t,w,ignore_index=255)
def val():
    net.eval(); ok=n=fp=0
    with torch.no_grad():
        for k in range(0,nv,25):
            p=net(torch.tensor(nz(X[k:k+25]))[:,None]).argmax(1).numpy(); t=T[k:k+25]; g=t<16; ok+=(p==t)[g].sum(); n+=g.sum(); fp+=((p<16)&(t==16)).sum()
    net.train(); return f'pixels right {ok/n:.4f}, false {fp/n:.3f}'
LR=2e-3 if start else 3e-3
t0=last=time.time(); step=run=c=0
while (f:=(time.time()-t0)/60/minutes)<1:
    opt.param_groups[0]['lr']=LR*min(1,(step+1)/50)*(.01+.99*(1+math.cos(math.pi*f))/2)
    k=np.sort(r.choice(np.arange(nv,len(X)),16,False)); x=nz(X[k])*r.uniform(.8,1.2,(16,1,1)).astype(np.float32); x*=np.where(r.random((16,1,1))<.25,-1,1).astype(np.float32)
    opt.zero_grad(); l=loss(net(torch.tensor(x)[:,None].to(memory_format=torch.channels_last)),torch.tensor(T[k].astype(np.int64))); l.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(),2); opt.step(); step+=1; run+=l.item(); c+=1
    if time.time()-last>min(300,minutes*20): print(f'{(time.time()-t0)/60:.1f} min step {step} loss {run/c:.4f} {val()}',flush=True); run=c=0; last=time.time(); torch.save(net.state_dict(),out)
torch.save(net.state_dict(),out); print('end',step,val())
