import '@fontsource/huninn/index.css';
import {
  LINK_RANGES, MASK_SIZE, MAX_KEYS, MAX_LAYERS, MAX_LINKS, MAX_SECONDS, PRESETS, RANGES, SHAPES, WAVE, addPoses, axis, bakeLoop, bakeRig, coreRatio, createField, fitSize,
  loopInfo, poseAt, poseRig, poseSwing, rigAt, rigGain, settleAxis, stamp, swingAmount, trailing,
} from './core.js';
import { bakePull, createToy, liftLayers, moveFingertip, paintAt, samplePull } from './toy.js';
import { bakeKnocks, findPairs, knockAt, knockPose, knocksRest, moveOf, restKnocks, stepKnocks } from './contact.js';
import { createCurveEditor } from './curve.js';
import { Renderer } from './renderer.js';
import { exportClip, exportRecording } from './export.js';
import { applyLanguage, t, toggleLanguage } from './i18n.js';
import { imageUrl, nameFromUrl, proxied } from './source.js';

const $ = (id) => document.getElementById(id);
const view = $('view'), ring = $('ring'), stage = $('stage'), fit = $('fit');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const coarse = matchMedia('(pointer: coarse)');
const MAX_IMAGE = 2048, UNDO_LIMIT = 40, MAX_ZOOM = 8, MAX_BACKING = 2400;

const TONES = ['#0a45db', '#e0246e', '#0b9450', '#7c3aed', '#e85d00', '#0092b8', '#a16207', '#be123c',
  '#4d7c0f', '#c026d3', '#0f766e', '#1e3a8a', '#9a3412', '#6b7280', '#db7093', '#5b8def'];
const brush = { size: 30, hardness: 100, slapForce: 65, pressForce: 75, pressSize: 20 };
let playing = !reduceMotion.matches;
let clock = 0; // 0..1 through the clip, including any rest at the end

let image, alpha = false, fileName = 'pudding';
let maskSize = [1, 1];
let layers = [], layer; // layer: the one being edited
let undo = [], redo = [];
let takeKnown = false; // whether they have found out where to replay a pull
let needsDraw = true;
let hint = 'hintSample', result = null; // result: () => fills #result, re-run on language change

/** These belong to the layer, not to the wobble. Pulling by hand needs floppy even where there is no slider for it. */
const presetParams = (name, { spring, soften, bump, delay }, from = PRESETS[name]) => ({ spring, soften, bump, delay, floppy: 60, ...structuredClone(from) });
/** Neighbours out of step look alive, and only then do they meet. */
const DELAYS = [0, 10, 5, 15];

const amplitudes = { x: 'inX', y: 'inY', tilt: 'tilt', puff: 'swell' };
const isFlat = (keys) => keys.every(([, value]) => value === 0);

/** The last wobble of their own, for other layers and the next visit. */
let design = PRESETS.custom;
try {
  const saved = JSON.parse(localStorage.getItem('design'));
  if (saved && saved.hold === undefined) saved.hold = 0;
  const within = (v, [lo, hi]) => Number.isFinite(v) && v >= lo && v <= hi, some = (list, max) => Array.isArray(list) && list.length > 0 && list.length <= max;
  const sound = saved && Object.entries(PRESETS.custom).every(([k, v]) => typeof v !== 'number' || within(saved[k], RANGES[k]))
    && some(saved.links, MAX_LINKS) && saved.links.every((l) => Object.entries(LINK_RANGES).every(([k, range]) => within(l?.[k], range)))
    && Object.keys(PRESETS.custom.curves).every((c) => some(saved.curves?.[c], MAX_KEYS)
      && saved.curves[c].every((k, i, all) => within(k?.[0], [0, 1]) && within(k[1], [-1, 1]) && (!i || k[0] > all[i - 1][0])));
  if (sound) {
    design = saved;
    // Older designs kept nonzero amounts even when the corresponding curve was off.
    for (const [axis, key] of Object.entries(amplitudes)) if (isFlat(design.curves[axis])) design[key] = 0;
  }
} catch { /* private mode, or not ours: start from the default */ }
function keepDesign() {
  design = structuredClone(Object.fromEntries(Object.keys(PRESETS.custom).map((k) => [k, layer.params[k]])));
  try { localStorage.setItem('design', JSON.stringify(design)); } catch { /* kept for this visit only */ }
}
function makeLayer() {
  const [w, h] = maskSize;
  return {
    tone: TONES.findIndex((_, i) => layers.every((l) => l.tone !== i)),
    hidden: false,
    mask: new Uint8Array(w * h),
    pivot: null, // [x, y] in mask texels: where the first stroke began, or wherever it was moved since
    field: createField(w, h),
    preset: 'swingX',
    params: presetParams('swingX', { spring: 70, soften: 40, bump: 70, delay: DELAYS[layers.length % DELAYS.length] }),
    take: null, // the last pull made by hand: { x, y, path }, replayed by the "pull" wobble
    toy: createToy(),
    loop: null, motion: null,
    moves: null, // what its neighbours feel of that motion, see bakeContact()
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
view.addEventListener('webglcontextlost', (e) => { e.preventDefault(); renderer = null; stopRecording(); });
view.addEventListener('webglcontextrestored', () => {
  renderer = new Renderer(view);
  renderer.setImage(image);
  for (const l of layers) l.upload = true;
});

/* ---------- sliders ---------- */

const sliders = {};
/** Where a setting lives: the brush is shared, everything else belongs to the layer being edited. */
const bag = (key) => (key in brush ? brush : key in LINK_RANGES ? layer.params.links?.[linkAt] : layer.params);
let linkAt = 0; // which pendulum of the rig the sliders belong to
/** A key may have two sliders, in the toolbar and in the panel; they move together. */
function makeSlider(host, key, [min, max, step], onInput) {
  const twin = sliders[key], id = twin ? `${key}-2` : key;
  const scale = key === 'mobility' ? 100 : 1;
  const unit = { size: 'px', speed: 'Hz', swings: '×', hold: 's', angle: '°', length: '', reaction: '×', settle: '×' }[key] ?? '%';
  host.classList.add('slider');
  host.dataset.key = key;
  host.innerHTML = `<label for="r-${id}" data-i18n="${key}"></label>
    <input type="range" id="r-${id}" min="${min * scale}" max="${max * scale}" step="${step * scale}">
    <input type="number" id="n-${id}" min="${min * scale}" max="${max * scale}" step="${step * scale}" inputmode="decimal">
    <span class="unit">${unit}</span>`;
  const [range, number] = host.querySelectorAll('input');
  const show = (typing) => {
    const v = bag(key)?.[key];
    if (v === undefined) return; // not a setting of this wobble, so its slider is hidden
    range.value = (v * scale).toFixed(2);
    if (!typing) number.value = range.value;
    range.setAttribute('aria-valuetext', `${range.value} ${unit}`);
    range.style.setProperty('--v', (+range.value - +range.min) / (+range.max - +range.min || 1));
  };
  const set = (raw, typing) => {
    const v = parseFloat(raw);
    if (Number.isNaN(v)) return;
    range.value = v; // native range clamps and snaps typed values to the same steps
    bag(key)[key] = +range.value / scale;
    for (const s of sliders[key].all) s(typing && s === show);
    onInput(key);
  };
  range.addEventListener('input', () => set(range.value));
  number.addEventListener('input', () => set(number.value, true));
  number.addEventListener('change', () => show());
  number.addEventListener('blur', () => show());
  if (!(key in brush)) host.addEventListener('change', () => {
    if (layer.params.swingAxis && playing) restart();
  });
  const all = [...(twin?.all ?? []), show];
  sliders[key] = { all, show: () => all.forEach((s) => s()), range, number };
  show();
}

for (const host of document.querySelectorAll('.slider[data-key]')) {
  const { key, min, max, step } = host.dataset;
  makeSlider(host, key, [+min, +max, +step], key in brush ? previewBrush : onParam);
}
makeSlider($('sliders').appendChild(document.createElement('div')), 'spring', [0, 100, 1], onParam);
for (const [key, range] of Object.entries({ ...RANGES, ...LINK_RANGES })) {
  const host = $(key in LINK_RANGES ? 'linkSliders' : key === 'speed' ? 'tempo' : ['inX', 'inY', 'tilt'].includes(key) ? 'inputs' : 'sliders');
  makeSlider(host.appendChild(document.createElement('div')), key, range, onParam);
}
sliders.angle.range.previousElementSibling.insertAdjacentHTML('afterend', '<svg class="compass" aria-hidden="true"><use href="#i-arrow"/></svg>');

function onParam(key) {
  if (key === 'soften' || key === 'focus') layer.dirty = true;
  const p = layer.params;
  if (p.curves && p[key] > 0) {
    const axis = Object.keys(amplitudes).find((c) => amplitudes[c] === key);
    if (axis && isFlat(p.curves[axis])) {
      p.curves[axis] = structuredClone(SHAPES.smooth);
      if (axis === channel) showCurve();
    }
  }
  refreshMotion(key);
}

/* ---------- presets and motion trace ---------- */

/** at(i) gives -1..1 for 200 steps through the clip; the curve is 200 x 40. */
function tracePath(at) {
  let d = '';
  for (let i = 0; i <= 200; i++) d += `${i ? 'L' : 'M'}${i} ${(20 - at(i % 200) * 18).toFixed(1)}`;
  return d;
}
function traceLoop(params, loop) {
  if (params.swingAxis) return tracePath((i) => swingAmount(params, i / 200, 0, loop.swings) / Math.max(0.35, 0.007 * params.power));
  const amp = Math.min(1, 0.35 + params.power / 100), motion = bakeLoop(loop, 200);
  return tracePath((i) => motion[i * 2] * amp);
}
/** How far the centre and the body are out, in the direction the centre moves most. */
function traceRig(params, table, loop) {
  const { length } = params.links;
  const centre = Array.from({ length: 200 }, (_, i) => {
    const gain = loop ? rigGain(loop, i / 200 * loop.activeFrames) : 1;
    const { wave, swell } = poseRig(params, table, i / 200, gain);
    return [wave[0], -wave[1], swell];
  });
  const reach = (c) => Math.max(...centre.map((v) => Math.abs(v[c])));
  const peaks = [0, 1, 2].map(reach), c = peaks.indexOf(Math.max(...peaks));
  return {
    centre: tracePath((i) => centre[i][c] / 0.5),
    body: tracePath((i) => {
      const [x, y, , puff] = rigAt(table, length, i / 200);
      return c === 2 ? puff : (c ? -y : x) / 0.65;
    }),
  };
}
/** How far the grabbed spot is out, measured along its furthest point. */
function tracePull(pull, params, seconds) {
  if (!pull) return tracePath(() => 0);
  const baked = bakePull(pull, params, seconds, 200);
  const far = baked.reduce((a, b) => (Math.hypot(b.lx, b.ly) > Math.hypot(a.lx, a.ly) ? b : a));
  const len2 = far.lx ** 2 + far.ly ** 2 || 1;
  return tracePath((i) => (baked[i].lx * far.lx + baked[i].ly * far.ly) / len2 * params.power / 100);
}

for (const [name, params] of Object.entries(PRESETS)) {
  const d = name === 'pull'
    ? tracePull({ x: 0, y: 0, radius: 60, weight: 1, share: 1, path: [[0, 0, 0], [0.35, 30, 0]] }, { ...params, spring: layer.params.spring }, 3)
    : params.links ? traceRig(params, bakeRig(params, loopInfo(params, 3, 15))).centre : traceLoop(params, loopInfo(params, 3, 15));
  $('presets').insertAdjacentHTML('beforeend', `<label><input type="radio" name="preset" value="${name}" class="vh">
    <span><svg viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"><path d="${d}"/></svg><b data-i18n="${name}"></b></span></label>`);
}
$('presets').querySelector('input').checked = true;

function usePreset(name, reset = false) {
  const { swings, swingAxis: previousSwing } = layer.params;
  layer.preset = name;
  layer.params = presetParams(name, layer.params, name === 'custom' && !reset ? design : undefined);
  if (!reset && previousSwing && layer.params.swingAxis) layer.params.swings = swings;
  editor.deselect();
  layer.dirty = true; // focus shapes the field
  showParams();
  restart();
  if (name === 'pull') {
    takeKnown = true;
    setHint(layer.take ? null : 'hintPull');
  } else if (hint === 'hintPull') setHint(null);
  refreshMotion();
}
const FOR_PULL = ['power', 'spring', 'floppy', 'squash', 'focus'];
function showParams() {
  const used = layer.preset === 'pull' ? FOR_PULL : Object.keys(PRESETS[layer.preset]);
  const swell = sliders.swell.range.parentElement;
  if (layer.params.curves) $('inputs').append(swell);
  else sliders.squash.range.parentElement.after(swell);
  for (const el of document.querySelectorAll('#tempo > *, #inputs > *, #sliders > *')) {
    const { key } = el.dataset;
    el.hidden = ['bump', 'delay'].includes(key) ? layers.length < 2 : key !== 'soften' && !used.includes(key);
  }
  document.querySelector(`[name=preset][value=${layer.preset}]`).checked = true;
  sliders.delay.range.parentElement.title = layer.params.swingAxis ? t('swingDelay') : t('tips').delay;
  document.querySelector('.panel').classList.toggle('designing', Boolean(layer.params.curves));
  showCurve();
  showLinks();
  for (const s of Object.values(sliders)) s.show();
}

/* ---------- pendulums ---------- */

function showLinks() {
  const { links = [] } = layer.params;
  linkAt = Math.min(linkAt, Math.max(0, links.length - 1));
  $('links').querySelectorAll('label').forEach((el) => el.remove());
  links.forEach((_, i) => {
    const chip = document.createElement('label');
    chip.innerHTML = `<input type="radio" name="link" class="vh"><span>${i + 1}</span>`;
    const input = chip.firstElementChild;
    input.checked = i === linkAt;
    input.setAttribute('aria-label', t('linkN', i + 1));
    input.addEventListener('change', () => { linkAt = i; for (const key in LINK_RANGES) sliders[key].show(); needsDraw = true; });
    $('links').append(chip);
  });
  $('linkAdd').disabled = links.length === MAX_LINKS;
  $('linkDrop').disabled = links.length < 2;
}
/** Both work on the selected pendulum: a copy goes in right after it, or it is taken out. */
function changeLinks(edit) {
  edit(layer.params.links);
  layer.toy.clear();
  showParams();
  refreshMotion();
}
$('linkAdd').addEventListener('click', () => changeLinks((links) => { links.splice(linkAt + 1, 0, { ...links[linkAt] }); linkAt++; }));
$('linkDrop').addEventListener('click', () => changeLinks((links) => links.splice(linkAt, 1)));

/* ---------- designing a wobble ---------- */

let channel = 'x'; // which way the curve being edited moves the body
const editor = createCurveEditor($('curve'), {
  get: () => layer.params.curves[channel],
  set: setCurve,
  label: (at, v) => t('keyAt', Math.round(at * 100), Math.round(v * 100)),
  selected(point, canRemove) {
    $('keyDrop').disabled = !canRemove;
    for (const [i, input] of pointInputs.entries()) {
      input.disabled = !point;
      input.value = point ? Math.round(point[i] * 100) : '';
    }
  },
});
const pointInputs = [$('pointTime'), $('pointValue')];
for (const input of pointInputs) input.addEventListener('change', () => {
  if (input.value === '') return editor.show();
  editor.moveSelected(+pointInputs[0].value / 100, +pointInputs[1].value / 100);
});
function setCurve(keys) {
  const p = layer.params, key = amplitudes[channel];
  p.curves[channel] = keys;
  p[key] = isFlat(keys) ? 0 : p[key] || 50;
  sliders[key].show();
  showCurve();
  refreshMotion();
}
for (const [name, label] of Object.entries(amplitudes)) {
  $('channels').insertAdjacentHTML('beforeend', `<label><input type="radio" name="channel" value="${name}" class="vh"${name === channel ? ' checked' : ''}><span data-i18n="${label}"></span></label>`);
}
$('channels').addEventListener('change', (e) => { channel = e.target.value; editor.deselect(); showCurve(); });
for (const name of Object.keys(SHAPES)) {
  const button = Object.assign(document.createElement('button'), { type: 'button', className: 'text' });
  button.dataset.i18n = button.dataset.shape = name;
  button.addEventListener('click', () => { editor.deselect(); setCurve(structuredClone(SHAPES[name])); });
  $('shapes').append(button);
}
$('keyDrop').addEventListener('click', () => editor.remove());
function showCurve() {
  if (!layer.params.curves) return;
  const [positive, negative] = t('ends')[channel];
  $('curveTop').textContent = `${positive} +100%`;
  $('curveBottom').textContent = `${negative} −100%`;
  editor.show();
}

/** The rig as it swings right now: the hook is the body, every ball a pendulum under the one before it. */
function drawSwing(at, gain) {
  const { links } = layer.params;
  if (!links || !$('advanced').open) return;
  const now = rigAt(layer.motion, links.length, phaseOf(layer, at)), total = links.reduce((s, l) => s + Math.sqrt(l.length), 0);
  const hook = [55 + now[0] * 24 * gain, 26 + now[1] * 24 * gain];
  let y = hook[1];
  const balls = links.map((l, i) => {
    y += (62 * Math.sqrt(l.length)) / total;
    const [dx, dy] = [0, 1].map((c) => Math.max(-36, Math.min(36, 30 * (now[4 + i * 2 + c] * gain + (layer.toy.links[i]?.[c].a ?? 0)))));
    return [hook[0] + dx, y + dy * 0.6];
  });
  const f = (v) => v.toFixed(1), tip = 11 * Math.sin(now[2] * gain);
  $('swing').innerHTML = `<path class="hook" d="M${f(hook[0] - 11)} ${f(hook[1] - tip)}L${f(hook[0] + 11)} ${f(hook[1] + tip)}"/>
    <path d="M${[hook, ...balls].map((p) => p.map(f).join(' ')).join('L')}"/>
    ${balls.map(([x, y], i) => `<circle cx="${f(x)}" cy="${f(y)}" r="${i === linkAt ? 6 : 4.5}"${i === linkAt ? ' class="on"' : ''}/>`).join('')}`;
}
for (const panel of [$('advanced'), $('curveDetails')]) panel.addEventListener('toggle', () => { needsDraw = true; });
$('presets').addEventListener('change', (e) => usePreset(e.target.value));
$('presets').addEventListener('click', (e) => {
  if (e.target.name === 'preset' && handling()) setTool('brush');
  if (e.target.value === layer.preset && layer.params.swingAxis) {
    playing = true;
    restart();
  }
});
$('reset').addEventListener('click', () => { usePreset(layer.preset, true); $('presets').querySelector(':checked').focus(); });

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
const STILL = addPoses();
/** Where in its own loop (0..1) a layer is at frame `at` of the clip. */
function phaseOf(l, at) {
  if (l.params.swingAxis) return at / l.loop.frames;
  const u = Math.min(1, at / (l.loop.activeFrames ?? l.loop.frames)) - l.params.delay / 100 / (replaying(l) ? 1 : l.loop.cycles);
  return u - Math.floor(u);
}
/** What a layer does by itself at frame `at` of the clip. */
function ownPose(l, at, gain = 1) {
  if (l.hidden || !l.field.bounds) return STILL;
  if (l.params.swingAxis) return poseSwing(l.params, phaseOf(l, at), gain, l.loop.swings);
  if (l.params.links) {
    gain *= rigGain(l.loop, at);
    return gain ? poseRig(l.params, l.motion, phaseOf(l, at), gain) : STILL;
  }
  if (!replaying(l)) return poseAt(l.params, l.motion, phaseOf(l, at), l.loop.cycles, gain);
  if (!l.motion.length) return STILL;
  const pos = phaseOf(l, at) * l.loop.frames, i = Math.floor(pos) % l.loop.frames, f = pos - Math.floor(pos);
  const strength = gain * l.params.power / 100;
  const p = l.motion[i], q = l.motion[(i + 1) % l.loop.frames], between = (a, b) => strength * (a + (b - a) * f);
  const wave = p.wave.map((v, k) => between(v, q.wave[k]));
  return addPoses({ wave, ...trailing(wave, l.params.squash), pulls: [{ ...p, lx: between(p.lx, q.lx), ly: between(p.ly, q.ly) }] });
}
/** The same with its neighbours knocking into it; the preview and the exporter both draw this. */
function poseOf(l, at, gain = 1) {
  const own = ownPose(l, at, gain), k = contact.table ? contact.bodies.indexOf(l) : -1;
  if (k < 0) return own;
  if (l.params.links) gain *= rigGain(l.loop, at);
  return addPoses(own, knockAt(contact.table, contact.bodies.length, k, at / l.loop.frames, gain));
}

/* Layers lying side by side collide. table: how, over one clip; live: how right now, while they are handled. */
let contact = { stale: true, bodies: [], pairs: [], table: null, live: [] };
function bakeContact() {
  const bodies = layers.filter((l) => !l.hidden && l.field.body), pairs = findPairs(bodies.map(({ field, params }) => ({ field, bump: params.bump })));
  $('liftSqueeze').parentElement.hidden = bodies.length < 2;
  // Skip identical frames during the hold only if no other layer is still moving.
  const restFrame = bodies.reduce((last, l) => Math.max(last, l.loop.activeFrames ?? Infinity), layer.loop.activeFrames ?? Infinity);
  contact = { stale: false, restFrame, bodies, pairs, table: null, live: restKnocks(bodies.length) };
  if (pairs.length) {
    const { frames, seconds: long } = layer.loop;
    contact.table = bakeKnocks(pairs, bodies.map((l) => (l.moves ??= Array.from({ length: frames * 4 }, (_, i) => moveOf(ownPose(l, i / 4), l.field.body.span)))), long);
  }
  needsDraw = true;
}

function bakeMotion(l, key) {
  l.stale = false;
  l.moves = null;
  contact.stale = true;
  l.loop = loopInfo(l.params, seconds(), fps());
  if (l.params.swingAxis) l.motion = null;
  else if (l.params.links) {
    const reshape = key === 'power' || key === 'squash';
    if (!['focus', 'soften', 'bump', 'delay'].includes(key) && (!reshape || l.motion.vertical)) l.motion = bakeRig(l.params, l.loop);
  } else if (!replaying(l)) l.motion = bakeLoop(l.loop);
  else {
    const pull = currentPull(l);
    l.motion = pull ? bakePull(pull, l.params, l.loop.seconds, l.loop.frames) : [];
  }
  needsDraw = true;
}
/** The edited layer's motion, and everything in the panel that describes it. */
function refreshMotion(key) {
  bakeMotion(layer, key);
  if (layer.preset === 'custom') keepDesign();
  const { params, loop } = layer;
  if (params.swingAxis) {
    const slider = sliders.swings;
    slider.number.max = slider.range.max = loop.maxSwings;
    if (key !== 'swings') slider.show();
  }
  if (params.hold !== undefined) {
    const slider = sliders.hold;
    slider.number.max = slider.range.max = loop.seconds - 0.5;
    if (key !== 'hold') slider.show();
  }
  const lines = params.links ? traceRig(params, layer.motion, loop)
    : { body: '', centre: replaying(layer) ? tracePull(currentPull(layer), params, loop.seconds) : traceLoop(params, loop) };
  const [body, centre] = $('trace').querySelectorAll('path');
  body.setAttribute('d', lines.body);
  centre.setAttribute('d', lines.centre);
  const hold = +((loop.frames - (loop.activeFrames ?? loop.frames)) / fps()).toFixed(2);
  $('loopInfo').textContent = params.swingAxis ? t('swingLoop', loop.seconds, loop.swings)
    : replaying(layer) ? t('loopPull', seconds()) : t(params.links ? 'loopRig' : 'loop', loop.cycles, seconds(), hold);
  $('reset').hidden = Object.entries(PRESETS[layer.preset]).every(([k, v]) => JSON.stringify(params[k]) === JSON.stringify(v));
  if (params.angle !== undefined) document.querySelector('.compass').style.rotate = `${-params.angle}deg`;
  refreshExport();
}

// Presets and fingertip pressure keep their focused field. Switching tools only
// swaps the preview texture; a preset export always reads the original field.
let broad = false;
const previewField = (l) => broad ? l.field.live : l.field;
/** Brings fields and their textures up to date with the paint. */
function syncFields() {
  layers.forEach((l, i) => {
    if (l.dirty) {
      l.field.update(l.mask, l.params, l.pivot);
      l.dirty = false;
      l.upload = contact.stale = true;
      l.moves = null;
      l.stale ||= replaying(l); // which spot is pulled, and how big it is, comes from the paint
    }
    if (!l.upload) return;
    renderer.setField(i, previewField(l));
    l.upload = false;
    needsDraw = true;
  });
}
function syncMotion() {
  for (const l of layers) if (l.stale) { if (l === layer) refreshMotion(); else bakeMotion(l); }
  if (contact.stale) bakeContact();
}

function refreshPlay() {
  const action = playing && !handling() ? 'pause' : 'play';
  $('play').title = t(action);
  $('play').setAttribute('aria-label', $('play').title);
  $('play').querySelector('use').setAttribute('href', `#i-${action}`);
}
function restart() {
  clock = 0;
  needsDraw = true;
  refreshPlay();
}
function togglePlay() {
  if (handling()) {
    playing = true;
    setTool('brush');
  } else playing = !playing;
  refreshPlay();
}
$('play').addEventListener('click', togglePlay);

/* ---------- layers ---------- */

const isEmpty = (l) => !l.mask.some(Boolean);

function showLayers() {
  contact.stale = true;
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
      if (l.mask[at]) ctx.fillRect(x, y, 1, 1);
    }
  }
}

function selectLayer(l) {
  if (stroke) return;
  layer = l;
  editor.deselect();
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
  mark.hidden = !layer.pivot || layer.hidden || handling();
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

  stopRecording();
  image = canvas;
  view.classList.toggle('alpha', alpha);
  fileName = name.replace(/\.[^.]+$/, '') || 'image';
  const m = MASK_SIZE / Math.max(canvas.width, canvas.height);
  const w = Math.max(1, Math.round(canvas.width * m)), h = Math.max(1, Math.round(canvas.height * m));
  maskSize = [w, h];
  const edge = Math.max(canvas.width, canvas.height);
  for (const input of [sliders.size.range, sliders.size.number]) {
    input.min = Math.ceil(2 / m);
    input.max = Math.max(1, Math.round(0.615 * edge));
  }
  brush.size = Math.max(1, Math.round(edge * 0.12));
  layers = [];
  layers.push(layer = makeLayer());
  undo = [];
  redo = [];
  stroke = pull = gesture = null;
  releaseLift();
  releasePress();
  touches.clear();
  fit.classList.remove('holding');
  renderer?.setImage(image);
  zoom = 1;
  restart();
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
  const pinch = !isError && coarse.matches && key !== 'hintLiftTouch' && key !== 'hintPress';
  $('hint').textContent = key ? t(key) + (pinch ? t('hintPinch') : '') : '';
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
  const ox = panX + shiftX.a, oy = panY + shiftY.a;
  panX = x;
  panY = y;
  settlePan();
  if (gesture.shake) {
    // Keep the displayed position continuous even when panning a zoomed image.
    shiftX.a = ox - panX;
    shiftY.a = oy - panY;
    gesture.tx = x - panX;
    gesture.ty = y - panY;
    return;
  }
  travel[0] += x - ox;
  travel[1] += y - oy;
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
const liftMode = $('liftMode'), pressDirection = $('pressDirection');
const touchScreen = navigator.maxTouchPoints > 0 || coarse.matches;
$('liftOptions').hidden = touchScreen;
const splitLift = (e) => !touchScreen && e.pointerType === 'mouse' && liftMode.value === 'split';
const handHints = { hand: 'hintHand', press: 'hintPress', slap: 'hintSlap', lift: 'hintLift', shake: 'hintShake' };
const handling = () => tool() in handHints;
const brushRadius = () => brush.size * MASK_SIZE / (2 * Math.max(image.width, image.height));
let stroke = null; // { id, type, start, x, y, redo, moves: whether it moves the centre instead of painting }
let gesture = null; // two-finger pinch, or { pointer } dragging the picture
let pull = null; // { id, layer, from, spot, path, last } while a painted area is held with the hand tool
const touches = new Map();
const fingers = new Map();
let hands = []; // both follow one pointer until a second finger takes one
const supports = $('supports'), palm = $('palm');
let hover = null;
let overlay = 0, overlayHold = 0;

function setTool(name) {
  if (stroke) return;
  document.querySelector(`[name=tool][value=${name}]`).checked = true;
  refreshTool();
}
/** The eraser always wipes clean, so hardness means nothing to it. */
function refreshTool() {
  const off = tool() === 'eraser', hand = handling(), center = tool() === 'center';
  releaseLift();
  releasePull(false);
  releasePress();
  handHints.lift = touchScreen ? 'hintLiftTouch' : liftMode.value === 'split' ? 'hintLiftSplit' : 'hintLift';
  needsDraw = true;
  refreshPlay();
  sliders.hardness.range.disabled = sliders.hardness.number.disabled = off;
  sliders.hardness.range.parentElement.classList.toggle('off', off);
  const next = hand && tool() !== 'press';
  if (next !== broad) {
    broad = next;
    for (const l of layers) l.upload = true;
  }
  const point = center || tool() === 'slap' || tool() === 'press';
  fit.classList.toggle('hand', hand && !point);
  fit.classList.toggle('center', point);
  if (tool() === 'slap' && hover) movePalm(hover);
  else palm.setAttribute('hidden', '');
  placePivot();
  if (hand || center) {
    ring.hidden = true;
    overlayHold = hand ? 0 : performance.now() + 1200;
    setHint(hand ? handHints[tool()] : 'hintCenter');
  } else if (Object.values(handHints).includes(hint) || hint === 'hintCenter') setHint(null);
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
function releaseLift(id) {
  for (const hand of hands) if (id === undefined || hand.id === id) {
    for (const { spot } of hand.contacts) spot.held = false;
    hand.icon.setAttribute('hidden', '');
  }
  hands = id === undefined ? [] : hands.filter((hand) => hand.id !== id);
  supports.hidden = !hands.length;
  if (!hands.length && !pull && !gesture) fit.classList.remove('holding');
}
// Chorded mouse buttons change on pointermove, not on a second pointerdown.
function moveHands(e, x, y) {
  for (const hand of hands) {
    if (hand.id !== e.pointerId) continue;
    const held = !hand.button || !!(e.buttons & hand.button);
    const changed = held !== hand.outer.spot.held;
    if (changed) hand.icon.toggleAttribute('hidden', !held);
    for (const { spot, toy } of hand.contacts) {
      if (changed) {
        spot.held = held;
        if (held && !toy.pulls.includes(spot)) toy.pulls.push(spot);
      }
      if (held) {
        spot.tx += x - hand.x;
        spot.ty += y - hand.y;
      }
    }
    if (held) { hand.x = x; hand.y = y; }
  }
}

function pressForce(e, hit) {
  // Standard touch reports 0.5; pens and pressure-sensitive screens vary around it.
  const pressure = e.pointerType === 'mouse' ? 1 : 0.25 + 1.5 * e.pressure;
  return Math.min(1, brush.pressForce / 100 * pressure) * hit.share;
}
function movePress(e, { spot, field, mark }, x, y) {
  const hit = paintAt(field, x, y);
  mark.hidden = !hit;
  if (!hit) { spot.force = 0; return; }
  moveFingertip(spot, x, y, pressDirection.value);
  spot.force = pressForce(e, hit);
  const [px, py] = local(e);
  mark.style.translate = `${px}px ${py}px`;
}
function releasePress(id) {
  for (const [pointer, { spot, mark }] of fingers) if (id === undefined || pointer === id) {
    spot.held = false;
    mark.remove();
    fingers.delete(pointer);
  }
}

// Keep the cursor and impact graphics outside the recorded WebGL surface.
function movePalm(e) {
  const [x, y] = local(e);
  palm.style.translate = `${x}px ${y}px`;
  palm.removeAttribute('hidden');
}
function showImpact(e) {
  movePalm(e);
  palm.getAnimations().forEach((a) => a.cancel());
  const tap = palm.animate(reduceMotion.matches ? [{ opacity: 0.55 }, { opacity: 1 }] : [
    { transform: 'translateY(-9px) rotate(-32deg) scale(1.12)' },
    { transform: 'rotate(-7deg) scale(1.14,.78)', offset: 0.22 },
    { transform: 'translateY(-4px) rotate(-21deg) scale(.96,1.06)', offset: 0.65 },
    { transform: 'rotate(-18deg)' },
  ], { duration: reduceMotion.matches ? 120 : 250, easing: 'ease-out' });
  if (e.pointerType === 'touch') tap.onfinish = () => { if (!hover) palm.setAttribute('hidden', ''); };
  if (reduceMotion.matches) return;
  const impact = $('impact');
  impact.style.translate = palm.style.translate;
  impact.getAnimations({ subtree: true }).forEach((a) => a.cancel());
  const size = 0.72 + brush.slapForce / 120;
  const [ring, rays, sparks] = impact.children;
  function burst(el, start, end, duration, delay = 0) {
    el.animate([{ opacity: 1, scale: start }, { opacity: 0.95, offset: 0.26 }, { opacity: 0, scale: end * size }],
      { duration, delay, easing: 'cubic-bezier(.18,.65,.32,1)' });
  }
  burst(ring, 0.12, 1.35, 320);
  burst(rays, 0.32, 1, 220);
  burst(sparks, 0.5, 1.45, 260, 35);
}

function dragStart(e) {
  fit.classList.add('holding');
  gesture = { pointer: e.pointerId, from: local(e), panX: panX + shiftX.a, panY: panY + shiftY.a,
    shake: e.button !== 1, tx: shiftX.a, ty: shiftY.a };
}
function takeHold(e) {
  // An edit or undo can land just before a grab, before the next preview frame.
  if (renderer && layers.some((l) => l.dirty)) syncFields();
  const mode = tool(), [x, y] = toMask(e);
  const hit = mode !== 'shake' && [layer, ...layers.toReversed()].find((l) => !l.hidden && paintAt(l.field, x, y));
  if (hit && hit !== layer) selectLayer(hit);
  overlayHold = 0;
  setHint(null);
  if (!hit) {
    if (mode === 'hand' || mode === 'shake') dragStart(e);
    else setHint('hintPainted');
    return;
  }
  const spot = paintAt(previewField(hit), x, y);
  if (mode === 'slap') {
    hit.toy.slap(spot, hit.field.live.body, brush.slapForce);
    return showImpact(e);
  }
  if (mode === 'press') {
    const mark = document.createElement('div');
    mark.className = 'fingertip';
    fit.append(mark);
    const finger = { spot: hit.toy.fingertip(spot, pressForce(e, spot), brush.pressSize), field: hit.field, mark };
    fingers.set(e.pointerId, finger);
    return movePress(e, finger, x, y);
  }
  fit.classList.add('holding');
  if (mode === 'lift') {
    hands = liftLayers(layers, x, y, $('liftSqueeze').checked).map((contacts, i) => {
      const icon = supports.children[i];
      icon.removeAttribute('hidden');
      const outer = contacts.reduce((a, b) => (i ? a.spot.x > b.spot.x : a.spot.x < b.spot.x) ? a : b);
      return { id: e.pointerId, contacts, icon, outer, x, y, button: splitLift(e) ? 1 << i : 0 };
    });
    moveHands(e, x, y);
  } else {
    pull = {
      id: e.pointerId, layer: hit, from: [x, y], path: [[0, 0, 0]], last: e.timeStamp,
      spot: hit.toy.grab(spot),
    };
  }
}
document.querySelector('.tools').addEventListener('change', (e) => { if (e.target.name === 'tool') refreshTool(); });
liftMode.addEventListener('change', refreshTool);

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
    hover = null;
    touches.set(e.pointerId, local(e));
    if (fingers.size) {
      if (fingers.size < 2) {
        fit.setPointerCapture(e.pointerId);
        takeHold(e);
      }
      return;
    }
    if (hands.length) {
      if (hands.length === 2 && hands[0].id === hands[1].id) {
        const [x, y] = toMask(e);
        const hand = hands[x < hands[0].x ? 0 : 1];
        Object.assign(hand, { id: e.pointerId, x, y });
        fit.setPointerCapture(e.pointerId);
      }
      return;
    }
    if (touches.size === 2 && (!stroke || (stroke.type === 'touch' && e.timeStamp - stroke.start < 400))) {
      releasePull(false);
      fit.classList.remove('holding');
      if (stroke) { // the first finger of a pinch is not a brush stroke
        const pending = stroke.pending;
        redo = stroke.redo;
        stroke = null;
        ring.hidden = true;
        if (!pending) restore(undo.pop());
        overlayHold = 0;
      }
      gesture = { from: pinchState(), last: pinchState(), zoom, panX, panY };
    }
    if (touches.size > 1) return;
  } else if (e.button === 1 && !hands.length) {
    fit.setPointerCapture(e.pointerId);
    dragStart(e);
    return;
  }
  if (stroke || gesture || pull || hands.length || fingers.size) return;
  if (e.button !== 0 && !(e.button === 2 && tool() === 'lift' && splitLift(e))) return;
  e.preventDefault();
  fit.setPointerCapture(e.pointerId);
  if (document.activeElement !== document.body) document.activeElement.blur();
  if (handling()) return takeHold(e);
  const grab = tool() === 'brush' && e.target === $('pivot');
  const moves = grab || tool() === 'center';
  if (moves && isEmpty(layer)) return;
  if (layer.hidden) hideLayer(false);
  for (const l of layers) l.toy.clear(); // paint must land on a picture that holds still
  const [x, y] = toMask(e);
  stroke = { id: e.pointerId, type: e.pointerType, start: e.timeStamp, x, y, redo, moves, pending: grab };
  if (grab) {
    // Keep the grabbed point under the pointer even when the marker was grabbed off-centre.
    stroke.x -= layer.pivot[0];
    stroke.y -= layer.pivot[1];
  } else {
    snapshot();
    if (moves || (tool() === 'brush' && isEmpty(layer))) movePivot(x, y);
    if (moves) stroke.x = stroke.y = 0;
    else paintTo(x, y);
  }
  moveRing(e);
  if (hint) setHint(null);
  if ($('result').classList.contains('error')) setResult(null);
});
fit.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'touch') {
    hover = e;
    if (tool() === 'slap') movePalm(e);
  }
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
  if (hands.length) return moveHands(e, ...toMask(e));
  if (fingers.has(e.pointerId)) return movePress(e, fingers.get(e.pointerId), ...toMask(e));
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
  if (stroke.moves) {
    if (stroke.pending) { snapshot(); stroke.pending = false; }
    const [x, y] = toMask(e);
    return movePivot(x - stroke.x, y - stroke.y);
  }
  const events = e.getCoalescedEvents?.() ?? [];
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
    if (gesture.shake) {
      // Carry some of the unfinished stroke through release, including a flick between frames.
      shiftX.va = (gesture.tx - shiftX.a) * 16;
      shiftY.va = (gesture.ty - shiftY.a) * 16;
    }
    gesture = null;
    fit.classList.remove('holding');
  }
  if (hands.length) releaseLift(e.pointerId);
  if (fingers.size) releasePress(e.pointerId);
  if (pull?.id === e.pointerId) releasePull(e.type === 'pointerup');
  if (e.pointerId !== stroke?.id) return;
  stroke = null;
  if (isEmpty(layer)) layer.pivot = null;
  else if (playing && layer.params.swingAxis) { gain = 1; restart(); }
  placePivot();
  drawThumb(layer);
  overlayHold = performance.now() + 900;
  if (e.pointerType !== 'mouse' || e.target === $('pivot')) ring.hidden = true;
}
fit.addEventListener('pointerup', endPointer);
fit.addEventListener('pointercancel', endPointer);
fit.addEventListener('lostpointercapture', endPointer);
fit.addEventListener('pointerleave', (e) => {
  if (!stroke) ring.hidden = true;
  if (e.pointerType !== 'touch') { hover = null; palm.setAttribute('hidden', ''); }
});
fit.addEventListener('contextmenu', (e) => e.preventDefault());

let ringTimer;
function placeRing(x, y) {
  const d = (brushRadius() * 2 * base[0] * zoom) / maskSize[0];
  ring.style.width = ring.style.height = `${d}px`;
  ring.style.translate = `${x - d / 2}px ${y - d / 2}px`;
  const weight = brush.hardness / 100;
  ring.style.setProperty('--core', `${coreRatio(weight, brushRadius()) * 100}%`);
  ring.style.setProperty('--weight', tool() === 'eraser' ? 0 : weight);
  ring.style.setProperty('--paint', weight < 0.5
    ? `color-mix(in srgb, #0a6bff, #1ae6b3 ${weight * 200}%)`
    : `color-mix(in srgb, #1ae6b3, #ffa600 ${weight * 200 - 100}%)`);
  ring.hidden = false;
}
function moveRing(e) {
  if (!image || handling() || tool() === 'center' || (e.pointerType === 'touch' && !stroke)) return;
  clearTimeout(ringTimer);
  ring.classList.remove('sample');
  if (stroke?.moves || (!stroke && e.target === $('pivot'))) { ring.hidden = true; return; }
  placeRing(...local(e));
}
/** While a brush slider moves there is no pointer on the picture, so show the brush in the middle. */
function previewBrush(key) {
  if (key === 'pressSize') {
    for (const { spot } of fingers.values()) spot.size = brush.pressSize;
    return;
  }
  if (!image || handling()) return;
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
  if (playing && layer.params.swingAxis) restart();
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
  f: () => setTool('press'),
  s: () => setTool('slap'),
  l: () => setTool('lift'),
  g: () => setTool('shake'),
  n: addLayer,
  '[': () => nudge('size', brush.size <= 15 ? -1 : -5),
  ']': () => nudge('size', brush.size < 15 ? 1 : 5),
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
    if (el.closest('.curve')) return; // its keys work on the point
    if (el.matches('.tools *, .panel *, .zoom *, .layers *') && el.matches('button, [type=radio], [type=checkbox]')) el.blur();
  });
});

/* ---------- preview ---------- */

let last = 0, lastFrame = -1;
let gain = 1; // the loop steps back while the picture is handled, then eases in again

function springBack(seconds) {
  const shaking = gesture?.shake;
  if (!shaking && (gesture?.pointer || !(shiftX.a || shiftY.a || shiftX.va || shiftY.va))) return;
  const x = shiftX.a, y = shiftY.a, n = Math.ceil(seconds * 240);
  const w = shaking ? 85 : 16, damping = shaking ? 1 : 0.75;
  for (let i = 0; i < n; i++) {
    settleAxis(shiftX, shaking ? gesture.tx : 0, w, damping, seconds / n);
    settleAxis(shiftY, shaking ? gesture.ty : 0, w, damping, seconds / n);
  }
  if (!shaking && Math.hypot(shiftX.a, shiftY.a) < 0.3 && Math.hypot(shiftX.va, shiftY.va) < 5) {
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
  for (const l of layers) {
    const { toy, params, hidden } = l, field = previewField(l);
    if (hidden || !field.bounds || !(toy.active || mx || my)) continue;
    const radius = (field.radius * base[0] * zoom) / field.w; // on screen
    toy.step(sec, mx / sec / radius, my / sec / radius, params);
  }
  for (const { mark, spot } of fingers.values()) {
    const diameter = spot.sigma * base[0] * zoom / maskSize[0] * (1 + 0.5 * spot.depth.a);
    mark.style.width = `${Math.max(9, Math.round(diameter))}px`;
  }
  if (hands.length) {
    supports.hidden = false;
    for (const { outer: { spot: p, toy }, icon } of hands) {
      const x = p.x + p.lx + toy.wave[0] * p.radius * p.share;
      const y = p.y + p.ly + toy.wave[1] * p.radius * p.share;
      icon.style.translate = `${panX + shiftX.a + x / maskSize[0] * base[0] * zoom}px ${panY + shiftY.a + y / maskSize[1] * base[1] * zoom}px`;
    }
  }
  const busy = layers.some((l) => l.toy.active) || !knocksRest(contact.live);
  const manual = handling();
  gain = stroke || manual ? 0 : Math.min(1, Math.max(0, gain + (busy ? -sec / 0.12 : sec / 0.7)));
  if (replaying(layer) && gain && gain < 1 && !busy) { gain = 1; clock = 0; }

  // Sample the same motion continuously for the display. Only the encoder steps by whole frames.
  if (playing && !stroke && !manual) clock = (clock + dt / 1000 / seconds()) % 1;
  const handled = busy || (!manual && gain < 1);
  const frame = Math.min(clock * layer.loop.frames, contact.restFrame ?? Infinity);

  const wanted = $('show').checked || stroke || now < overlayHold ? 1 : 0;
  if (overlay !== wanted || needsDraw) $('weightScale').hidden = !wanted || layer.hidden;
  if (overlay !== wanted) {
    const step = dt / (wanted ? 80 : 260);
    overlay = wanted ? Math.min(1, overlay + step) : Math.max(0, overlay - step);
    needsDraw = true;
  }
  const capture = recording && now >= recording.next;
  if (frame === lastFrame && !needsDraw && !handled && !overlay && !capture) return;
  lastFrame = frame;
  needsDraw = busy; // one more frame once it has come to rest
  const eased = gain * gain * (3 - 2 * gain);
  let poses = layers.map((l) => {
    const preset = eased ? poseOf(l, frame, eased) : STILL;
    return l.toy.active ? addPoses(l.toy, preset) : preset;
  });
  const pairs = contact.pairs;
  if (busy && !stroke && pairs.length) {
    const { bodies, live } = contact, moves = bodies.map((l) => moveOf(poses[layers.indexOf(l)], previewField(l).body.span));
    for (let i = 0, n = Math.ceil(sec * 240); i < n; i++) stepKnocks(live, pairs, moves, sec / n);
    poses = layers.map((l, i) => { const k = live[bodies.indexOf(l)]; return k ? addPoses(poses[i], knockPose(k.x.a, k.y.a, k.press)) : poses[i]; });
  } else if (!busy || stroke) contact.live = restKnocks(contact.bodies.length);
  drawSwing(frame, layer.params.links ? eased * rigGain(layer.loop, frame) : eased);
  // WebGL's drawing buffer is only available in this frame, before compositing.
  const marks = {
    amount: capture ? 0 : overlay, time: reduceMotion.matches ? 0 : now / 1400, current: layers.indexOf(layer),
    weights: broad ? layer.field : null,
    tones: layers.map((l) => [1, 3, 5].map((i) => parseInt(TONES[l.tone].slice(i, i + 2), 16) / 255).concat(l.hidden ? 0 : 1 / l.field.radius)),
  };
  renderer.draw(poses, marks);
  if (capture) {
    recordFrame(now);
    if (overlay) renderer.draw(poses, { ...marks, amount: overlay });
  }
  const line = $('trace').lastElementChild;
  const phase = frame >= layer.loop.activeFrames ? 1 : phaseOf(layer, frame);
  line.setAttribute('x1', phase * 200);
  line.setAttribute('x2', phase * 200);
  if (layer.params.curves && $('curveDetails').open) editor.cursor((phase * layer.loop.cycles) % 1);
}

/* ---------- live recording ---------- */

const recordButton = $('record'), timer = recordButton.querySelector('time');
const player = $('recording').querySelector('video');
let recording = null, recordedSeconds = 0, conversion = null;
const liveFormats = document.querySelectorAll('[data-live-format]');
const convertNote = $('convertNote');
$('recording').addEventListener('toggle', (e) => {
  if (e.newState === 'closed') {
    player.pause();
    conversion?.abort();
  }
});

for (const button of liveFormats) button.addEventListener('click', async () => {
  if (conversion) return conversion.abort();
  const format = button.dataset.liveFormat, label = button.textContent;
  const name = $('saveRecording').download.replace(/\.[^.]+$/, `.${format}`);
  player.pause();
  conversion = new AbortController();
  for (const other of liveFormats) other.disabled = other !== button;
  button.textContent = t('cancel');
  convertNote.classList.remove('error');
  const onProgress = (p) => { convertNote.textContent = t('converting', label, Math.round(p * 100)); };
  onProgress(0);
  try {
    const blob = await exportRecording({
      url: player.src, seconds: recordedSeconds, format, fps: fps(), signal: conversion.signal, onProgress,
    });
    conversion.signal.throwIfAborted();
    const href = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href, download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
    convertNote.textContent = '';
  } catch (err) {
    convertNote.classList.toggle('error', !conversion.signal.aborted);
    convertNote.textContent = t(conversion.signal.aborted ? 'cancelled' : 'errConvert');
    if (!conversion.signal.aborted) console.error(err);
  } finally {
    conversion = null;
    button.textContent = label;
    for (const other of liveFormats) other.disabled = false;
  }
});

function refreshRecord() {
  recordButton.classList.toggle('recording', !!recording);
  recordButton.querySelector('span').textContent = t(recording ? 'stop' : 'record');
  recordButton.setAttribute('aria-label', recordButton.querySelector('span').textContent);
  timer.hidden = !recording;
  $('review').hidden = !!recording || !player.src;
}

function stopRecording() {
  if (recording?.recorder.state !== 'recording') return;
  recordButton.disabled = true;
  recording.recorder.stop();
  recording = null;
}

// CSS moves the entire view when shaken. Composite it into the resting picture's frame
// so the recording includes that movement as well as the deformation inside the canvas.
function recordFrame(now) {
  const { ctx, start } = recording, { width, height } = ctx.canvas;
  const x = panX + shiftX.a - settle(0, base[0], fit.clientWidth, pad[3], pad[1]);
  const y = panY + shiftY.a - settle(0, base[1], fit.clientHeight, pad[0], pad[2]);
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(view, x * width / base[0], y * height / base[1], width * zoom, height * zoom);
  const elapsed = Math.max(0, Math.floor((now - start) / 1000));
  if (elapsed !== recording.elapsed) {
    timer.textContent = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
    recording.elapsed = elapsed;
  }
  recording.last = now;
  recording.next = now + 1000 / 30 - 1;
}

recordButton.addEventListener('click', () => {
  if (recording) return stopRecording();
  if (!renderer) return setHint('errGl', true);
  const canvas = document.createElement('canvas'), name = fileName;
  [canvas.width, canvas.height] = outputSize();
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = getComputedStyle(stage).backgroundColor;
  let stream;
  const cleanup = () => stream?.getTracks().forEach((track) => track.stop());
  try {
    const mimeType = ['video/webm', 'video/mp4'].find((type) => globalThis.MediaRecorder?.isTypeSupported(type));
    if (!mimeType || !canvas.captureStream) return setHint('errRecord', true);
    stream = canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType }), chunks = [];
    let failed = false;
    recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
    recorder.onerror = () => { failed = true; };
    const capture = { ctx, recorder, start: performance.now(), next: 0 };
    recorder.onstop = () => {
      cleanup();
      recording = null;
      recordButton.disabled = false;
      if (failed || !chunks.length) {
        refreshRecord();
        return setHint('errRecord', true);
      }
      const type = chunks[0].type || recorder.mimeType;
      recordedSeconds = Math.max(1 / 30, ((capture.last ?? capture.start) - capture.start) / 1000);
      convertNote.textContent = '';
      if (player.src) URL.revokeObjectURL(player.src);
      player.src = $('saveRecording').href = URL.createObjectURL(new Blob(chunks, { type }));
      $('saveRecording').download = `${name}-live.${type.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
      refreshRecord();
      $('recording').showPopover();
    };
    recorder.start(1000);
    recording = capture;
    timer.textContent = '0:00';
    if (!handling()) setTool('hand');
    refreshRecord();
  } catch (err) {
    cleanup();
    console.error(err);
    setHint('errRecord', true);
  }
});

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

$('export').addEventListener('change', (e) => {
  setResult(null);
  if (e.target !== $('seconds') && e.target !== $('fps')) return;
  if (playing && layer.params.swingAxis) restart();
  for (const l of layers) l.stale = true;
  refreshMotion();
});
$('export').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (job) return job.abort();
  if (!renderer) return message('errGl', true);
  // The paint may have changed since the last frame
  syncFields();
  syncMotion();
  const shown = layers.filter((l) => !l.hidden && l.field.bounds);
  if (!shown.length) return message('errEmpty', true);
  const { frames } = layer.loop;
  const poses = Array.from({ length: frames }, (_, i) => shown.map((l) => poseOf(l, i))); // sliders stay usable meanwhile
  const extent = (p) => [...p.wave, p.swell, ...p.pulls.flatMap(({ lx, ly }) => [lx, ly])];
  const first = poses[0].map(extent);
  if (!poses.some((all) => all.some((p, k) => extent(p).some((v, c) => Math.abs(v - first[k][c]) > 0.002)))) return message('errStill', true);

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
  const areas = shown.map((l) => l.field.bounds);
  const bounds = [Math.min, Math.min, Math.max, Math.max].map((pick, i) => pick(...areas.map((b) => b[i])));
  try {
    const blob = await exportClip({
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
    host.querySelector('[type=number]').setAttribute('aria-label', `${t('valueOf', t(host.dataset.key))} ${host.querySelector('.unit').textContent}`);
  }
  sliders.hardness.range.parentElement.title = t('hardnessTip');
  sliders.pressSize.range.parentElement.title = t('pressSizeTip');
  for (const el of document.querySelectorAll('[data-key=spring]')) el.title = t('springTip');
  for (const el of document.querySelectorAll('.slider[data-key=focus]')) el.title = t('focusTip');
  for (const [key, tip] of Object.entries(t('tips'))) sliders[key].range.parentElement.title = tip;
  for (const input of document.querySelectorAll('[name=tool]')) input.parentElement.title = t(input.value);
  refreshRecord();
  $('pivot').title = t('dragCenter');
  $('show').parentElement.title = `${t('showArea')} (M)`;
  for (const o of $('seconds').options) o.textContent = t('sec', o.value);
  if (hint) setHint(hint, $('hint').classList.contains('error'));
  if (pasteNote) $('pasteNote').textContent = t(pasteNote);
  refreshPlay();
  for (const el of document.querySelectorAll('[data-shape]')) el.title = t('shapeOf', t(el.dataset.shape));
  showParams();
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
recordButton.disabled = false;
requestAnimationFrame(tick);
