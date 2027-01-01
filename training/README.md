# Training the boundary networks

`js/core/grains.model` is the network that marks grain boundaries, pores and lettering for *Grains*. It is part of the repository, so this folder is only needed to train another one. The app itself does not use Python.

The network learns from synthetic images whose boundaries are known exactly (`synth.py`): dark, bright, double and one-sided boundaries, grains that differ in brightness only, stripes, rough surfaces, facets, scratches, pores, lettering, blur, noise and uneven brightness. In every fifth example, a part of one of ten photographs from open-access articles (CC BY 4.0) takes the place of a synthetic image. These were outlined automatically while they were clear, and are shown to the network blurred and noisy. They are not part of the repository; without photographs, training uses synthetic images only.

Needs Python 3.12 with `torch`, `numpy`, `scipy` and `pillow`, and the Arial and Times fonts of Windows for the lettering. Run in this folder:

```
python generate.py val.npz 200 9000
python generate.py train.npz 14000 200000
python train.py model.pt 570
python export.py model.pt ../js/core/grains.model
```

The generators have been extended since the present network was trained. `synth.py` now also draws thick lettering, often beside large black pores, which are blurred with the image while the lettering is not, and `generate.py` takes two more kinds of sets: `piles` for heaps of particles that cover each other (`synthpile.py`), and `mixed` for three in ten of these among packed grains. A network trained with them has not replaced the present one. The thick lettering also needs the fonts Arial Black, Calibri, Consolas and Impact.

The network for *Separate particles*, `js/core/particles.model`, marks background instead of pores. Its synthetic images come from `synthp.py`: round, smooth, angular, flat and long particles, single, touching or overlapping, on plain, grainy, stained or perforated backgrounds. A quarter of the examples are parts of 141 photographs with published outlines (CC BY 4.0), in `realp/`:

```
python generate.py valp.npz 200 900000 particles
python generate.py trainp.npz 14000 6000000 particles
python train.py modelp.pt 265 trainp.npz --particles
python export.py modelp.pt ../js/core/particles.model
```

The third command trains for 570 minutes; a graphics card is not needed. Training by time does not give the same weights twice, so compare a new network with the present one before you replace it, and run the tests.

`js/core/labels.model` reads the length printed at a scale bar. It learns from synthetic pictures only (`labels.py`): numbers with units and other lettering in 40 fonts of Windows, also coarse, outlined, blurred or compressed, with bars, ticks and frames on plain, noisy or grainy backgrounds.

```
python labels.py labels1 96
python train_labels.py labels1 first.pt 25
python labels.py labels2 144 1000
python train_labels.py labels2 labels.pt 60 first.pt
python export.py labels.pt ../js/core/labels.model
```

A few images with known labels do not show whether a new network is better. Above all, compare how many labels it reads wrongly.
