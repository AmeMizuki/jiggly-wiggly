// Pure logic: mask painting, motion field, wobble physics, animated-WebP muxing. No DOM.

export const MASK_SIZE = 400;
export const MAX_LAYERS = 6;
export const MAX_SECONDS = 5;
export const MAX_FPS = 15;
export const TAU = 2 * Math.PI;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** [min, max, step] */
export const RANGES = {
  power: [0, 100, 1],
  speed: [0.2, 3, 0.1],
  angle: [0, 360, 5],
  focus: [0, 100, 1],
  sway: [0, 100, 1],
  orbit: [0, 100, 1],
  floppy: [0, 100, 1],
  squash: [0, 100, 1],
  swell: [0, 100, 1],
  damping: [0, 100, 1],
  soften: [0, 100, 1],
};

const preset = (power, speed, angle, sway, orbit, floppy, squash, swell, damping, focus) =>
  ({ power, speed, angle, sway, orbit, floppy, squash, swell, damping, focus });

export const PRESETS = {
  jelly:   preset(70, 2.0, 0, 90, 50, 75, 60, 0, 8, 40),
  bounce:  preset(66, 2.0, 90, 100, 0, 20, 30, 0, 30, 50),
  swing:   preset(65, 0.8, 0, 100, 0, 70, 25, 0, 0, 35),
  breathe: preset(55, 0.35, 90, 20, 0, 20, 0, 100, 0, 40),
  pull:    preset(50, 0.4, 0, 0, 0, 60, 40, 0, 0, 40), // replays a pull, see bakePull(); only floppy, squash and focus count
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
  const cycles = clamp(Math.round(p.speed * seconds), 1, Math.max(1, Math.floor(frames / 5)));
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
  return { wave, swell: (1.6 * k * p.swell * read(u, 0)) / 100, squash: p.squash / 100 };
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
  const core = coreRatio(hardness);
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

export const coreRatio = (hardness) => 0.25 + 0.6 * hardness;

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
  const seen = new Uint8Array(n), queue = new Int32Array(n);
  const a = new Float32Array(n), b = new Float32Array(n), depth = new Float32Array(n), dome = new Float32Array(n);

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

  const away = new Float32Array(n), turn = new Float32Array(n);
  const RAYS = 64, ray = new Float32Array(RAYS), reach = new Float32Array(RAYS);

  /** Falls from 1 at the centre to 0 at the rim, whatever the outline: every ray is measured on its own. */
  function raiseDome({ from, to, cx, cy }, power) {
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
      const c = Math.max(0, 1 - away[i] / far);
      dome[i] = (c * c * (3 - 2 * c)) ** power;
    }
  }

  return {
    w, h, data,
    /** Effective radius of the biggest island. */
    radius: 1,
    /** Texel bounds [x0,y0,x1,y1) of everything that moves, or null when nothing is painted. */
    bounds: null,
    /** focus 0 moves the whole area alike, 100 little but the centre. pivot: [x, y] in texels. */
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
        let deepest = 0, near = Infinity, peak = 0, sx = 0, sy = 0;
        const visit = (i) => { if (!seen[i] && mask[i]) { seen[i] = 1; queue[tail++] = i; } };
        visit(start);
        for (let head = from; head < tail; head++) {
          const i = queue[head], x = i % w, y = (i - x) / w;
          deepest = Math.max(deepest, depth[i]);
          peak = Math.max(peak, mask[i] / 255);
          sx += x + 0.5; sy += y + 0.5;
          if (pivot) near = Math.min(near, (x + 0.5 - pivot[0]) ** 2 + (y + 0.5 - pivot[1]) ** 2);
          if (x > 0) visit(i - 1);
          if (x < w - 1) visit(i + 1);
          if (i >= w) visit(i - w);
          if (i < n - w) visit(i + w);
        }
        const count = tail - from;
        islands.push({ from, to: tail, deepest, near, peak, cx: sx / count, cy: sy / count });
      }
      if (pivot && islands.length) {
        const own = islands.reduce((p, q) => (q.near < p.near ? q : p));
        [own.cx, own.cy] = pivot;
      }
      for (const island of islands) raiseDome(island, focus / 50);
      boxT(dome, b, w, h, 2);
      boxT(b, dome, h, w, 2);

      data.fill(0);
      for (let i = 0; i < n; i++) data[i * 4 + 3] = mask[i] / 255;
      this.radius = 1;
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      for (const { from, to, deepest, peak, cx, cy } of islands) {
        // Fade out inside the painted shape, never beyond it: erased texels stay at exactly 0
        const fade = Math.min(2 * r, deepest);
        let most = 1e-6;
        for (let k = from; k < to; k++) {
          const i = queue[k], s = fade ? Math.min(1, depth[i] / fade) : 1;
          a[i] *= s * s * (3 - 2 * s) * dome[i];
          most = Math.max(most, a[i]);
        }
        // Narrow shapes move less far than wide ones, or the picture beside them would fold over
        const R = Math.max(1, Math.min(Math.sqrt((to - from) / Math.PI), 1.1 * deepest));
        this.radius = Math.max(this.radius, R);
        for (let k = from; k < to; k++) {
          const i = queue[k], x = i % w, y = (i - x) / w, A = (a[i] * R * peak) / most;
          data[i * 4] = A;
          data[i * 4 + 1] = (A * (x + 0.5 - cx)) / R;
          data[i * 4 + 2] = (A * (y + 0.5 - cy)) / R;
          x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1);
          y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
        }
      }
      // Strong settings throw things a little past the rim
      const spill = Math.ceil(0.35 * this.radius);
      this.bounds = islands.length ? [Math.max(0, x0 - spill), Math.max(0, y0 - spill), Math.min(w, x1 + spill), Math.min(h, y1 + spill)] : null;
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
  const parts = [vp8x, chunk('ANIM', 6)]; // zeroed: transparent background, loop forever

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
