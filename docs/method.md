# Method

1. **Alignment.** The layer direction is the one that gives the sharpest profile when the image is projected across the layers. All directions are compared, with extreme grey values clipped so that pores and particles do not mislead the search; the best one is then refined on the full signal. The direction is checked against the layers found in step 3 and corrected if they run differently, for example because of printed text or a row of pores. If the region is dominated by the surroundings of a stack, the direction along which most stripes continue is taken instead. The region is then resampled so that layers are horizontal. Regions above 2.5 megapixels are analysed at reduced resolution.
2. **Shading removal.** A quadratic surface is fitted and removed, then the local mean is subtracted and the result divided by the local standard deviation. The radius follows the repeat distance of the stack and can be set by hand. Without strokes this image mainly provides starting points for step 3, which estimates the shading together with the labels.
3. **Phase separation.** Without strokes, one model labels the whole region at once. Each phase is described by its distribution of grey values, so grains or pores inside a phase belong to it. Every change of label has a price, which is higher along the layers than across them, so a label is accepted only where enough pixels support it. The price scales with the distance over which neighbouring pixels are alike, which adapts it to grain size and blur. Distributions, shading and labels are estimated in turn from several starting points and the most probable solution is kept. The labels are found by sequential tree-reweighted message passing. If the layers that can then be followed cover less than 60 % of the measurable region, for example because printed text took the place of a phase, other candidates are tried: first a threshold on the image from step 2, which is used if its layers cover more than half of the region and clearly more than those of the model; then the model with local shading removed and with the price lowered in steps, of which the one whose layers cover clearly more of the region is used. Thick surroundings can differ more from a stack than its fine layers differ from each other, so that the stack is labelled as one layer. To notice this, profiles across the layers, taken at separate places along them, are compared: only a pattern of at least three stripes that continues along the region counts, not noise, grains or pores. The stack found in this way is then solved on its own and its surroundings are left out, provided that this gives at least three times as many layers as are lost. With strokes, a random forest is trained on brightness at several scales, interface strength and local texture. Painted pixels always keep their label.
4. **Measurement lines.** Evenly spaced lines cross the layers at right angles. Each line averages a few neighbouring pixels. Layers cut off by the region border or by an excluded area are not measured. Runs shorter than a limit count as noise. The limit is 3 px, or half the thinnest layer that persists along the stack if that is less; it can be set by hand.
5. **Interface position.** The original grey values are used, not the shading-corrected ones. An interface lies where the profile passes the level halfway between its two layers.
6. **Blur correction.** Blur lowers the contrast of thin layers, which makes them look thicker than they are. One Gaussian blur width is fitted for the region by comparing a model of blurred steps with the profiles. The unblurred levels follow from that width and are used in step 5. The resulting shift is averaged along each layer with a running median, so that the correction removes the bias without widening the distribution.
7. **Layer tracking.** Runs of one phase are linked from line to line. Where a layer is interrupted, its neighbours merge into one run; such runs are left out of the thickness statistics and lower the continuity of the interrupted layer. Pieces of one layer on both sides of an interruption are joined; across a wide gap only if another layer spans it and shows that the stack has not shifted. Tracks present on fewer than 15 % of the lines, or on fewer than 40 % of the lines between their ends without continuing at the same depth and thickness, are spots, not layers; they are given back to the layer around them.
8. **Outermost layers.** The first and the last measured layer often enclose the stack rather than belong to it. Each is left out of the statistics if its median thickness is more than twice the typical median of the inner layers of its phase, of which there must be at least two. It stays in the tables and can be included again.

## Reported values

- **SD** covers all local measurements. **SD of layer means** covers only the variation between layers.
- **Interface roughness** is the RMS deviation of an interface from its straight-line fit, averaged over both sides of the layer. It includes measurement noise and waviness.
- **Continuity** is the share of measurement lines on which a layer is present.
- **Reliability.** A warning appears when a layer can be followed on less than 60 % of the lines that cross it inside the region, on average, when the grey values of the two phases hardly differ, or when the plain threshold of step 3 was used. Below 75 % a milder note appears. Another warning appears when the stripe pattern of a missed stack (step 3) is left in the result. These limits were chosen from a small set of images; always compare the overlay with the image.

## Several images

- A classifier trained on the reference image is reused for the other images. It works on shading-corrected values, so moderate changes in brightness and contrast do not matter.
- **Mean**, **SD** and percentiles of all images together pool every measurement, so images with more measurements weigh more.
- **Mean of images** and **SD between images** give each image the same weight. Use them to judge sample-to-sample variation.

## Verification

`tests/` compares results with synthetic images of exactly known thickness, covering tilt, shading, waviness, blur, low contrast, interrupted layers, pores, a granular phase, patchy brightness and reduced resolution. Typical conditions must stay within 0.2 px mean bias.

## Limits

- Pores with bright rims that touch a layer are partly counted as that layer, which can make thin layers look thicker (0.6 px on 8 px layers in a synthetic example).
- A stack of fine layers inside a larger region is found only if its repeat distance is below about 20 px. Selecting the stack itself is faster and more reliable.
- A single faint layer that is missed inside a thick one gives no warning; only a pattern of at least three stripes does.
- Two phases per region. Stacks with more materials need separate regions or strokes that group them.
- Layers thinner than about 2.5 times the blur width cannot be measured reliably. The app shows a warning.
- The blur model is Gaussian and equal everywhere. Edge brightening and interdiffused interfaces deviate from it; compare the results with the correction switched off.
- One layer direction per region. Strongly curved stacks should be split into regions.
- Local measurements along one layer are correlated, so their number overstates the statistical certainty.
