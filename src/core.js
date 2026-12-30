// Pure logic: mask painting, motion field, wobble physics, animated-WebP muxing. No DOM.

export const MASK_SIZE = 400;
export const MAX_LAYERS = 16;
export const MAX_SECONDS = 5;
export const MAX_FPS = 15;
export const TAU = 2 * Math.PI;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** [min, max, step] */
export const RANGES = {
  power: [0, 100, 1],
  swings: [1, MAX_SECONDS * MAX_FPS / 5, 1],
  hold: [0, MAX_SECONDS - 0.5, 0.05],
  speed: [0.2, 3, 0.05],
  angle: [0, 360, 5],
  focus: [0, 100, 1],
  sway: [0, 100, 1],
  orbit: [0, 100, 1],
  floppy: [0, 100, 1],
  squash: [0, 100, 1],
  swell: [0, 100, 1],
  damping: [0, 100, 1],
  soften: [0, 100, 1],
  inX: [0, 100, 1],
  inY: [0, 100, 1],
  tilt: [0, 100, 1],
  gel: [0, 100, 1],
  bump: [0, 100, 1],
  delay: [0, 100, 1],
};
/** Settings of one pendulum, on the scales Live2D uses for them. */
export const LINK_RANGES = {
  length: [2, 30, 0.5],
  mobility: [0.5, 1, 0.01],
  reaction: [0.5, 2, 0.05],
  settle: [0.3, 3, 0.1],
};
export const MAX_LINKS = 4;

const swing = (swingAxis) => ({ swingAxis, swings: 1, power: 32, floppy: 45, focus: 35 });
const link = (length, mobility, reaction, settle) => ({ length, mobility, reaction, settle });

/** Ready-made curves for the designer: keys [when in the beat 0..1, how far -1..1]. */
export const SHAPES = {
  flat: [[0, 0]],
  smooth: [[0, 0], [0.25, 1], [0.5, 0], [0.75, -1]],
  hop: [[0, 0], [0.08, 0.6], [0.2, 1], [0.32, 0.6], [0.4, 0]],
  snap: [[0, -1], [0.38, -1], [0.5, 1], [0.88, 1]],
};
export const MAX_KEYS = 12;

export const PRESETS = {
  swingX: swing('x'),
  swingY: { ...swing('y'), squash: 25 },
  breathe: { power: 25, speed: 0.35, angle: 90, sway: 20, orbit: 0, floppy: 20, squash: 0, swell: 100, damping: 0, focus: 40 },
  pull:    { power: 55, speed: 0.4, floppy: 60, squash: 40, focus: 40 },
  custom: {
    curves: { x: SHAPES.smooth, y: SHAPES.smooth, tilt: SHAPES.flat, puff: SHAPES.flat },
    speed: 1, hold: 0, inX: 45, inY: 20, tilt: 0, links: [link(9, 0.92, 1, 1.8), link(6, 0.92, 1, 1.5)], power: 35, squash: 35, swell: 0, gel: 40, focus: 28,
  },
};

/* ---------- wobble physics ---------- */

/** One direction of a wobbling body: how far it is out, and how fast it moves. */
export const axis = () => ({ a: 0, va: 0 });

/** Damped spring pulling s.a towards target. w in rad/s. */
export function settleAxis(s, target, w, zeta, dt) {
  s.va += (w * w * (target - s.a) - 2 * zeta * w * s.va) * dt;
  s.a += s.va * dt;
}

/**
 * A pose holds the offset of a layer at WAVE moments: first now, then ever further back.
 * The centre shows the first, places further out a later one, so motion runs outwards
 * through the picture as it does through jelly instead of shifting one stiff patch.
 */
export const WAVE = 5;
export const MAX_LAG = 0.3; // how far the rim trails the centre at floppy 100, in wobbles

/**
 * damping 0 rocks the body steadily; anything above gives it pushes that ring out,
 * the next one arriving before it has come to rest.
 */
export function loopInfo(p, seconds, fps) {
  seconds = clamp(seconds, 1, MAX_SECONDS);
  const frames = Math.round(seconds * clamp(fps, 1, MAX_FPS));
  if (p.swingAxis) {
    const maxSwings = Math.max(1, Math.floor(frames / 5));
    return { frames, seconds, maxSwings, swings: Math.min(p.swings, maxSwings) };
  }
  const hold = Math.min(Math.round(frames * (p.hold ?? 0) / seconds), Math.floor(frames * (seconds - 0.5) / seconds));
  const activeFrames = frames - hold, activeSeconds = seconds * activeFrames / frames;
  const cycles = clamp(Math.round(p.speed * activeSeconds), 1, Math.max(1, Math.floor(activeFrames / 5)));
  if (p.links) return { frames, seconds, activeFrames, activeSeconds, cycles };
  const zeta = p.damping ? 0.02 + 0.0018 * p.damping : 0.15;
  return { frames, seconds, cycles, zeta, hits: p.damping ? Math.max(1, Math.round((cycles * zeta) / 0.3)) : 0 };
}

/**
 * Runs the body under a force that repeats every clip until its motion repeats too,
 * so the last frame runs into the first by construction.
 * Returns [main, sideways] per sample, both peaking at 1.
 */
export function bakeLoop({ frames, seconds, cycles, zeta, hits }, samples = frames * 4) {
  const w = (TAU * cycles) / seconds;
  const force = (u) => {
    u -= Math.floor(u);
    // No two swings of a real thing are equal
    if (!hits) return Math.sin(TAU * cycles * u) + (cycles > 1 ? 0.3 * Math.sin(TAU * (cycles - 1) * u + 1) : 0);
    const k = Math.floor(u * hits), since = (u * hits - k) * (cycles / hits);
    return since < 0.5 ? (k % 2 ? 0.7 : 1) * Math.sin(TAU * since) ** 2 : 0;
  };
  const sub = Math.ceil((240 * seconds) / samples), steps = samples * sub, dt = seconds / steps;
  const warmup = Math.ceil(12 / (zeta * w * seconds));
  const main = axis(), side = axis(), out = new Float32Array(samples * 2);
  // Sideways the body is a little stiffer, so a push traces a loose figure instead of a line
  const sideW = hits ? 1.3 * w : w;
  let peak = 1e-9, sidePeak = 1e-9;
  for (let lap = 0; lap <= warmup; lap++) {
    for (let i = 0; i < steps; i++) {
      if (lap === warmup) {
        peak = Math.max(peak, Math.abs(main.a));
        sidePeak = Math.max(sidePeak, Math.abs(side.a));
        if (i % sub === 0) out.set([main.a, side.a], (i / sub) * 2);
      }
      const u = i / steps;
      settleAxis(main, force(u), w, zeta, dt);
      settleAxis(side, force(u - 0.25 / cycles), sideW, zeta, dt);
    }
  }
  for (let i = 0; i < out.length; i++) out[i] /= i % 2 ? sidePeak : peak;
  return out;
}

// Cubic Bézier with time controls at 1/3 and 2/3 and zero velocity at both ends.
const ease = (t) => t * t * (3 - 2 * t);

/** Ease into and out of the pause independently of each layer's beat offset. */
export function rigGain(loop, frame) {
  if (loop.activeFrames === loop.frames) return 1;
  const ramp = loop.activeFrames / loop.cycles / 4;
  return ease(clamp(Math.min(frame, loop.activeFrames - frame) / ramp, 0, 1));
}

/** Delay and rim lag shift the beat, never shorten it. Keep the return stroke a little smaller. */
export function swingAmount({ power, floppy, delay = 0, swings }, u, ring = 0, count = swings) {
  const beat = u * count - delay / 200 - 0.12 * floppy / 100 * ring;
  const s = Math.sin(TAU * (beat - Math.floor(beat)));
  return s * (0.85 + 0.15 * s) * 0.7 * power / 100;
}

export function poseSwing(p, u, gain = 1, count = p.swings) {
  const wave = new Float32Array(WAVE * 2), vertical = p.swingAxis === 'y';
  for (let j = 0; j < WAVE; j++) {
    const offset = swingAmount(p, u, j / (WAVE - 1), count);
    wave[2 * j + Number(vertical)] = (vertical ? -gain : gain) * offset;
  }
  return addPoses({ wave, ...trailing(wave, p.squash ?? 0) });
}

/** Baked motion at u (0..1 through the clip) as a pose: wave [x,y] * WAVE in radii, swell and squash. */
export function poseAt(p, table, u, cycles, gain = 1) {
  const n = table.length / 2;
  const read = (at, c) => {
    at = (at - Math.floor(at)) * n;
    const i = Math.floor(at), f = at - i;
    return table[(i % n) * 2 + c] * (1 - f) + table[((i + 1) % n) * 2 + c] * f;
  };
  const k = (gain * 0.7 * p.power) / 100, rad = (p.angle * Math.PI) / 180;
  const dx = Math.cos(rad), dy = -Math.sin(rad); // 90 degrees is up
  const lag = (MAX_LAG * p.floppy) / 100 / cycles / (WAVE - 1);
  const wave = new Float32Array(WAVE * 2);
  for (let j = 0; j < WAVE; j++) {
    const a = (read(u - j * lag, 0) * k * p.sway) / 100, c = (read(u - j * lag, 1) * k * p.orbit) / 100;
    wave[j * 2] = dx * a - dy * c;
    wave[j * 2 + 1] = dy * a + dx * c;
  }
  return addPoses({ wave, swell: (1.6 * k * p.swell * read(u, 0)) / 100, ...trailing(wave, p.squash) });
}
/** Shape of a layer without pendulums: it rolls and stretches a little after it moved. */
export const trailing = (wave, squash) => ({ roll: wave[WAVE - 1], stretch: (wave[WAVE] * squash) / 100 });

/* ---------- pendulum rig ---------- */

// Every layer is a soft weight strapped to a body: held along its top, heaviest at the bottom.
// The pendulums carry it; one more pair of springs is its mass, which arrives late, rolls it
// over (x) and pulls it long or piles up in it (y). Its surface always stays smooth.
// gel is how firm it is: 0 is soft and sways on and on, 100 springs back and is done.

/** Scales a move down to stay within cap: hardly at all while it is small. */
const limit = (x, y, cap, sharp = 3) => (1 + (Math.hypot(x, y) / cap) ** sharp) ** (-1 / sharp);
const REACH = 0.48; // nothing moves further than this many radii, or the picture folds
const STRETCH = 0.2; // nor does the rim get further than this from the centre
const TOGETHER = 0.6; // leave room for overlapping layers at maximum strength
const TIGHT = 1.5; // the strap gives this much less downwards than the weight can fly up
const ARC = 0.4; // hanging, it rises a little wherever it swings to
const SWOLLEN = 0.85; // how much of the room being blown up takes, see addPoses()
const BRIM = 2.5; // and being wide while pushed aside, which bends the upper corner most

const isSmooth = (keys) => keys.length === SHAPES.smooth.length &&
  keys.every(([at, v], i) => at === SHAPES.smooth[i][0] && v === SHAPES.smooth[i][1]);

/** Value of a closed curve through keys [t, v] at t (0..1). Never swings past its keys. */
export function curveAt(keys, t) {
  const n = keys.length;
  if (n === 1) return keys[0][1];
  t -= Math.floor(t);
  // Smooth is a sine, including after saving and reloading. Piecewise cubic acceleration
  // jumps at the zero crossings would excite extra swings in the pendulum chain.
  if (isSmooth(keys)) return Math.sin(TAU * t);
  const key = (i) => { const turns = Math.floor(i / n), [at, v] = keys[i - turns * n]; return [at + turns, v]; };
  let i = keys.findIndex(([at]) => at > t) - 1;
  if (i === -2) i = n - 1; // past the last key
  const slope = (a, b) => (b[1] - a[1]) / (b[0] - a[0]);
  const tangent = (k) => {
    const s = slope(key(k - 1), key(k)), z = slope(key(k), key(k + 1));
    return s * z <= 0 ? 0 : (2 * s * z) / (s + z);
  };
  const [t0, v0] = key(i), [t1, v1] = key(i + 1), d = t1 - t0, f = (t - t0) / d, g = 1 - f;
  return v0 * (1 + 2 * f) * g * g + v1 * (1 + 2 * g) * f * f + d * f * g * (tangent(i) * g - tangent(i + 1) * f);
}

/** Body offset in radii, tilt and swell at u (0..1 through the clip). */
function bodyAt({ inX, inY, tilt, curves }, { cycles }, u) {
  const t = u * cycles;
  return [0.006 * curveAt(curves.x, t) * inX, -0.005 * curveAt(curves.y, t) * inY,
    0.003 * curveAt(curves.tilt, t) * tilt, curveAt(curves.puff, t)];
}

const mix = (a, b, f) => a + (b - a) * f;
/** Turns settings into what the simulation runs on. Swings faster than maxHz would flicker in the export. */
export function tuneLinks(links, gel = 40, maxHz = 3) {
  const g = gel / 100, tuned = links.map((l) => tuneLink(l, g, maxHz)), { w, zeta } = tuned.at(-1);
  return {
    links: tuned,
    mass: { w: w * mix(1.05, 1.7, g), zeta: zeta * mix(0.5, 1.2, g) },
  };
}
const tuneLink = ({ length, mobility, reaction, settle }, g, maxHz) => {
  const own = (TAU * 4.2) / Math.sqrt(length), w = Math.min(TAU * maxHz, own * reaction);
  // A quicker reaction gets a harder kick, so it changes the speed of a swing and not its size
  return { w, zeta: settle * (0.1 + 0.4 * (1 - mobility)) * mix(0.8, 1.3, g), kick: ((mobility - 0.4) / 0.5) * (w / own) };
};
/** One pair of springs per pendulum, then the mass. */
export const restLinks = (n) => Array.from({ length: n + 1 }, () => [axis(), axis()]);
/** The strap: pulled down it soon gets tight, thrown up it goes slack and only gravity brings the weight back. */
const tension = (down) => (down > 0 ? 1 + 1.2 * down : 1 / (1 - 1.2 * down));

/**
 * Moves a chain of pendulums on by dt. Each hangs on the one before it, which it does not pull back;
 * dvx, dvy: change of the body's velocity, which they resist. lean: where they hang when it tips over.
 */
export function stepLinks(state, { links: tuned, mass }, dvx, dvy, lean, dt) {
  let x = 0, y = 0;
  for (let i = 0; i < tuned.length; i++) {
    const [sx, sy] = state[i], { w, zeta, kick } = tuned[i];
    sx.va -= dvx * kick;
    sy.va -= dvy * kick;
    settleAxis(sx, x + lean / tuned.length, w, zeta, dt);
    settleAxis(sy, y, w * Math.sqrt(tension(sy.a - y)), zeta, dt);
    // Bounded, or pendulums of equal length rock each other up without end
    const k = limit(sx.a, sy.a, 1);
    x = sx.a * k;
    y = sy.a * k;
  }
  const [roll, pile] = state[tuned.length];
  settleAxis(roll, x, mass.w, mass.zeta, dt);
  settleAxis(pile, y, 1.2 * mass.w, mass.zeta, dt);
}

/**
 * Adds up what moves a layer. Moving, rolling, stretching and being pressed are each fine, but all of them
 * at their furthest would fold the picture, so the sum gives way.
 * press: flattened along one direction and as much wider across it, as (cos, sin) of twice its angle.
 */
export function addPoses(...poses) {
  const wave = new Float32Array(WAVE * 2), press = [0, 0];
  let swell = 0, roll = 0, stretch = 0, coupling = 1;
  for (const p of poses) {
    coupling = Math.min(coupling, p.coupling ?? 1);
    for (let i = 0; i < wave.length; i++) wave[i] += p.wave[i];
    swell += p.swell ?? 0;
    roll += p.roll ?? 0;
    stretch += p.stretch ?? 0;
    for (const c of [0, 1]) press[c] += p.press?.[c] ?? 0;
  }
  const all = Math.max(Math.hypot(wave[0], wave[1]), Math.hypot(wave[WAVE * 2 - 2], wave[WAVE * 2 - 1]))
    + 0.35 * Math.abs(roll) + Math.abs(stretch) + BRIM * Math.max(0, -stretch) * Math.abs(wave[0]) + SWOLLEN * Math.abs(swell) + 1.5 * Math.hypot(...press);
  const k = limit(all, 0, TOGETHER, 8);
  return {
    wave: wave.map((v) => v * k), swell: swell * k, roll: roll * k, stretch: stretch * k, coupling,
    press: press.map((v) => v * k), pulls: poses.flatMap((p) => p.pulls ?? []),
  };
}

/** Pose of a rig. at(i, c): offset of pendulum i, after the last the mass; the first moves the rim, the last the centre. */
export function rigPose(at, count, { power, squash, swell = 0, inX, inY, tilt }, puff = 0) {
  const wave = new Float32Array(WAVE * 2);
  // Fade out incidental cross-axis motion near zero. Hand-driven poses have no sliders.
  const coupling = inX === undefined ? 1 : ease(Math.min(1, Math.max(inX, tilt) / 20, Math.max(inY, tilt) / 20));
  for (let j = 0; j < WAVE; j++) {
    const far = j / (WAVE - 1), s = (1 - far) * (count - 1), i = Math.min(Math.floor(s), Math.max(0, count - 2)), f = s - i;
    const mix = (c) => at(i, c) + (f && (at(i + 1, c) - at(i, c)) * f);
    const x = (mix(0) * power) / 100, y = (mix(1) * power) / 100, k = limit(x, y * (1 + squash / 220) * (y > 0 ? TIGHT : 1), REACH); // squashing folds sooner
    if (!j) { wave[0] = x * k; wave[1] = y * k - coupling * ARC * (x * k) ** 2; continue; }
    const dx = x * k - wave[0], dy = y * k - wave[1], near = limit(dx, dy, STRETCH * far);
    wave[j * 2] = wave[0] + dx * near;
    wave[j * 2 + 1] = wave[1] + dy * near;
  }
  let roll = (at(count, 0) * power) / 100, stretch = (at(count, 1) * power) / 100;
  roll *= limit(roll, 0, REACH);
  stretch *= (limit(stretch * (stretch > 0 ? TIGHT : 1), 0, REACH) * squash) / 100;
  return addPoses({ wave, swell: (0.45 * puff * swell * power) / 1e4, roll, stretch, coupling });
}

/**
 * Runs the pendulums under a body that repeats its motion every clip until theirs repeats too.
 * Per sample: body x, y, tilt, puff, then x, y of each pendulum and the mass, all relative to the body.
 */
export function bakeRig(p, loop, samples = loop.activeFrames * 4) {
  const { activeFrames: frames, activeSeconds: seconds } = loop, tuned = tuneLinks(p.links, p.gel, frames / seconds / 5), state = restLinks(p.links.length);
  const sub = Math.ceil((240 * seconds) / samples), steps = samples * sub, dt = seconds / steps;
  const body = Array.from({ length: steps }, (_, i) => bodyAt(p, loop, i / steps));
  const slowest = Math.min(...[...tuned.links, tuned.mass].map(({ w, zeta }) => w * zeta));
  const warmup = Math.ceil(24 / (slowest * seconds));
  const width = rigWidth(p.links.length), out = new Float32Array(samples * width);
  for (let lap = 0; lap <= warmup + 1; lap++) {
    for (let i = 0; i < steps; i++) {
      const here = body[i], next = body[(i + 1) % steps], past = body[(i + steps - 1) % steps];
      if (lap >= warmup && i % sub === 0) {
        // One round fades into the next, so the ends meet even where a slack strap never quite repeats itself
        const at = (i / sub) * width, share = lap === warmup ? i / steps : 1 - i / steps;
        [...here, ...state.flatMap(([x, y]) => [x.a, y.a])].forEach((v, c) => { out[at + c] += v * share; });
      }
      stepLinks(state, tuned, (next[0] - 2 * here[0] + past[0]) / dt, (next[1] - 2 * here[1] + past[1]) / dt, here[2], dt);
    }
  }
  // Smooth inputs can resonate until the pose limit clips both peaks. Scale over
  // the whole cycle instead. Keep the sharp peaks of hand-keyed impulses intact.
  for (const [axis, keys] of [p.curves.x, p.curves.y].entries()) {
    if (!isSmooth(keys)) continue;
    for (let c = 4 + axis; c < width; c += 2) {
      let energy = 0;
      for (let i = c; i < out.length; i += width) energy += out[i] * out[i];
      const scale = limit(Math.sqrt(2 * energy / samples), 0, 0.65, 4);
      for (let i = c; i < out.length; i += width) out[i] *= scale;
    }
  }
  const rig = { data: out, cycles: loop.cycles };
  if (p.inY && !p.inX && !p.tilt && !p.swell && isSmooth(p.curves.y)) {
    // Keep each ring's amplitude and lag at the requested frequency. Higher harmonics
    // from the strap and squash can otherwise reverse the rim halfway through a beat.
    const sin = new Float64Array(WAVE + 1), cos = new Float64Array(WAVE + 1);
    for (let i = 0; i < samples; i++) {
      const phase = TAU * loop.cycles * i / samples;
      const s = 2 * Math.sin(phase) / samples, c = 2 * Math.cos(phase) / samples;
      const pose = rigPose((j, axis) => out[i * width + 4 + j * 2 + axis], p.links.length, p);
      for (let j = 0; j <= WAVE; j++) {
        const value = j === WAVE ? pose.stretch : pose.wave[2 * j + 1];
        sin[j] += s * value;
        cos[j] += c * value;
      }
    }
    rig.vertical = { sin, cos };
  }
  return rig;
}

const rigWidth = (count) => 4 + 2 * (count + 1);
/** One moment of a baked rig, laid out as bakeRig() says; u is 0..1 through the clip. */
export function rigAt({ data: table }, count, u) {
  const width = rigWidth(count), n = table.length / width, at = (u - Math.floor(u)) * n, i = Math.floor(at) % n, f = at - Math.floor(at);
  return Array.from({ length: width }, (_, c) => table[i * width + c] * (1 - f) + table[((i + 1) % n) * width + c] * f);
}

export function poseRig(p, table, u, gain = 1) {
  if (table.vertical) {
    const { sin, cos } = table.vertical, phase = TAU * table.cycles * u;
    const s = Math.sin(phase) * gain, c = Math.cos(phase) * gain;
    const pose = addPoses();
    for (let j = 0; j < WAVE; j++) pose.wave[2 * j + 1] = sin[j] * s + cos[j] * c;
    pose.stretch = sin[WAVE] * s + cos[WAVE] * c;
    pose.coupling = 0;
    return pose;
  }
  const now = rigAt(table, p.links.length, u);
  return rigPose((i, c) => now[4 + i * 2 + c], p.links.length, { ...p, power: p.power * gain }, now[3]);
}

/** Whole-unit frame durations whose sum never drifts from i/fps (GIF can only store 1/100 s). */
export function frameDelays(frames, fps, unitsPerSecond) {
  const at = (i) => Math.round((i * unitsPerSecond) / fps);
  return Array.from({ length: frames }, (_, i) => at(i + 1) - at(i));
}

/**
 * Paint a capsule from (x0,y0) to (x1,y1). hardness 0..1 is both the peak weight
 * (how far the area moves) and how wide the solid core is. Erasing ignores it and
 * wipes the whole brush circle; the field below softens the cut.
 */
export function stamp(mask, w, h, x0, y0, x1, y1, r, hardness, erase) {
  const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy;
  const core = coreRatio(hardness, r);
  const xa = Math.max(0, Math.floor(Math.min(x0, x1) - r)), xb = Math.min(w - 1, Math.ceil(Math.max(x0, x1) + r));
  const ya = Math.max(0, Math.floor(Math.min(y0, y1) - r)), yb = Math.min(h - 1, Math.ceil(Math.max(y0, y1) + r));
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const px = x + 0.5 - x0, py = y + 0.5 - y0;
      const k = len2 ? clamp((px * dx + py * dy) / len2, 0, 1) : 0;
      const t = Math.hypot(px - k * dx, py - k * dy) / r;
      if (t >= 1) continue;
      const i = y * w + x;
      if (erase) { mask[i] = 0; continue; }
      const s = t <= core ? 1 : (1 - t) / (1 - core);
      mask[i] = Math.max(mask[i], Math.round(255 * hardness * s * s * (3 - 2 * s)));
    }
  }
}

const STEEPEST = 1.4; // how much further than the next texel one may move, in texels per radius of motion
// Even a fine tap between four texels reaches a texel centre at full weight.
export const coreRatio = (hardness, radius) => Math.max(0.25 + 0.6 * hardness, Math.SQRT1_2 / radius);

export const RAYS = 64; // directions in which a layer's outline is measured

// Layers are worked out one after the other, so they share the memory for it
let scratch = null;
function shared(n) {
  if (scratch?.seen.length !== n) {
    const floats = () => new Float32Array(n);
    scratch = { seen: new Uint8Array(n), queue: new Int32Array(n), a: floats(), b: floats(), depth: floats(), dome: floats(), away: floats(), turn: floats() };
  }
  return scratch;
}

/**
 * Turns one layer's painted mask into what the shader needs, 4 floats per texel:
 *   A, A*qx, A*qy, paint
 * A is how far the spot moves per radius of motion, in texels: most at the centre, nothing at
 * the rim. q is the offset from that centre in radii, premultiplied so bilinear sampling
 * stays correct at the rim. paint is the mask itself, 0..1, for showing it.
 * The centre is the layer's own; painted islands away from it wobble around their own middle.
 */
export function createField(w, h) {
  const n = w * h;
  const data = new Float32Array(n * 4);
  // Same texture layout, but a hand drives the whole painted mass, not the preset's focal point.
  const live = { w, h, data: new Float32Array(n * 4), radius: 1, bounds: null, body: null };
  const { seen, queue, a, b, depth, dome, away, turn } = shared(n);

  // Chamfer distance from every painted texel to the nearest unpainted one
  function measureDepth(mask) {
    for (let i = 0; i < n; i++) depth[i] = mask[i] ? 1e6 : 0;
    const sweep = (start, end, step) => {
      for (let i = start; i !== end; i += step) {
        if (!depth[i]) continue;
        const x = i % w, up = i - step * w, inRow = up >= 0 && up < n;
        const back = step > 0 ? x > 0 : x < w - 1, ahead = step > 0 ? x < w - 1 : x > 0;
        let d = depth[i];
        if (back) d = Math.min(d, depth[i - step] + 1);
        if (inRow) {
          d = Math.min(d, depth[up] + 1);
          if (back) d = Math.min(d, depth[up - step] + 1.414);
          if (ahead) d = Math.min(d, depth[up + step] + 1.414);
        }
        depth[i] = d;
      }
    };
    sweep(0, n, 1);
    sweep(n - 1, -1, -1);
  }

  // One box pass along rows, writing transposed: calling it twice blurs both axes.
  function boxT(src, dst, cols, rows, r) {
    const inv = 1 / (2 * r + 1);
    for (let y = 0; y < rows; y++) {
      const o = y * cols;
      let sum = src[o] * r;
      for (let x = 0; x <= r; x++) sum += src[o + Math.min(x, cols - 1)];
      for (let x = 0; x < cols; x++) {
        dst[x * rows + y] = sum * inv;
        sum += src[o + Math.min(x + r + 1, cols - 1)] - src[o + Math.max(x - r, 0)];
      }
    }
  }

  const ray = new Float32Array(RAYS), reach = new Float32Array(RAYS);

  /** Measure each ray separately so a long stroke can carry motion all the way along its length. */
  function raiseDome({ from, to, cx, cy, deepest, radius, edge }, focus) {
    const power = 2 * focus;
    ray.fill(0);
    for (let k = from; k < to; k++) {
      const i = queue[k], x = i % w, dx = x + 0.5 - cx, dy = (i - x) / w + 0.5 - cy;
      const at = away[i] = Math.sqrt(dx * dx + dy * dy); // Math.hypot is many times slower
      const r = Math.floor(turn[i] = (Math.atan2(dy, dx) / TAU + 1) * RAYS) % RAYS;
      if (at + 0.7 > ray[r]) ray[r] = at + 0.7;
    }
    for (let r = 0; r < RAYS; r++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) sum += ray[(r + k + RAYS) % RAYS];
      reach[r] = Math.max(1, ray[r], sum / 5);
    }
    for (let k = from; k < to; k++) {
      const i = queue[k], at = turn[i] - 0.5, r = Math.floor(at), f = at - r;
      const far = reach[r % RAYS] * (1 - f) + reach[(r + 1) % RAYS] * f;
      const t = Math.min(1, away[i] / far);
      const local = away[i] / Math.min(far, deepest);
      const tight = ease(1 - t) ** power / (1 + (0.55 + 0.45 * power) * local * local);
      // Firm paint carries motion along the stroke. Ease out the extra reach
      // across its width so the painted rim need not absorb the entire stretch.
      const broad = 1 - 0.25 * t * t;
      // Near an edge, don't let the deepest part of the paint pull the peak back to the middle.
      const spread = a[i] * (1 - focus) * ease(depth[i] / deepest) * (1 - edge);
      dome[i] = (tight + spread * (broad - tight)) / (1 + edge * (away[i] / radius) ** 2);
    }
  }

  return {
    w, h, data, live,
    /** Effective radius of the biggest island. */
    radius: 1,
    /** Texel bounds [x0,y0,x1,y1) of everything that moves, or null when nothing is painted. */
    bounds: null,
    /** The island around the centre, as others bump into it: x, y, how far it moves per radius of motion, and its outline per ray. */
    body: null,
    /** focus 0 gives a broad peak, 100 a narrow one. pivot: [x, y] in texels. */
    update(mask, { soften, focus }, pivot) {
      for (let i = 0; i < n; i++) a[i] = mask[i] / 255;
      const r = Math.round((soften / 100) * 0.03 * Math.max(w, h));
      if (r) for (let pass = 0; pass < 3; pass++) { boxT(a, b, w, h, r); boxT(b, a, h, w, r); }
      measureDepth(mask);
      seen.fill(0);
      dome.fill(0);

      const islands = [];
      let tail = 0;
      for (let start = 0; start < n; start++) {
        if (seen[start] || !mask[start]) continue;
        const from = tail;
        let deepest = 0, near = Infinity, clearance = Infinity, peak = 0, sx = 0, sy = 0;
        const visit = (i) => { if (!seen[i] && mask[i]) { seen[i] = 1; queue[tail++] = i; } };
        visit(start);
        for (let head = from; head < tail; head++) {
          const i = queue[head], x = i % w, y = (i - x) / w;
          deepest = Math.max(deepest, depth[i]);
          peak = Math.max(peak, mask[i] / 255);
          sx += x + 0.5; sy += y + 0.5;
          if (pivot) {
            const d = (x + 0.5 - pivot[0]) ** 2 + (y + 0.5 - pivot[1]) ** 2;
            if (d < near) { near = d; clearance = depth[i]; }
          }
          if (x > 0) visit(i - 1);
          if (x < w - 1) visit(i + 1);
          if (i >= w) visit(i - w);
          if (i < n - w) visit(i + w);
        }
        const count = tail - from;
        // Narrow shapes move less far than wide ones, or the picture beside them would fold over.
        const radius = Math.max(1, Math.min(Math.sqrt(count / Math.PI), 1.1 * deepest));
        islands.push({ from, to: tail, deepest, near, clearance, peak, radius, edge: 0, cx: sx / count, cy: sy / count });
      }
      const own = islands.length ? islands.reduce((p, q) => ((pivot ? q.near < p.near : q.to - q.from > p.to - p.from) ? q : p)) : null;
      const mass = own && { y: own.cy, radius: own.radius };
      if (own && pivot) {
        [own.cx, own.cy] = pivot;
        // Fit the peak to the room on the short side. At the very rim leave a small
        // moving patch just inside it; the slope limit below still protects the cut.
        // A filled mask has no unpainted texels, but still has a short side at the image border.
        const border = Math.min(own.cx, w - own.cx, own.cy, h - own.cy);
        const room = Math.min(own.clearance, border + 0.5) * 1.2 / own.radius;
        own.edge = 1 - ease(Math.min(room, 1));
        own.radius *= clamp(room, 0.25, 1);
      }
      this.body = own && { x: own.cx, y: own.cy, span: 1, outline: null };
      for (const island of islands) {
        raiseDome(island, focus / 100);
        if (island === own) this.body.outline = reach.slice();
      }
      boxT(dome, b, w, h, 2);
      boxT(b, dome, h, w, 2);

      live.body = this.body;
      // Even at full focus, most of the filling travels with the whole stroke.
      const carry = mix(0.78, 0.60, focus / 100);
      data.fill(0);
      live.data.fill(0);
      this.radius = live.radius = 1;
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      for (const island of islands) {
        const { from, to, deepest, peak, cx, cy, radius: R } = island;
        // Fade out inside the painted shape, never beyond it: erased texels stay at exactly 0
        const fade = Math.min(2 * r, deepest, island === own ? island.clearance : Infinity);
        const size = island === own ? mass.radius : R;
        const my = island === own ? mass.y : cy;
        live.radius = Math.max(live.radius, size);
        let most = 1e-6, firmest = 1e-6;
        for (let k = from; k < to; k++) {
          const i = queue[k], s = fade ? Math.min(1, depth[i] / fade) : 1;
          firmest = Math.max(firmest, a[i]);
          b[i] = a[i] * ease(s) * dome[i];
          most = Math.max(most, b[i]);
        }
        this.radius = Math.max(this.radius, R);
        const span = R * peak;
        if (island === own) this.body.span = span;
        for (let k = from; k < to; k++) {
          const i = queue[k], x = i % w, y = (i - x) / w;
          const full = (b[i] * span) / most, rim = STEEPEST * depth[i];
          // Keep the concentrated peak at full strength until the rim actually limits it.
          const A = full * limit(full, 0, rim, 12);
          data[i * 4] = A;
          data[i * 4 + 1] = (A * (x + 0.5 - cx)) / R;
          data[i * 4 + 2] = (A * (y + 0.5 - cy)) / R;
          // The seam stays at the top of the paint, but waves and roll start at
          // the edited pivot. Compress long distances so far paint still follows.
          const height = (y + 0.5 - my) / size;
          const dx = (x + 0.5 - cx) / size, dy = (y + 0.5 - cy) / size;
          // The edited peak steers the motion; brush strength carries the rest.
          const carried = a[i] * span / firmest;
          const filling = carried * limit(carried, 0, rim, 4) * (1 - 0.45 * ease(clamp(-height, 0, 1)));
          const B = mix(A, filling, carry);
          // Limit the extra transverse attenuation and delay on long strokes.
          const reach = B / Math.sqrt(1 + 1.7 * (dx * dx + dy * dy));
          live.data[i * 4] = B;
          live.data[i * 4 + 1] = reach * dx;
          live.data[i * 4 + 2] = reach * dy;
          data[i * 4 + 3] = live.data[i * 4 + 3] = mask[i] / 255;
          x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1);
          y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
        }
      }
      this.bounds = live.bounds = islands.length ? [x0, y0, x1, y1] : null;
    },
  };
}

/** Output size with the long edge limited (never upscaled), even on both axes for VP9. */
export function fitSize(w, h, longEdge) {
  const k = Math.min(1, longEdge / Math.max(w, h));
  const even = (v) => Math.max(2, Math.round((v * k) / 2) * 2);
  return [even(w), even(h)];
}

const fourCC = (u8, o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);

/** Image chunks (ALPH / VP8 / VP8L) of a still WebP, headers included. */
function imageChunks(u8) {
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  for (let o = 12; o + 8 <= u8.length;) {
    const id = fourCC(u8, o), size = view.getUint32(o + 4, true), end = o + 8 + size + (size & 1);
    if (id === 'ALPH' || id === 'VP8 ' || id === 'VP8L') out.push(u8.subarray(o, end));
    o = end;
  }
  if (!out.length) throw new Error('not a WebP image');
  return out;
}

/** frames: [{ data: Uint8Array (still WebP), x, y, w, h, duration ms }], x and y even. */
export function muxWebP(width, height, frames, alpha) {
  const chunk = (id, size) => {
    const c = new Uint8Array(8 + size);
    for (let i = 0; i < 4; i++) c[i] = id.charCodeAt(i);
    new DataView(c.buffer).setUint32(4, size, true);
    return c;
  };
  const u24 = (c, o, v) => { c[o] = v; c[o + 1] = v >> 8; c[o + 2] = v >> 16; };

  const vp8x = chunk('VP8X', 10);
  vp8x[8] = 0x02 | (alpha ? 0x10 : 0);
  u24(vp8x, 12, width - 1);
  u24(vp8x, 15, height - 1);
  const parts = [vp8x, chunk('ANIM', 6)]; // transparent background; repeat indefinitely

  for (const f of frames) {
    const imgs = imageChunks(f.data);
    const payload = 16 + imgs.reduce((s, c) => s + c.length, 0);
    const head = chunk('ANMF', 16);
    new DataView(head.buffer).setUint32(4, payload, true);
    u24(head, 8, f.x / 2);
    u24(head, 11, f.y / 2);
    u24(head, 14, f.w - 1);
    u24(head, 17, f.h - 1);
    u24(head, 20, f.duration);
    head[23] = 0x02; // overwrite instead of blending
    parts.push(head, ...imgs);
  }
  const body = parts.reduce((s, c) => s + c.length, 4);
  const riff = chunk('RIFF', 4);
  new DataView(riff.buffer).setUint32(4, body, true);
  riff.set([0x57, 0x45, 0x42, 0x50], 8);
  return new Blob([riff, ...parts], { type: 'image/webp' });
}
