# jiggly-wiggly

**English** | [繁體中文](README.zh-TW.md)

[Try jiggly-wiggly](https://amemizuki.github.io/jiggly-wiggly/)

A browser-based tool for painting animated wobble onto images. Works with a mouse, pen, or touch.

## How to use

1. Select **Change picture** to upload an image, paste one from the clipboard, or enter an image URL.
2. Paint the area you want to move. Brush size controls the area; lower hardness makes the painted area move less. Use the eraser to remove paint.
3. Add up to 16 brush layers to animate different areas independently. Select a layer to change its wobble style and settings; hide or delete layers as needed.
4. The first brush point becomes the layer's centre. Use the **Centre** tool to move it; **Focus** controls how strongly motion concentrates around it.
5. Choose a preset and fine-tune it. With **Pull**, drag a painted area and release it, then choose the Pull preset to replay and export the last pull. Drag outside a painted area to move the picture interactively.
6. Export as GIF, animated WebP, or WebM. Choose up to 5 seconds and 15 frames per second.

On touchscreens, pinch to zoom and move the view. WebGL2 is required; WebM export also depends on browser support. Some image hosts block direct URL access; the app offers an optional external proxy or you can save and upload the image instead.

## Adjustments

- **Strength, speed, direction:** control the overall motion.
- **Focus:** concentrates motion near the centre.
- **Shift, orbit, floppy, squash, swell:** change the shape and direction of movement.
- **Damping, edge softness:** adjust how motion fades and blends at the painted edge.
- **Rebound:** controls how long a pulled area wobbles after release.

**Run**, **Bounce** and **Custom** work like the physics settings in Live2D: a body moves, and a chain of up to four pendulums swings along behind it.

Every wobble treats the painted area as a soft weight on a body: held along the top, heaviest at the bottom. Put the centre a little above the middle, and paint slightly past the lower outline so that it moves too.

- **Input (sideways, up/down, tilt):** how the body moves.
- **Pendulums:** the first moves the rim of the painted area, the last its centre. Each has its own length (longer is slower), mobility (higher swings further), reaction (speed only) and settling (higher rests sooner).
- **Firmness:** low is soft and sways for longer; high springs back and soon stops.

Layers lying side by side knock into each other, press flat and bounce apart:

- **Collide:** how hard they hit. 0 turns it off. A layer painted on top of another does not count as beside it.
- **Delay:** how much of a beat a layer runs behind the others. Layers moving in step rarely meet; out of step they do.

### Custom wobbles

Choose **Custom** and draw how the body moves during one beat, as four curves: sideways, up/down, tilt and swell. Tap to add a point, drag to move it, and press <kbd>Delete</kbd> or the bin to remove it, or start from Still, Smooth, Hop or Snap. Your last design is kept in this browser.

Available controls depend on the chosen preset.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| <kbd>Ctrl/⌘</kbd> <kbd>+</kbd> <kbd>Z</kbd>; <kbd>Ctrl/⌘</kbd> <kbd>+</kbd> <kbd>Y</kbd> or <kbd>Shift</kbd> <kbd>+</kbd> <kbd>Ctrl/⌘</kbd> <kbd>+</kbd> <kbd>Z</kbd> | Undo; redo |
| <kbd>Space</kbd>; <kbd>B</kbd>; <kbd>E</kbd> | Toggle brush/eraser; brush; eraser |
| <kbd>C</kbd>; <kbd>H</kbd>; <kbd>N</kbd> | Centre tool; pull tool; new layer |
| <kbd>[</kbd> / <kbd>]</kbd>; <kbd>Shift</kbd> <kbd>+</kbd> <kbd>[</kbd> / <kbd>]</kbd> | Brush size; brush hardness |
| <kbd>Delete</kbd>; <kbd>M</kbd> | Clear current layer; show painted areas |
| <kbd>1–6</kbd>; <kbd>P</kbd> | Choose preset; play/pause |
| <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd>; <kbd>mouse wheel</kbd> | Zoom in/out, fit; zoom |
| <kbd>Middle mouse drag</kbd> | Pan view |
| <kbd>Ctrl/⌘</kbd> <kbd>+</kbd> <kbd>V</kbd>; <kbd>Ctrl/⌘</kbd> <kbd>+</kbd> <kbd>S</kbd> | Paste image or URL; export |
| <kbd>?</kbd> | Show or hide shortcuts |

## Development

Install Node.js 20.19+ or 22.12+ and npm, then in the project directory:

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. To test on a phone on the same network, run `npm run dev -- --host 0.0.0.0` and open the network URL shown in the terminal.

```sh
npm test          # run tests
npm run build     # build for production in dist/
npm run preview   # preview the production build
```
