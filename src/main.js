import '@fontsource/huninn/index.css';
import {
  MASK_SIZE, MAX_LAYERS, MAX_SECONDS, PRESETS, RANGES, WAVE, axis, bakeLoop, coreRatio, createField, fitSize, loopInfo, poseAt, settleAxis,
  stamp,
} from './core.js';
import { bakePull, createToy, paintAt, pullBounds, samplePull } from './toy.js';
import { Renderer } from './renderer.js';
import { exportLoop } from './export.js';
import { applyLanguage, t, toggleLanguage } from './i18n.js';
import { imageUrl, nameFromUrl, proxied } from './source.js';

const $ = (id) => document.getElementById(id);
const view = $('view'), ring = $('ring'), stage = $('stage'), fit = $('fit');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const coarse = matchMedia('(pointer: coarse)');
const MAX_IMAGE = 2048, UNDO_LIMIT = 40, MAX_ZOOM = 8, MAX_BACKING = 2400;

const TONES = ['#0a45db', '#e0246e', '#0b9450', '#7c3aed', '#e85d00', '#0092b8'];
const brush = { size: 30, hardness: 100 };
let playing = !reduceMotion.matches;
let clock = 0; // position in the loop, 0..1

let image, alpha = false, fileName = 'pudding';
let maskSize = [1, 1];
let layers = [], layer; // layer: the one being edited
let undo = [], redo = [];
let takeKnown = false; // whether they have found out where to replay a pull
let needsDraw = true;
let hint = 'hintSample', result = null; // result: () => fills #result, re-run on language change

function makeLayer() {
  const [w, h] = maskSize;
  return {
    tone: TONES.findIndex((_, i) => layers.every((l) => l.tone !== i)),
    hidden: false,
    mask: new Uint8Array(w * h),
    pivot: null, // [x, y] in mask texels: where the first stroke began, or wherever it was moved since
    field: createField(w, h),
    preset: 'jelly',
    params: { ...PRESETS.jelly, spring: 70, soften: 40 },
    take: null, // the last pull made by hand: { x, y, path }, replayed by the "pull" wobble
    toy: createToy(),
    loop: null, motion: null,
    dirty: true, upload: true, stale: true, // field, texture and motion are out of date
  };
}
layers.push(layer = makeLayer());

let renderer;
try {
  renderer = new Renderer(view);
} catch (err) {
  console.error(err);
  renderer = null;
}
view.addEventListener('webglcontextlost', (e) => { e.preventDefault(); renderer = null; });
view.addEventListener('webglcontextrestored', () => {
  renderer = new Renderer(view);
  renderer.setImage(image);
  for (const l of layers) l.upload = true;
});

/* ---------- sliders ---------- */

const sliders = {};
/** Where a setting lives: the brush is shared, everything else belongs to the layer being edited. */
const bag = (key) => (key in brush ? brush : layer.params);
/** A key may have two sliders, in the toolbar and in the panel; they move together. */
function makeSlider(host, key, [min, max, step], onInput) {
  const twin = sliders[key], id = twin ? `${key}-2` : key;
  host.classList.add('slider');
  host.dataset.key = key;
  host.innerHTML = `<label for="r-${id}" data-i18n="${key}"></label>
    <input type="range" id="r-${id}" min="${min}" max="${max}" step="${step}">
    <input type="number" id="n-${id}" min="${min}" max="${max}" step="${step}" inputmode="decimal">`;
  const [range, number] = host.querySelectorAll('input');
  const show = (typing) => {
    const v = bag(key)[key];
    range.value = v;
    if (!typing) number.value = v;
    range.style.setProperty('--v', (v - min) / (max - min));
  };
  const set = (raw, typing) => {
    const v = parseFloat(raw);
    if (Number.isNaN(v)) return;
    bag(key)[key] = Math.min(max, Math.max(min, v));
    for (const s of sliders[key].all) s(typing && s === show);
    onInput(key);
  };
  range.addEventListener('input', () => set(range.value));
  number.addEventListener('input', () => set(number.value, true));
  number.addEventListener('change', () => show());
  const all = [...(twin?.all ?? []), show];
  sliders[key] = { all, show: () => all.forEach((s) => s()), range, number };
  show();
}

for (const host of document.querySelectorAll('.slider[data-key]')) {
  const { key, min, max, step } = host.dataset;
  makeSlider(host, key, [+min, +max, +step], key in brush ? previewBrush : onParam);
}
makeSlider($('sliders').appendChild(document.createElement('div')), 'spring', [0, 100, 1], onParam);
for (const key of Object.keys(RANGES)) {
  makeSlider($('sliders').appendChild(document.createElement('div')), key, RANGES[key], onParam);
}
sliders.angle.range.previousElementSibling.insertAdjacentHTML('afterend', '<svg class="compass" aria-hidden="true"><use href="#i-arrow"/></svg>');

function onParam(key) {
  if (key === 'soften' || key === 'focus') layer.dirty = true;
  refreshMotion();
}

/* ---------- presets and motion trace ---------- */

/** at(i) gives -1..1 for 200 steps through the clip; the curve is 200 x 40. */
function tracePath(at) {
  let d = '';
  for (let i = 0; i <= 200; i++) d += `${i ? 'L' : 'M'}${i} ${(20 - at(i % 200) * 18).toFixed(1)}`;
  return d;
}
function traceLoop(params, loop) {
  const amp = Math.min(1, 0.35 + params.power / 100), motion = bakeLoop(loop, 200);
  return tracePath((i) => motion[i * 2] * amp);
}
/** How far the grabbed spot is out, measured along its furthest point. */
function tracePull(pull, params, seconds) {
  if (!pull) return tracePath(() => 0);
  const baked = bakePull(pull, params, seconds, 200);
  const far = baked.reduce((a, b) => (Math.hypot(b.lx, b.ly) > Math.hypot(a.lx, a.ly) ? b : a));
  const len2 = far.lx ** 2 + far.ly ** 2 || 1;
  return tracePath((i) => (baked[i].lx * far.lx + baked[i].ly * far.ly) / len2);
}

for (const [name, params] of Object.entries(PRESETS)) {
  const d = name === 'pull'
    ? tracePull({ x: 0, y: 0, radius: 60, weight: 1, share: 1, path: [[0, 0, 0], [0.35, 30, 0]] }, layer.params, 3)
    : traceLoop(params, loopInfo(params, 3, 15));
  $('presets').insertAdjacentHTML('beforeend', `<label><input type="radio" name="preset" value="${name}" class="vh">
    <span><svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg><b data-i18n="${name}"></b></span></label>`);
}
$('presets').querySelector('input').checked = true;

function usePreset(name) {
  layer.preset = name;
  Object.assign(layer.params, PRESETS[name]);
  layer.dirty = true; // focus shapes the field
  showParams();
  if (name === 'pull') {
    clock = 0;
    takeKnown = true;
    setTool('hand'); // a pull of their own replaces the sample
    setHint(layer.take ? null : 'hintPull');
  } else if (hint === 'hintPull') setHint(null);
  refreshMotion();
}
function showParams() {
  for (const key of Object.keys(layer.params)) sliders[key].show();
  document.querySelector(`[name=preset][value=${layer.preset}]`).checked = true;
}
$('presets').addEventListener('change', (e) => usePreset(e.target.value));
$('reset').addEventListener('click', () => { usePreset(layer.preset); $('presets').querySelector(':checked').focus(); });

for (let s = 1; s <= MAX_SECONDS; s += 0.5) $('seconds').add(new Option('', s, s === 3, s === 3));
const seconds = () => +$('seconds').value;
const fps = () => +$('fps').value;
const format = () => $('export').elements.format.value;

const replaying = (l) => l.preset === 'pull';
/** The recorded pull if its spot is still painted, otherwise the sample; null with nothing painted. */
function currentPull(l) {
  const spot = l.take && paintAt(l.field, l.take.x, l.take.y);
  return spot ? { ...spot, path: l.take.path } : samplePull(l.field);
}
const STILL = { wave: new Float32Array(WAVE * 2), swell: 0, squash: 0, pulls: [] };
/** What a layer does at frame `at` of the clip; the preview and the exporter both draw this. */
function poseOf(l, at, gain = 1) {
  if (l.hidden || !l.field.bounds) return STILL;
  if (!replaying(l)) return { ...poseAt(l.params, l.motion, at / l.loop.frames, l.loop.cycles, gain), pulls: [] };
  const p = l.motion[Math.floor(at) % l.loop.frames];
  if (!p) return STILL;
  return { wave: p.wave.map((v) => v * gain), swell: 0, squash: l.params.squash / 100, pulls: [{ ...p, lx: p.lx * gain, ly: p.ly * gain }] };
}

function bakeMotion(l) {
  l.stale = false;
  l.loop = loopInfo(l.params, seconds(), fps());
  if (!replaying(l)) l.motion = bakeLoop(l.loop);
  else {
    const pull = currentPull(l);
    l.motion = pull ? bakePull(pull, l.params, l.loop.seconds, l.loop.frames) : [];
  }
  needsDraw = true;
}
/** The edited layer's motion, and everything in the panel that describes it. */
function refreshMotion() {
  bakeMotion(layer);
  const { params, loop } = layer;
  $('trace').firstElementChild.setAttribute('d', replaying(layer) ? tracePull(currentPull(layer), params, loop.seconds) : traceLoop(params, loop));
  $('loopInfo').textContent = replaying(layer) ? t('loopPull', seconds()) : t('loop', loop.cycles, seconds());
  $('reset').hidden = Object.entries(PRESETS[layer.preset]).every(([k, v]) => params[k] === v);
  document.querySelector('.compass').style.rotate = `${-params.angle}deg`;
  refreshExport();
}

/** Brings fields and their textures up to date with the paint. */
function syncFields() {
  layers.forEach((l, i) => {
    if (l.dirty) {
      l.field.update(l.mask, l.params, l.pivot);
      l.dirty = false;
      l.upload = true;
      l.stale ||= replaying(l); // which spot is pulled, and how big it is, comes from the paint
    }
    if (!l.upload) return;
    renderer.setField(i, l.field);
    l.upload = false;
    needsDraw = true;
  });
}
function syncMotion() {
  for (const l of layers) if (l.stale) { if (l === layer) refreshMotion(); else bakeMotion(l); }
}

function refreshPlay() {
  $('play').title = t(playing ? 'pause' : 'play');
  $('play').setAttribute('aria-label', $('play').title);
  $('play').querySelector('use').setAttribute('href', playing ? '#i-pause' : '#i-play');
}
function togglePlay() { playing = !playing; refreshPlay(); }
$('play').addEventListener('click', togglePlay);

/* ---------- layers ---------- */

const isEmpty = (l) => !l.mask.some(Boolean);

function showLayers() {
  $('layers').querySelectorAll('label').forEach((el) => el.remove());
  for (const l of layers) {
    const chip = document.createElement('label');
    chip.innerHTML = '<input type="radio" name="layer" class="vh"><span><canvas width="40" height="30" aria-hidden="true"></canvas><b></b></span>';
    chip.style.setProperty('--tone', TONES[l.tone]);
    chip.classList.toggle('muted', l.hidden);
    const input = chip.firstElementChild;
    input.checked = l === layer;
    input.setAttribute('aria-label', t('layerN', l.tone + 1));
    input.addEventListener('change', () => { selectLayer(l); $('layers').querySelector(':checked').focus(); }); // the chips are rebuilt
    chip.querySelector('b').textContent = l.tone + 1;
    l.thumb = chip.querySelector('canvas');
    drawThumb(l);
    $('layers').append(chip);
  }
  $('layers').querySelector(':checked').parentElement.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('layerAdd').disabled = layers.length === MAX_LAYERS;
  $('layerHide').setAttribute('aria-pressed', layer.hidden);
  $('layerHide').setAttribute('aria-label', t(layer.hidden ? 'layerShow' : 'layerHide'));
  $('layerHide').title = t(layer.hidden ? 'layerShow' : 'layerHide');
  $('layerHide').querySelector('use').setAttribute('href', layer.hidden ? '#i-eye-off' : '#i-eye');
  refreshHistory();
}
/** The painted shape in the layer's colour over a faint picture. */
function drawThumb(l) {
  if (!l.thumb || !image) return;
  const { width: tw, height: th } = l.thumb, ctx = l.thumb.getContext('2d'), { w, h } = l.field;
  const k = Math.min(tw / w, th / h), ox = (tw - w * k) / 2, oy = (th - h * k) / 2;
  ctx.clearRect(0, 0, tw, th);
  ctx.globalAlpha = 0.45;
  ctx.drawImage(image, ox, oy, w * k, h * k);
  ctx.globalAlpha = 0.85;
  ctx.fillStyle = TONES[l.tone];
  for (let y = Math.ceil(oy); y < oy + h * k; y++) {
    for (let x = Math.ceil(ox); x < ox + w * k; x++) {
      const at = Math.min(h - 1, Math.floor((y + 0.5 - oy) / k)) * w + Math.min(w - 1, Math.floor((x + 0.5 - ox) / k));
      if (l.mask[at] > 20) ctx.fillRect(x, y, 1, 1);
    }
  }
}

function selectLayer(l) {
  if (stroke) return;
  layer = l;
  showParams();
  showLayers();
  placePivot();
  refreshMotion();
  overlayHold = performance.now() + 1200; // shows which area this is
}
function addLayer() {
  if (stroke || layers.length === MAX_LAYERS) return;
  if (!isEmpty(layer)) {
    snapshot();
    const l = makeLayer();
    layers = [...layers, l];
    bakeMotion(l);
    selectLayer(l);
  }
  setTool('brush');
  setHint('hintLayer');
}
function dropLayer() {
  if (stroke) return;
  if (layers.length === 1) return clearAll();
  snapshot();
  const at = layers.indexOf(layer);
  layers = layers.filter((l) => l !== layer);
  for (const l of layers) l.upload = true; // every later one moves up a slot
  selectLayer(layers[Math.max(0, at - 1)]);
}
function hideLayer(hidden = !layer.hidden) {
  layer.hidden = hidden;
  layer.toy.clear();
  showLayers();
  placePivot();
  needsDraw = true;
}
$('layerAdd').addEventListener('click', addLayer);
$('layerDrop').addEventListener('click', dropLayer);
$('layerHide').addEventListener('click', () => hideLayer());

/** Marks the centre of the edited layer, the spot that wobbles most. */
function placePivot() {
  const mark = $('pivot');
  mark.hidden = !layer.pivot || layer.hidden || tool() === 'hand';
  if (mark.hidden) return;
  const { w, h } = layer.field;
  mark.style.setProperty('--tone', TONES[layer.tone]);
  mark.style.translate = `${panX + shiftX.a + (layer.pivot[0] / w) * base[0] * zoom}px ${panY + shiftY.a + (layer.pivot[1] / h) * base[1] * zoom}px`;
}

/* ---------- loading pictures ---------- */

async function loadImage(url, name) {
  const img = new Image();
  img.src = url;
  await img.decode();
  if (!img.naturalWidth) throw new Error('image has no size');
  const k = Math.min(1, MAX_IMAGE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  alpha = false;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) { alpha = true; break; }

  image = canvas;
  view.classList.toggle('alpha', alpha);
  fileName = name.replace(/\.[^.]+$/, '') || 'image';
  const m = MASK_SIZE / Math.max(canvas.width, canvas.height);
  const w = Math.max(1, Math.round(canvas.width * m)), h = Math.max(1, Math.round(canvas.height * m));
  maskSize = [w, h];
  layers = [];
  layers.push(layer = makeLayer());
  undo = [];
  redo = [];
  stroke = pull = gesture = null;
  renderer?.setImage(image);
  zoom = 1;
  layout();
  showParams();
  showLayers();
  refreshMotion();
}

let loadId = 0; // a newer picture always wins over a slow download

async function openFile(file) {
  if (!file) return false;
  loadId++;
  const url = URL.createObjectURL(file);
  try {
    await loadImage(url, file.name || 'image');
    setHint('hintEmpty');
    setResult(null);
    return true;
  } catch {
    setHint('errOpen', true);
    return false;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const pasteBox = $('pasteBox');
const closePaste = () => { if ($('paste').matches(':popover-open')) $('paste').hidePopover(); };
const takeFile = async (file) => { if (await openFile(file)) closePaste(); else setPasteNote('errOpen', true); };
let pasteNote = null;
function setPasteNote(key, isError = false, proxyUrl = null) {
  pasteNote = key;
  $('pasteNote').textContent = key ? t(key) : '';
  $('pasteNote').classList.toggle('error', isError);
  $('proxy').hidden = !proxyUrl;
  $('proxy').onclick = () => openUrl(proxyUrl, true);
}

async function openUrl(url, viaProxy = false) {
  const id = ++loadId;
  pasteBox.textContent = url.startsWith('data:') ? '' : url;
  if (!$('paste').matches(':popover-open')) $('paste').showPopover();
  setPasteNote('loading');
  let blob;
  try {
    const res = await fetch(viaProxy ? proxied(url) : url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    blob = await res.blob();
  } catch (err) {
    if (id !== loadId) return;
    // fetch reports a missing CORS header as a bare TypeError
    if (!viaProxy && err instanceof TypeError) setPasteNote('errCors', true, url);
    else setPasteNote('errFetch', true);
    return;
  }
  if (id !== loadId) return;
  if (await openFile(new File([blob], nameFromUrl(url)))) closePaste();
  else { setHint(null); setPasteNote('errNotImage', true); }
}

/** Handles a paste or drop; false when it holds neither a picture nor an address. */
function takeTransfer(data) {
  const file = [...data.files].find((f) => f.type.startsWith('image/'));
  if (file) {
    takeFile(file);
    return true;
  }
  const html = data.getData('text/html');
  const url = imageUrl(data.getData('text/uri-list').split('\n')[0]) ?? imageUrl(data.getData('text/plain'))
    ?? (html && imageUrl(new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.src ?? ''));
  if (url) openUrl(url);
  return Boolean(url);
}

$('file').addEventListener('change', (e) => { if (e.target.files[0]) takeFile(e.target.files[0]); e.target.value = ''; });
addEventListener('paste', (e) => {
  if (e.target.matches?.('input')) return;
  const inBox = e.target === pasteBox || pasteBox.contains(e.target);
  const taken = takeTransfer(e.clipboardData);
  if (taken || inBox) e.preventDefault();
  if (!taken && inBox) setPasteNote('errUrl', true);
});
const submitBox = () => {
  const url = imageUrl(pasteBox.textContent);
  if (url) openUrl(url); else setPasteNote('errUrl', true);
};
$('pasteGo').addEventListener('click', submitBox);
pasteBox.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submitBox(); } });
$('paste').addEventListener('toggle', (e) => {
  if (e.newState === 'closed') { pasteBox.textContent = ''; setPasteNote(null); }
});
// Only exists on https or localhost; elsewhere the box above still accepts a normal paste
$('clip').hidden = !navigator.clipboard?.read;
$('clip').addEventListener('click', async () => {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((x) => x.startsWith('image/'));
      if (type) {
        return takeFile(new File([await item.getType(type)], 'clipboard'));
      }
      const url = item.types.includes('text/plain') && imageUrl(await (await item.getType('text/plain')).text());
      if (url) return openUrl(url);
    }
    setPasteNote('errClipEmpty', true);
  } catch {
    setPasteNote('errClip', true);
  }
});

let dragDepth = 0;
const dragging = (on) => stage.classList.toggle('dropping', on);
addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; dragging(true); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; dragging(false); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dragging(false);
  if (!takeTransfer(e.dataTransfer)) setHint('errOpen', true);
});

function setHint(key, isError = false) {
  hint = key;
  $('hint').textContent = key ? t(key) + (!isError && coarse.matches ? t('hintPinch') : '') : '';
  $('hint').classList.toggle('error', isError);
}

/* ---------- layout, zoom and pan ---------- */

let zoom = 1, panX = 0, panY = 0;
let base = [1, 1], pad = [0, 0, 0, 0];
let resizeDue = false;
const shiftX = axis(), shiftY = axis(); // how far the picture is dragged off its resting place
let travel = [0, 0]; // movement of the picture since the last frame, which shakes what is on it

function layout() {
  if (!image) return;
  const s = getComputedStyle(fit);
  pad = [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(parseFloat);
  const k = Math.max(0.01, Math.min(
    (fit.clientWidth - pad[1] - pad[3]) / image.width,
    (fit.clientHeight - pad[0] - pad[2]) / image.height,
  ));
  base = [image.width * k, image.height * k];
  place();
}

/** Centred while it fits between the paddings, otherwise dragged no further than its own edges. */
function settle(pan, size, full, before, after) {
  const room = full - before - after;
  if (size <= room + 0.5) return before + (room - size) / 2;
  return Math.min(Math.max(0, full - size), Math.max(Math.min(0, full - size), pan));
}

const movePicture = () => {
  view.style.translate = `${panX + shiftX.a}px ${panY + shiftY.a}px`;
  placePivot();
};
function settlePan() {
  panX = settle(panX, base[0] * zoom, fit.clientWidth, pad[3], pad[1]);
  panY = settle(panY, base[1] * zoom, fit.clientHeight, pad[0], pad[2]);
}
/** The picture follows the pointer anywhere; whatever is past its resting place springs back on release. */
function dragPicture(x, y) {
  travel[0] += x - (panX + shiftX.a);
  travel[1] += y - (panY + shiftY.a);
  panX = x;
  panY = y;
  settlePan();
  Object.assign(shiftX, { a: x - panX, va: 0 });
  Object.assign(shiftY, { a: y - panY, va: 0 });
  movePicture();
}

function place() {
  settlePan();
  view.style.width = `${base[0] * zoom}px`;
  view.style.height = `${base[1] * zoom}px`;
  movePicture();
  $('zoomFit').textContent = `${Math.round(zoom * 100)}%`;
  $('zoomOut').disabled = zoom <= 1;
  $('zoomIn').disabled = zoom >= MAX_ZOOM;
  resizeDue = true;
}

/** Zoom while keeping the point (x, y) of the stage where it is. */
function zoomTo(next, x = fit.clientWidth / 2, y = fit.clientHeight / 2) {
  const z = Math.min(MAX_ZOOM, Math.max(1, next)), k = z / zoom;
  panX = x - (x - panX) * k;
  panY = y - (y - panY) * k;
  zoom = z;
  place();
}
$('zoomIn').addEventListener('click', () => zoomTo(zoom * 1.5));
$('zoomOut').addEventListener('click', () => zoomTo(zoom / 1.5));
$('zoomFit').addEventListener('click', () => zoomTo(1));
new ResizeObserver(layout).observe(fit);

const local = (e) => {
  const r = fit.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};
fit.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (stroke) return;
  const lines = e.deltaMode === 1 ? 20 : 1;
  zoomTo(zoom * Math.exp(-e.deltaY * lines * (e.ctrlKey ? 0.01 : 0.0015)), ...local(e));
  if (!ring.hidden) moveRing(e);
}, { passive: false });

/* ---------- painting ---------- */

const tool = () => document.querySelector('[name=tool]:checked').value;
const brushRadius = () => 3 + brush.size * 1.2; // in mask texels, long edge = MASK_SIZE
let stroke = null; // { id, type, start, x, y, redo, moves: whether it moves the centre instead of painting }
let gesture = null; // two-finger pinch, or { pointer } dragging the picture
let pull = null; // { id, layer, from, spot, path, last } while a painted area is held with the hand tool
const touches = new Map();
let overlay = 0, overlayHold = 0;

function setTool(name) {
  if (stroke) return;
  document.querySelector(`[name=tool][value=${name}]`).checked = true;
  refreshTool();
}
/** The eraser always wipes clean, so hardness means nothing to it. */
function refreshTool() {
  const off = tool() === 'eraser', hand = tool() === 'hand', center = tool() === 'center';
  sliders.hardness.range.disabled = sliders.hardness.number.disabled = off;
  sliders.hardness.range.parentElement.classList.toggle('off', off);
  fit.classList.toggle('hand', hand);
  fit.classList.toggle('center', center);
  placePivot();
  if (hand || center) {
    ring.hidden = true;
    overlayHold = performance.now() + 1200; // shows what there is to grab
    setHint(hand ? 'hintHand' : 'hintCenter');
  } else if (hint === 'hintHand' || hint === 'hintCenter') setHint(null);
}
function releasePull(keep) {
  if (!pull) return;
  const { from: [x, y], path, layer: l } = pull;
  pull.spot.held = false;
  pull = null;
  fit.classList.remove('holding');
  if (!keep || !path.some(([, dx, dy]) => Math.hypot(dx, dy) > 3)) return; // a mere tap
  l.take = { x, y, path };
  if (replaying(l)) { refreshMotion(); setResult(null); }
  else if (!takeKnown) setHint('hintTaken');
}
/** Hand tool: a painted spot is pulled, anything else drags the picture. */
function takeHold(e) {
  const [x, y] = toMask(e);
  const hit = [layer, ...layers.toReversed()].find((l) => !l.hidden && paintAt(l.field, x, y));
  const spot = hit && paintAt(hit.field, x, y);
  if (hit && hit !== layer) selectLayer(hit);
  fit.classList.add('holding');
  overlayHold = 0;
  if (spot) {
    pull = {
      id: e.pointerId, layer: hit, from: [x, y], path: [[0, 0, 0]], last: e.timeStamp,
      spot: hit.toy.grab(spot),
    };
  } else gesture = { pointer: e.pointerId, from: local(e), panX: panX + shiftX.a, panY: panY + shiftY.a };
}
document.querySelector('.tools').addEventListener('change', (e) => { if (e.target.name === 'tool') refreshTool(); });

function toMask(e) {
  const r = view.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * maskSize[0], ((e.clientY - r.top) / r.height) * maskSize[1]];
}

/** Every layer's paint and centre. Masks are copied before they are painted on, so this holds references. */
const state = () => ({ layer, all: layers.map((l) => ({ l, mask: l.mask, pivot: l.pivot })) });
function restore(from) {
  for (const { l, mask, pivot } of from.all) {
    if (l.mask !== mask || l.pivot !== pivot) Object.assign(l, { mask, pivot, dirty: true });
    l.upload = true;
  }
  layers = from.all.map(({ l }) => l);
  selectLayer(from.layer);
}
function snapshot() {
  undo.push(state());
  if (undo.length > UNDO_LIMIT) undo.shift();
  redo = [];
  layer.mask = layer.mask.slice();
}

function maskChanged() {
  layer.dirty = true;
  overlayHold = performance.now() + 700;
  refreshHistory();
}

function pinchState() {
  const [a, b] = [...touches.values()];
  return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.max(1, Math.hypot(a[0] - b[0], a[1] - b[1])) };
}

// A quick flick would count as a scroll whose momentum swallows the next tap on a button
fit.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
fit.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll
fit.addEventListener('pointerdown', (e) => {
  if (!image) return;
  if (e.pointerType === 'touch') {
    touches.set(e.pointerId, local(e));
    if (touches.size === 2 && (!stroke || (stroke.type === 'touch' && e.timeStamp - stroke.start < 400))) {
      releasePull(false);
      fit.classList.remove('holding');
      if (stroke) { // the first finger of a pinch is not a brush stroke
        redo = stroke.redo;
        stroke = null;
        ring.hidden = true;
        restore(undo.pop());
        overlayHold = 0;
      }
      gesture = { from: pinchState(), last: pinchState(), zoom, panX, panY };
    }
    if (touches.size > 1) return;
  } else if (e.button === 1) {
    fit.setPointerCapture(e.pointerId);
    gesture = { pointer: e.pointerId, from: local(e), panX: panX + shiftX.a, panY: panY + shiftY.a };
    return;
  }
  if (stroke || gesture || pull || e.button !== 0) return;
  e.preventDefault();
  fit.setPointerCapture(e.pointerId);
  if (document.activeElement !== document.body) document.activeElement.blur();
  if (tool() === 'hand') {
    takeHold(e);
    if (hint) setHint(null);
    return;
  }
  const moves = tool() === 'center';
  if (moves && isEmpty(layer)) return;
  if (layer.hidden) hideLayer(false);
  for (const l of layers) l.toy.clear(); // paint must land on a picture that holds still
  const before = redo;
  snapshot();
  const [x, y] = toMask(e);
  stroke = { id: e.pointerId, type: e.pointerType, start: e.timeStamp, x, y, redo: before, moves };
  if (moves || (tool() === 'brush' && isEmpty(layer))) movePivot(x, y); // the first stroke says where the middle is
  if (!moves) paintTo(x, y);
  moveRing(e);
  if (hint) setHint(null);
  if ($('result').classList.contains('error')) setResult(null);
});
fit.addEventListener('pointermove', (e) => {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, local(e));
  if (gesture) {
    if (gesture.pointer === e.pointerId) {
      const [x, y] = local(e);
      dragPicture(gesture.panX + x - gesture.from[0], gesture.panY + y - gesture.from[1]);
      moveRing(e);
    } else if (!gesture.pointer && touches.size >= 2) {
      const { from } = gesture, now = pinchState();
      zoom = Math.min(MAX_ZOOM, Math.max(1, (gesture.zoom * now.d) / from.d));
      const k = zoom / gesture.zoom;
      panX = now.x - (from.x - gesture.panX) * k;
      panY = now.y - (from.y - gesture.panY) * k;
      travel[0] += now.x - gesture.last.x;
      travel[1] += now.y - gesture.last.y;
      gesture.last = now;
      place();
    }
    return;
  }
  if (pull?.id === e.pointerId) {
    const [x, y] = toMask(e);
    const dx = pull.spot.tx = x - pull.from[0], dy = pull.spot.ty = y - pull.from[1];
    // Holding still sends no events, so capping the gaps cuts the waiting out of the recording
    pull.path.push([pull.path.at(-1)[0] + Math.min(50, e.timeStamp - pull.last) / 1000, dx, dy]);
    pull.last = e.timeStamp;
    return;
  }
  moveRing(e);
  if (e.pointerId !== stroke?.id) return;
  const events = e.getCoalescedEvents?.() ?? [];
  if (stroke.moves) return movePivot(...toMask(e));
  for (const c of events.length ? events : [e]) paintTo(...toMask(c));
});
function movePivot(x, y) {
  layer.pivot = [Math.min(maskSize[0], Math.max(0, x)), Math.min(maskSize[1], Math.max(0, y))];
  placePivot();
  maskChanged();
}
function paintTo(x, y) {
  stamp(layer.mask, ...maskSize, stroke.x, stroke.y, x, y, brushRadius(), brush.hardness / 100, tool() === 'eraser');
  stroke.x = x;
  stroke.y = y;
  maskChanged();
}
function endPointer(e) {
  touches.delete(e.pointerId);
  if (gesture && (gesture.pointer ? gesture.pointer === e.pointerId : touches.size < 2)) {
    gesture = null;
    fit.classList.remove('holding');
  }
  if (pull?.id === e.pointerId) releasePull(e.type === 'pointerup');
  if (e.pointerId !== stroke?.id) return;
  stroke = null;
  if (isEmpty(layer)) layer.pivot = null;
  placePivot();
  drawThumb(layer);
  overlayHold = performance.now() + 900;
  if (e.pointerType !== 'mouse') ring.hidden = true;
}
fit.addEventListener('pointerup', endPointer);
fit.addEventListener('pointercancel', endPointer);
fit.addEventListener('pointerleave', () => { if (!stroke) ring.hidden = true; });
fit.addEventListener('contextmenu', (e) => e.preventDefault());

let ringTimer;
function placeRing(x, y) {
  const d = (brushRadius() * 2 * base[0] * zoom) / maskSize[0];
  ring.style.width = ring.style.height = `${d}px`;
  ring.style.translate = `${x - d / 2}px ${y - d / 2}px`;
  ring.style.setProperty('--core', `${coreRatio(brush.hardness / 100) * 100}%`);
  ring.style.setProperty('--weight', tool() === 'eraser' ? 0 : brush.hardness / 100);
  ring.hidden = false;
}
function moveRing(e) {
  if (!image || tool() === 'hand' || tool() === 'center' || (e.pointerType === 'touch' && !stroke)) return;
  clearTimeout(ringTimer);
  ring.classList.remove('sample');
  placeRing(...local(e));
}
/** While a brush slider moves there is no pointer on the picture, so show the brush in the middle. */
function previewBrush() {
  if (!image) return;
  ring.classList.add('sample');
  placeRing(fit.clientWidth / 2, fit.clientHeight / 2);
  clearTimeout(ringTimer);
  ringTimer = setTimeout(() => { ring.hidden = true; }, 900);
}

function refreshHistory() {
  $('undo').disabled = !undo.length;
  $('redo').disabled = !redo.length;
  $('clear').disabled = isEmpty(layer);
  $('layerDrop').disabled = layers.length === 1 && isEmpty(layer);
}
function timeTravel(from, to) {
  if (!from.length || stroke) return;
  to.push(state());
  restore(from.pop());
}
function clearAll() {
  if (stroke || isEmpty(layer)) return;
  snapshot();
  layer.mask.fill(0);
  layer.pivot = null;
  maskChanged();
  placePivot();
  drawThumb(layer);
}
function fillAll() {
  if (stroke) return;
  snapshot();
  layer.mask.fill(Math.round(brush.hardness * 2.55));
  layer.pivot ??= maskSize.map((v) => v / 2);
  setHint(null);
  maskChanged();
  placePivot();
  drawThumb(layer);
}
$('undo').addEventListener('click', () => timeTravel(undo, redo));
$('redo').addEventListener('click', () => timeTravel(redo, undo));
$('fill').addEventListener('click', fillAll);
$('clear').addEventListener('click', clearAll);
$('show').addEventListener('change', () => { needsDraw = true; });

/* ---------- keyboard ---------- */

const nudge = (key, by) => {
  const { range } = sliders[key];
  if (range.disabled) return;
  range.value = bag(key)[key] + by;
  range.dispatchEvent(new Event('input'));
};
const HOTKEYS = {
  ' ': () => setTool(tool() === 'brush' ? 'eraser' : 'brush'),
  b: () => setTool('brush'),
  e: () => setTool('eraser'),
  c: () => setTool('center'),
  h: () => setTool('hand'),
  n: addLayer,
  '[': () => nudge('size', -5),
  ']': () => nudge('size', 5),
  '{': () => nudge('hardness', -10),
  '}': () => nudge('hardness', 10),
  p: togglePlay,
  m: () => $('show').click(),
  '+': () => zoomTo(zoom * 1.5),
  '=': () => zoomTo(zoom * 1.5),
  '-': () => zoomTo(zoom / 1.5),
  0: () => zoomTo(1),
  delete: clearAll,
  backspace: clearAll,
  '?': () => $('keys').togglePopover(),
};
Object.keys(PRESETS).forEach((name, i) => { HOTKEYS[i + 1] = () => document.querySelector(`[name=preset][value=${name}]`).click(); });
const REPEATS = '[]{}+=-';

addEventListener('keydown', (e) => {
  if (e.isComposing || e.target.isContentEditable || e.target.matches?.('input[type=number], select')) return;
  // With a Chinese input method on, e.key is not the letter that was pressed
  const bracket = { BracketLeft: '[{', BracketRight: ']}' }[e.code]?.[+e.shiftKey];
  const key = bracket ?? (/^Key[A-Z]$/.test(e.code) && !/^[a-z]$/i.test(e.key) ? e.code[3] : e.key).toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z' && !e.shiftKey) timeTravel(undo, redo);
    else if (key === 'z' || key === 'y') timeTravel(redo, undo);
    else if (key === 's') { if (!job) $('export').requestSubmit(); }
    else return;
    e.preventDefault();
    return;
  }
  if (e.altKey || !Object.hasOwn(HOTKEYS, key) || (e.repeat && !REPEATS.includes(key))) return;
  // Someone tabbing through the controls still presses the focused one with Space
  if (key === ' ' && e.target.closest('button, a, input:not([type=range])')) return;
  e.preventDefault();
  HOTKEYS[key]();
});
// ...but a control that was merely clicked must not swallow the next Space
addEventListener('click', (e) => {
  if (!e.detail) return;
  setTimeout(() => {
    const el = document.activeElement;
    if (el.matches('.tools *, .panel *, .zoom *, .layers *') && el.matches('button, [type=radio], [type=checkbox]')) el.blur();
  });
});

/* ---------- preview ---------- */

let last = 0, lastFrame = -1;
let gain = 1; // the loop steps back while the picture is handled, then eases in again

function springBack(seconds) {
  if (gesture?.pointer || !(shiftX.a || shiftY.a)) return;
  const x = shiftX.a, y = shiftY.a, n = Math.ceil(seconds * 240);
  for (let i = 0; i < n; i++) for (const s of [shiftX, shiftY]) settleAxis(s, 0, 16, 0.75, seconds / n);
  if (Math.hypot(shiftX.a, shiftY.a) < 0.3 && Math.hypot(shiftX.va, shiftY.va) < 5) {
    for (const s of [shiftX, shiftY]) Object.assign(s, { a: 0, va: 0 });
  }
  travel[0] += shiftX.a - x;
  travel[1] += shiftY.a - y;
  movePicture();
}
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(100, now - last);
  last = now;
  if (!renderer || !image) return;

  if (resizeDue && !gesture) { // while pinching the browser just scales the last picture
    const w = base[0] * zoom, h = base[1] * zoom;
    const k = Math.min(devicePixelRatio, MAX_BACKING / Math.max(w, h));
    const vw = Math.max(1, Math.round(w * k)), vh = Math.max(1, Math.round(h * k));
    if (view.width !== vw || view.height !== vh) { view.width = vw; view.height = vh; }
    resizeDue = false;
    needsDraw = true;
  }
  syncFields();
  if (!stroke) syncMotion();
  const sec = Math.max(0.001, dt / 1000);
  springBack(sec);
  const [mx, my] = travel;
  travel = [0, 0];
  for (const { toy, field, params, hidden } of layers) {
    if (hidden || !field.bounds || !(toy.active || mx || my)) continue;
    const radius = (field.radius * base[0] * zoom) / field.w; // on screen
    toy.step(sec, mx / sec / radius, my / sec / radius, params);
  }
  const busy = layers.some((l) => l.toy.active);
  gain = stroke ? 0 : Math.min(1, Math.max(0, gain + (busy ? -sec / 0.12 : sec / 0.7)));
  if (replaying(layer) && gain && gain < 1 && !busy) { gain = 1; clock = 0; } // a replay starts from its beginning

  // The picture holds still during a stroke so paint lands where the pointer is.
  if (playing && !stroke) clock = (clock + dt / 1000 / seconds()) % 1;
  // Same frame steps as the exported file, so the preview is the result. Handling it runs at full rate.
  const handled = busy || gain < 1;
  const { frames } = layer.loop; // the same for every layer
  const frame = handled ? clock * frames : Math.floor(clock * frames);

  const wanted = $('show').checked || stroke || now < overlayHold ? 1 : 0;
  if (overlay !== wanted) {
    const step = dt / (wanted ? 80 : 260);
    overlay = wanted ? Math.min(1, overlay + step) : Math.max(0, overlay - step);
    needsDraw = true;
  }
  if (frame === lastFrame && !needsDraw && !handled && !overlay) return;
  lastFrame = frame;
  needsDraw = busy; // one more frame once it has come to rest
  const eased = gain * gain * (3 - 2 * gain);
  const poses = layers.map((l) => {
    const pose = poseOf(l, frame, eased);
    return l.toy.active ? { ...pose, squash: l.params.squash / 100, wave: pose.wave.map((v, i) => v + l.toy.wave[i]), pulls: [...l.toy.pulls, ...pose.pulls] } : pose;
  });
  renderer.draw(poses, {
    amount: overlay, time: reduceMotion.matches ? 0 : now / 1400, current: layers.indexOf(layer),
    tones: layers.map((l) => [1, 3, 5].map((i) => parseInt(TONES[l.tone].slice(i, i + 2), 16) / 255).concat(l.hidden ? 0 : 1 / l.field.radius)),
  });
  const line = $('trace').lastElementChild;
  line.setAttribute('x1', (frame / frames) * 200);
  line.setAttribute('x2', (frame / frames) * 200);
}

/* ---------- export ---------- */

let job = null, downloadUrl = null;
const outputSize = () => fitSize(image.width, image.height, +$('edge').value);

function refreshExport() {
  if (job || !image) return;
  $('goText').textContent = t('go', { gif: 'GIF', webp: 'WebP', webm: 'WebM' }[format()]);
  if (!result) $('result').textContent = t('info', ...outputSize(), layer.loop.frames);
}
function setResult(render, isError = false) {
  result = render;
  $('result').classList.toggle('error', isError);
  if (render) render(); else refreshExport();
}
const message = (key, isError) => setResult(() => { $('result').textContent = t(key); }, isError);

$('export').addEventListener('change', () => { setResult(null); for (const l of layers) l.stale = true; refreshMotion(); });
$('export').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (job) return job.abort();
  if (!renderer) return message('errGl', true);
  // The paint may have changed since the last frame
  syncFields();
  syncMotion();
  const shown = layers.filter((l) => !l.hidden && l.field.bounds);
  if (!shown.length) return message('errEmpty', true);
  const still = ({ params: p, ...l }) => !replaying(l) && (!p.power || !(p.sway || p.swell || p.orbit));
  if (shown.every(still)) return message('errStill', true);

  job = new AbortController();
  setResult(null);
  $('result').textContent = '';
  const progress = (p) => {
    $('go').style.setProperty('--p', p);
    $('goText').textContent = t('working', Math.round(p * 100));
  };
  $('go').classList.add('busy');
  progress(0);
  const [width, height] = outputSize(), type = format(), name = `${fileName}-duai.${type}`;
  const { frames } = layer.loop;
  const poses = Array.from({ length: frames }, (_, i) => shown.map((l) => poseOf(l, i))); // sliders stay usable meanwhile
  const areas = shown.map((l) => (replaying(l) ? pullBounds(l.motion, l.field) : l.field.bounds));
  const bounds = [Math.min, Math.min, Math.max, Math.max].map((pick, i) => pick(...areas.map((b) => b[i])));
  try {
    const blob = await exportLoop({
      format: type, width, height, frames, fps: fps(), posesOf: (i) => poses[i], bounds,
      image, fields: shown.map((l) => l.field), alpha, signal: job.signal, onProgress: progress,
    });
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: downloadUrl, download: name });
    link.click();
    const size = blob.size < 1e6 ? `${Math.round(blob.size / 1e3)} KB` : `${(blob.size / 1e6).toFixed(1)} MB`;
    setResult(() => {
      link.textContent = t('again');
      $('result').replaceChildren(t('saved', name, size), ' ', link);
    });
  } catch (err) {
    if (job.signal.aborted) message('cancelled');
    else {
      console.error(err);
      message(err.code === 'noWebm' ? 'errWebm' : 'errExport', true);
    }
  } finally {
    job = null;
    $('go').classList.remove('busy');
    refreshExport();
  }
});

/* ---------- language and start ---------- */

function refreshLanguage() {
  $('lang').textContent = t('other');
  $('lang').lang = t('otherLang');
  for (const host of document.querySelectorAll('.slider')) {
    host.querySelector('[type=number]').setAttribute('aria-label', t('valueOf', t(host.dataset.key)));
  }
  sliders.hardness.range.parentElement.title = t('hardnessTip');
  for (const el of document.querySelectorAll('[data-key=spring]')) el.title = t('springTip');
  for (const el of document.querySelectorAll('.slider[data-key=focus]')) el.title = t('focusTip');
  $('show').parentElement.title = `${t('showArea')} (M)`;
  for (const o of $('seconds').options) o.textContent = t('sec', o.value);
  if (hint) setHint(hint, $('hint').classList.contains('error'));
  if (pasteNote) $('pasteNote').textContent = t(pasteNote);
  refreshPlay();
  showLayers();
  refreshMotion();
  result?.();
}
$('lang').addEventListener('click', () => { toggleLanguage(); refreshLanguage(); });

applyLanguage();
refreshLanguage();
if (!renderer) setHint('errGl', true);
await loadImage(`${import.meta.env.BASE_URL}pudding.webp`, 'pudding');
// The sample arrives already painted: firm on top, looser towards the plate it stands on.
for (const [x0, x1, y, r, hard] of [[0.36, 0.76, 0.30, 0.17, 1], [0.34, 0.80, 0.50, 0.17, 0.75], [0.32, 0.86, 0.68, 0.13, 0.35]]) {
  const [w, h] = maskSize;
  stamp(layer.mask, w, h, x0 * w, y * h, x1 * w, y * h, r * w, hard, false);
}
layer.pivot = [0.55 * maskSize[0], 0.36 * maskSize[1]];
placePivot();
showLayers();
requestAnimationFrame(tick);
