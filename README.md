# jiggly-wiggly

**English** | [繁體中文](README.zh-TW.md)

[Try jiggly-wiggly](https://amemizuki.github.io/jiggly-wiggly/)

A browser-based tool for painting animated wobble onto images. Works with a mouse, pen, or touch.

## How to use

1. Select **Change picture** to upload an image, paste one from the clipboard, or enter an image URL.
2. Paint the area you want to move. Brush size controls the area; lower hardness makes the painted area move less. Use the eraser to remove paint.
3. Add up to six brush layers to animate different areas independently. Select a layer to change its wobble style and settings; hide or delete layers as needed.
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

Available controls depend on the chosen preset.

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| <kbd>Ctrl/⌘</kbd> <kbd>+</kbd> <kbd>Z</kbd>; <kbd>Ctrl/⌘</kbd> <kbd>+</kbd> <kbd>Y</kbd> or <kbd>Shift</kbd> <kbd>+</kbd> <kbd>Ctrl/⌘</kbd> <kbd>+</kbd> <kbd>Z</kbd> | Undo; redo |
| <kbd>Space</kbd>; <kbd>B</kbd>; <kbd>E</kbd> | Toggle brush/eraser; brush; eraser |
| <kbd>C</kbd>; <kbd>H</kbd>; <kbd>N</kbd> | Centre tool; pull tool; new layer |
| <kbd>[</kbd> / <kbd>]</kbd>; <kbd>Shift</kbd> <kbd>+</kbd> <kbd>[</kbd> / <kbd>]</kbd> | Brush size; brush hardness |
| <kbd>Delete</kbd>; <kbd>M</kbd> | Clear current layer; show painted areas |
| <kbd>1–5</kbd>; <kbd>P</kbd> | Choose preset; play/pause |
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
