# CrossRuler

CrossRuler measures layer thickness in cross-section images of stacked structures such as coatings, films, laminates and natural layered materials, the size of densely packed grains and of separate particles, and the area of differently coloured parts. It runs entirely in the browser: there is nothing to install and images are never uploaded.

**Open the app: https://toshihiroiguchi.github.io/CrossRuler/**

## What it does

- Reads PNG, JPEG and TIFF (8/16/32 bit). The pixel size is taken from TIFF metadata when the instrument stored it in a supported form.
- Converts pixels to real lengths from the printed scale bar, which is found automatically (a solid bar, also one interrupted by its printed length, a line with marks at both ends, or a row of 11 ticks) or drawn by hand. The length printed beside it is read as well and used at once; it is marked as read automatically until you confirm it.
- Copes with tilted layers, uneven brightness, blur and low contrast.
- Separates two phases by brightness, or learns them from a few brush strokes when brightness is not enough.
- Measures between coloured lines, if somebody drew them along the interfaces of a grey image.
- Reports the thickness distribution of each phase as a histogram and a normal probability plot, statistics per layer, interface roughness and layer continuity.
- Measures how much of each layer is interrupted, and how much of that is void or filled by something else.
- Measures several images in one go and combines the results.
- Outlines densely packed grains, or separate particles on a background, with small neural networks that run in the browser, and reports the distribution of their diameters.
- Measures the area and share of differently coloured parts: paint a few strokes with each colour, and the rest is coloured automatically.
- Measures distances, angles, circle diameters, ellipse axes and areas by hand.
- Makes reports to print or save as PDF, with values, warnings, the measured image, distributions and settings.
- Exports CSV tables, annotated images and a project file that can be reopened later.

## Run it yourself

All you need is [Python](https://www.python.org/downloads/) 3.8 or newer and a browser from 2023 or later (WebAssembly SIMD). There are no packages to install and nothing to build: the compiled part, `js/core/kernels.wasm`, is included.

1. Download the code: *Code > Download ZIP* on GitHub, then unpack it, or

   ```
   git clone https://github.com/ToshihiroIguchi/CrossRuler.git
   ```

2. Start it from the CrossRuler folder:

   ```
   python serve.py
   ```

   The app opens in your default browser. If the command is not found, try `python3 serve.py`, or `py serve.py` on Windows.

3. Keep the terminal window open while you work. Press Ctrl+C in it to stop.

| Option | Effect |
|---|---|
| `--port 9000` | Use this port. Without it, the first free port from 8000 to 8019 is taken; the address is printed at the start. |
| `--lan` | Let other computers in the local network open the app, see below. |
| `--no-browser` | Do not open the browser. |

Without `--lan`, the server accepts connections from this computer only. Images stay in the browser. Once the files are downloaded, no internet connection is needed.

**Use it from other computers in the local network**

1. Start the server with `--lan`, here with a fixed port so that the address stays the same:

   ```
   python serve.py --lan --port 8000
   ```

2. If Windows asks whether Python may communicate on networks, allow *Private networks*.
3. On the other computer, open the address printed at the start, such as `http://192.168.1.20:8000/`. If several are printed, try them from the top.

Everybody in the network can then open the app, without a password, so use this only in networks you trust. They get the files of the app only, nothing else from the folder. Every image stays in the browser of the person who opened it; neither the server nor the other users see it.

**If it does not work**

- *Nothing happens when `index.html` is opened directly:* browsers block module workers for files on disk. Use `serve.py`.
- *The port cannot be used:* another program has it. Leave out `--port` or choose another number.
- *Other computers cannot connect:* check that the server was started with `--lan`, and that both computers are in the same network; guest networks often keep them apart. On Windows, the network must be set to *Private* in the network settings, and Python must be allowed under *Allow an app through Windows Firewall*.
- *The browser does not open:* enter the printed address by hand.

Any other static web server works as well, as long as it sends `.js` files as JavaScript. The public site is GitHub Pages serving the root of the `main` branch, so every push to `main` updates it.

## Use it

*Help* in the app shows a short version of this section. Pointing at a **?** explains the part beside it.

First open an image and set its scale with the buttons at the top. Then choose what to measure there: **Layers** (thickness of stacked layers, automatically), **Grains** (size of densely packed grains or of separate particles, automatically), **Areas** (area and share of differently coloured parts, from a few strokes) or **Dimensions** (by hand). All keep their results when you switch.

- **Open.** Press *Open*, or drop the file on the page or paste it. The **▾** beside *Open* has sample images.
- **Size of the results.** Drag the border above the results below the image, or the one to the left of the summary. A double click brings back the usual size. The sizes are remembered in this browser.
- **Light or dark colours.** The half-filled circle at the top chooses *System*, *Light* or *Dark*. *System*, the default, follows the setting of your computer. The choice is remembered in this browser; reports are always light.
- **Scale.** The button shows *⚠ Set scale* until the scale is known, then the size of one pixel. Press it and check that the green line covers the scale bar (for a row of ticks, from the first tick to the last), and enter the length and unit printed next to it. If the text could be read, its length is used at once, and the button shows *(auto)* behind the size of a pixel. The results and the report then ask you to check it: compare the length with the picture of the text in the menu, above all the decimal point and the unit, and see whether the green line covers the scale bar. *Confirm* removes the notes; you can also enter another length. What you entered yourself is never replaced. If the wrong bar was found, press *Find scale bar* again or *Draw scale line* yourself. If the file states the pixel size, no length is needed; the page then says how long the green line would be. A printed length that you enter, or that was read, is only compared with this. If the two differ clearly, either the green line marks something else or the file states a wrong size. To use the scale bar instead of the file, clear *Pixel size* under *Pixel size and tilt*, or draw the scale line yourself.

### Layers

1. **Region and direction.** Select the area to measure, without printed text or surroundings. An information bar at the bottom edge (magnification, voltage and so on) is recognised and left out at the start, whatever its scale bar looks like; its text is not read. Check that the yellow frame ends above it. The dashed lines must run along the layers.
2. **Phases.** Press *Analyze* first without strokes. If the phases are confused, open *If the phases are confused*, paint a few short strokes inside layers of both phases and analyze again. *Exclude defects* removes defects from the measurement.

   If single layers look like two, because their middle is darker or brighter than their edges, choose their phase at *Layers that look double* and analyze again. Each is then measured as one layer, from edge to edge; a warning points to such layers. The middle must be thinner than the layers of the other phase, and its edges should be at least 4 px wide. Strokes are not needed for this, and painting over the middle can make the result worse.

   Where the phases are so much alike in brightness that the layers cannot be followed, a small neural network follows them instead, and a warning says so. It runs in the browser like everything else. Compare its result with the image. It is not used with strokes.
3. **Analyze.** The summary at the right shows the mean ± SD of all measurements of each phase, the interrupted share of its layers, and the warnings; *Copy as table* copies the values. It can be folded away. Turn on *Phases* and *Lines* above the image to check the measurement by eye.
4. **More images.** See [Several images](#several-images).

*Details* below the image, folded away at first, has the distributions, the single layers and the CSV and PNG files. Clear the box of any layer there that should not count. Outermost layers that are much thicker than the others are left out at first; tick their box to include them. The same holds for surroundings of the stack that end without a visible interface; a warning then asks you to check the layers beside them. Layers of other materials beside the stack, such as a cover, are left out as well; those that lie completely inside the region are listed under the phase that alternates with their neighbour.

Interruptions are marked with bars along the layer: magenta for voids, yellow where something else fills the gap, white if unclear. If voids are not recognised, open *Settings* and enter the grey level (0 to 255) below which something is a void. *Interruptions CSV* in *Details* lists every one with its length and position. The surroundings of a void can glow, which blurs the interfaces beside it. Lines on which that displaces an interface are left out of the thickness, so a few lines can be missing around a void.

### Images with drawn lines

If a grey image has coloured lines drawn along the interfaces, the layers are measured between the centres of these lines. There is nothing to set; the notes in *Details* say so when it happens. The colours may differ from line to line, and short gaps in a line do not matter. Both sides of a layer need a line. Where a layer is interrupted, leave out both of its lines. Black, white and grey lines are not recognised. Other coloured marks, such as text and arrows, are ignored.

### Several images

1. **Open.** Open or drop all images at once. The first one is shown for the setup, and the others wait. Images can also be chosen later under *4. More images*, or dropped while an image is open.
2. **Set up.** Set up and analyze this image as described above. Its region, settings and learned phases are applied to every image.
3. **Start.** Press *Measure … chosen images* under *4. More images*. A window shows the setup and possible problems before anything starts. The image used for the setup counts only if it is among the chosen ones.
4. **Check.** *Details* shows every image. Its heading tells how many images may have been measured wrongly; *Show only images to check* lists just these. Click a picture to see the measurement lines, and use the arrow keys to go through the images. *Check* opens an image, so that you can correct its region, angle, scale, strokes or layers and analyze it again. *Use this result* puts it into the list, and the other images stay as they are.

- **Scale.** *Same as the current image* suits images taken at one magnification. With *read from each image*, the pixel size comes from the file or from its scale bar. The length printed there is read from each image. If it cannot be read, the scale bar has to stand for the length entered under *Scale*.
- **Notes.** Those marked ⚠ say that the result may be wrong, with the most serious one first; the others only explain it.
- **Left out at first.** Images of low reliability, images whose file or scale bar contradicts the scale used, images whose scale bar may be another line, and images whose scale bar was read as a length other than the one entered, do not count until you tick their box or correct them with *Check*.
- **Layers.** Thick outermost layers and surroundings of the stack are left out unless you clear the box in *Details*. In images checked by hand, the layers chosen there count instead.
- **Output.** In *Details*, *Images CSV* has one row per image and phase, *Layers CSV* one row per layer, and *All measurements CSV* every single value.

*Exclude defects* strokes apply only to the image they were painted on. Results are not stored: save the CSV files before you close the page or measure other images.

### Grains

1. **Region.** Select an area with grains or particles only, without margins or an information bar. Lettering inside it is recognised in most cases.
2. **Find the outlines.** Choose *Densely packed* if grains fill the image and share their boundaries, or *Separate particles* if they lie on a background, single, touching or overlapping. Particles piled up so that hardly any background is left are better measured as *Densely packed*; a note says so if this is recognised. Then press the button below. This takes from a few seconds to about a minute. Compare the outlines with the image before you use the numbers. Point at a grain or particle to frame it in the image and see its size.
3. **Correct, if needed.** *Join*: drag from one into the next. *Split*: drag a line across one. *Leave out*: click one, and again to count it. Without a tool, click one to select it, then press Delete. *Exclude area*: drag a rectangle around lettering, a scale bar or dirt that was not recognised, as often as needed; click it to take it away. What is inside counts neither as grain nor as pore. Excluded areas stay when the outlines are found again. *Undo* or Ctrl+Z takes back a change.

The summary has the mean ± SD, the median and the range of the diameters, the area-weighted mean, and warnings. In the area-weighted mean every grain counts by its area. It is larger than the mean and not comparable with it, but small false grains between the real ones hardly change it. D10, D50 and D90 in the summary are by number: 10, 50 or 90 % of the grains are not larger. *Copy as table* and the report also have D100, the largest diameter, and the same values by area, up to which the grains cover 10, 50 or 90 % of the area of all. State which of the two you use. Below the image are a histogram and a log-normal probability plot, because grain and particle sizes often follow a log-normal distribution: the points then lie on the line. The text beside it states the geometric mean and the geometric standard deviation. A diameter is that of the circle with the same area. Grains cut by the edge of the region or by lettering of more than a tenth of their area, or at a margin along the edge, are dimmed and not counted; pores are blue, lettering and margins green, excluded areas grey. An excluded area cuts grains by the same rule as lettering, so draw it no larger than needed. *CSV* has one row per grain or particle, with diameter, area and position.

Every point of the probability plot stands for one grain or particle. Point at it to see that one framed in yellow in the image, and click it to leave it out. What was left out stays on the axis as a hollow circle; click that to count it again. Many grains share the plot, so not every one has a point; *Leave out* in the image reaches all of them. Leave out only what the image shows to be wrong, not whatever lies off the line.

Of particles that overlap, only the visible part is measured. Particles that were missed cannot be added by hand. Outlines and corrections are not kept in a project file, so save the CSV file before you close the page. Several images are measured with *Layers* only.

### Areas

1. **Region.** Shares are given of the area inside the yellow frame, so keep margins and information bars outside it.
2. **Paint.** Choose a colour and draw a few short strokes well inside areas of that kind. Do this for every colour, the background included. *+ Add colour* gives up to eight; the names can be changed. *Outline* fills what you drag around, *Leave out* covers defects or lettering that should not count, and *Erase* takes away what was painted.
3. **Colour the rest.** Everything not painted gets the colour it resembles most in brightness and colour. Compare the result with the image. Paint over mistakes, and press the button again if there are many: it then learns from the corrections too. What you paint always counts exactly as painted. You can also paint everything by hand and leave out this step.

The summary has the share, the area and the patches of every colour. A patch is a connected part of one colour. Patches cut by the edge of the region, or by something left out, count for the area and its share, but not for the number and size of patches. Every pixel has one colour, so nothing is counted twice; a warning tells how much has no colour yet.

*Settings* has the size below which automatic patches are given to their surroundings (20 px at first), *Smoothing* for noisy images, and *Remove shading* for uneven brightness. *Areas CSV* has one row per colour, *Patches CSV* one row per patch. Colours are kept in a project file. Several images are measured with *Layers* only.

### Dimensions

Choose a tool on the left. Click from point to point, or drag. A magnifier beside the pointer helps to hit an edge.

| Tool | Points |
|---|---|
| Distance | Two points. |
| From line | Two points on a line, then the point. Gives the shortest distance from the endless line. |
| Horizontals, Verticals | One point for each of two lines, which cross the whole image and stay exactly horizontal or vertical. Gives the distance between them. |
| Path | Any number; double click or Enter ends it. |
| Angle | A point on one line, the corner, a point on the other line. |
| Circle | Three points on the circle. Gives the diameter. |
| Ellipse | The two ends of its longest diameter, then the two ends of its shortest one. The outline passes through all four points; the longer pair sets its direction. Gives the full lengths of the major and minor axis, in two rows of the CSV file. |
| Area | Around the outline; click the first point again, double click or press Enter. The CSV file also has the perimeter. |

- **Horizontals and verticals** help where an edge is uneven or the two edges lie far apart sideways: place each line along the middle of its edge. They never snap. If the layers are tilted, the distance is larger than the thickness, by 0.4 % at 5° and 1.5 % at 10°; use *From line* there.
- **Snap to edges** (off at first, N switches it). Points of *Distance*, *From line*, *Circle*, *Ellipse* and *Area* that are set within 8 screen pixels of a clear edge move onto it. A blue square shows where the point will go; without one, it stays where you set it. The end of a distance moves only along its line, so its direction does not change. The points of a path and of an angle never snap: a path often follows the middle of something, and the corner of an angle belongs to two edges. Nor do the points of the other kinds while Shift keeps a line horizontal or vertical. Zoom in to choose between edges that lie close together. Points on an edge are drawn as squares, and the CSV file lists them under `snapped_points`. The *Caliper* in *Layers* does not snap, so that it stays an independent check of the analysis.
- **While placing.** Shift keeps a line horizontal or vertical, Backspace takes back the last point, Esc cancels.
- **Correct.** Put the tool away with Esc or its button, click a measurement and drag its points (a horizontal or vertical line anywhere along it), or move the highlighted point with the arrow keys. *Delete* removes it, *Undo* or Ctrl+Z takes back a change.
- **Results.** The list at the right shows every value; names can be changed. Above it are the mean ± SD of each kind. *Copy as table*, *CSV* and *Annotated PNG* save them, and *Save project* keeps them with the image.

Values use the *Vertical stretch* too. Without a scale, lengths are in pixels. The *Caliper* above the image in *Layers* adds a distance to the same list. Several images are measured with *Layers* only.

### PDF report

*PDF report* at the top opens the print window of the browser with a report on the results shown now; choose *Save as PDF* there. Nothing is uploaded. *Layers*, *Grains*, *Areas*, *Dimensions* and *Several images* each have a report of their own:

| Report | Contents |
|---|---|
| All | Image and its scale, warnings and notes, statistics, the image with what was measured, settings, date. |
| Layers | Interruptions, distributions of both phases, a table of all layers. |
| Several images | All images together, a table with both phases of each image, the picture and notes of each image. |
| Grains | Number of grains or particles counted, cut and left out, excluded areas, distribution. The single ones are only in the CSV file. |
| Areas | Share, area and patches of every colour. The single patches are only in the CSV file. |
| Dimensions | Every measurement, with its name in the image. |

What is hidden with the buttons above the image is still drawn in the report. If the settings changed since an analysis, analyze again first, so that the report states the settings that belong to its values. The report is not a replacement for the CSV files or the project file.

### Keys

| Key | Action |
|---|---|
| A, B, X, E | *Layers:* paint A, paint B, exclude, erase |
| [ and ] | *Layers, Areas:* brush size |
| S, C | Scale line, distance (caliper) |
| R | *Layers:* region |
| J, X, O, E | *Grains:* join, split, leave out, exclude area |
| 1 to 8, X, B, O, E | *Areas:* choose a colour, leave out, brush, outline, erase |
| D, P, H, V, L, A, O, E, G | *Dimensions:* distance, from line, horizontals, verticals, path, angle, circle, ellipse, area |
| N | *Dimensions:* snap to edges on or off |
| Arrows, Delete | Move the highlighted point (Shift: a tenth of a pixel), delete the measurement; *Grains:* Delete leaves the selected one out or counts it again |
| Esc | Cancel or deselect, then put the tool away |
| Drag, wheel | Move the image, zoom; while a tool is in use, hold Space or the right mouse button to move |
| Ctrl+Z | Undo the last change: in *Dimensions* of a measurement, in *Layers* of a stroke or a measurement, in *Areas* of the colours |

## Accuracy

The method and its limits are described in [docs/method.md](docs/method.md). In short: aim for at least 5 pixels per layer, and at least 2.5 times the blur width shown with the results. Always check the overlay before using the numbers.

## Development

The app has no runtime dependencies and is served as it is in the repository. Tests need Node 20 or newer, on Windows 21:

```
npm test
```

The heavy loops are written in Rust (`wasm/`) and compiled to `js/core/kernels.wasm`, which is part of the repository. Only changes to the Rust code need a build, with [Rust](https://rustup.rs) and its `wasm32-unknown-unknown` target:

```
rustup target add wasm32-unknown-unknown
npm run build
```

The networks that outline grains and particles and follow faint layers, `js/core/grains.model`, `js/core/particles.model` and `js/core/layers.model`, are part of the repository as well; [training/README.md](training/README.md) tells how they were trained.

Sample image sources and licences are listed in [samples/README.md](samples/README.md).
