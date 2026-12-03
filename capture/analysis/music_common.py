import numpy as np, glob, json, os
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEC=os.path.join(ROOT,'sessions/20261203-070223/decoded')
def load_all():
    out={}
    for f in sorted(glob.glob(os.path.join(DEC,'*_music.npz'))):
        d=np.load(f,allow_pickle=True); p=json.loads(str(d['params']))
        out[(p['display'],p['pattern'])]=dict(leds=d['leds'],fps=float(d['fps']),params=p,file=f)
    return out
def volume(t,t0=0.2):
    """known synthetic volume at time t (s) from segment start"""
    t=np.asarray(t,float)-t0
    v=np.zeros_like(t)
    m=(t>=0)&(t<4); v[m]=100*t[m]/4
    m=(t>=4)&(t<5); v[m]=100
    m=(t>=5)&(t<11); v[m]=100*np.exp(-5*((2*(t[m]-5))%1))
    return v
