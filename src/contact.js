// Layers lying side by side knock into each other: they press flat, bounce apart and wobble on. No DOM.
import { RAYS, TAU, WAVE, axis, settleAxis } from './core.js';

const HARD = (TAU * 4.5) ** 2; // stiffness of two bags pressed together
const BACK = TAU * 2, RING = 0.15; // how a knocked bag swings back: speed and damping
const TOUCH = 0.85; // paint usually reaches a little past what is painted
const FLATTEST = 0.17;

/**
 * Who can touch whom. bodies: [{ field, bump }]. n points from i to j, gap is what is between them at rest.
 * ponytail: every layer is one body around its centre; islands painted elsewhere on it do not collide.
 */
export function findPairs(bodies) {
  const pairs = [];
  const outline = ({ outline: o }, x, y) => o[Math.floor((Math.atan2(y, x) / TAU + 1) * RAYS) % RAYS];
  const covers = ({ field: f }, { x, y }) => f.data[(Math.min(f.h - 1, Math.floor(y)) * f.w + Math.min(f.w - 1, Math.floor(x))) * 4 + 3] > 0.06;
  bodies.forEach((p, i) => {
    for (let j = i + 1; j < bodies.length; j++) {
      const q = bodies[j], a = p.field.body, b = q.field.body, hard = (p.bump * q.bump) / 1e4;
      // One painted on top of the other is part of it, not beside it
      if (!hard || covers(p, b) || covers(q, a)) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), nx = dx / d, ny = dy / d;
      const gap = Math.max(0, d - TOUCH * (outline(a, nx, ny) + outline(b, -nx, -ny)));
      if (gap < 0.8 * (a.span + b.span)) pairs.push({ i, j, nx, ny, gap, hard, a: a.span, b: b.span });
    }
  });
  return pairs;
}

export const restKnocks = (n) => Array.from({ length: n }, () => ({ x: axis(), y: axis(), press: [0, 0] }));
export const knocksRest = (knocks) => knocks.every((k) => [k.x, k.y].every((s) => Math.abs(s.a) < 0.004 && Math.abs(s.va) < 0.05));

/** What matters of a pose here, in radii: where the layer is, and how much it is blown up or stretched. */
export function moveOf({ wave, swell, stretch, pulls }, span) {
  let [x, y] = wave;
  for (const p of pulls) { x += (0.6 * p.lx) / span; y += (0.6 * p.ly) / span; }
  return [x, y, swell, stretch];
}

/** Moves everyone on by dt under what their own wobble does (moves, see moveOf()). */
export function stepKnocks(knocks, pairs, moves, dt) {
  for (const k of knocks) k.press[0] = k.press[1] = 0;
  for (const { i, j, nx, ny, gap, hard, a, b } of pairs) {
    const p = knocks[i], q = knocks[j];
    // Hanging long a bag is slim, thrown up it is wide, and then it hits the one beside it
    const wide = ny * ny - nx * nx, out = ([x, y], k) => (x + k.x.a) * nx + (y + k.y.a) * ny;
    const deep = a * (out(moves[i], p) + moves[i][2] + moves[i][3] * wide) - b * (out(moves[j], q) - moves[j][2] - moves[j][3] * wide) - gap;
    if (deep <= 0) continue;
    const share = (b * b) / (a * a + b * b), push = hard * HARD * deep * dt; // the heavier one gives way less
    p.x.va -= (nx * push * share) / a;
    p.y.va -= (ny * push * share) / a;
    q.x.va += (nx * push * (1 - share)) / b;
    q.y.va += (ny * push * (1 - share)) / b;
    for (const [k, span] of [[p, a], [q, b]]) {
      const flat = FLATTEST * Math.tanh((1.2 * hard * deep) / span / FLATTEST);
      k.press[0] += flat * (nx * nx - ny * ny);
      k.press[1] += flat * 2 * nx * ny;
    }
  }
  for (const k of knocks) for (const s of [k.x, k.y]) settleAxis(s, 0, BACK, RING, dt);
}

/** moves[layer][sample]: one clip of everyone's own wobble. Returns 4 floats per sample and layer: x, y, press. */
export function bakeKnocks(pairs, moves, seconds) {
  const count = moves.length, samples = moves[0].length, sub = Math.ceil((240 * seconds) / samples), steps = samples * sub, dt = seconds / steps;
  const knocks = restKnocks(count), out = new Float32Array(samples * count * 4), now = moves.map(() => [0, 0, 0, 0]);
  const warmup = Math.ceil(6 / (RING * BACK * seconds));
  for (let lap = 0; lap <= warmup + 1; lap++) {
    for (let s = 0; s < steps; s++) {
      const i = Math.floor(s / sub), f = (s % sub) / sub;
      const next = (i + 1) % samples;
      now.forEach((m, l) => { const p = moves[l][i], q = moves[l][next]; for (let c = 0; c < 4; c++) m[c] = p[c] + (q[c] - p[c]) * f; });
      stepKnocks(knocks, pairs, now, dt);
      if (lap < warmup || f) continue;
      // One round fades into the next: bounces need not repeat themselves
      const share = lap === warmup ? s / steps : 1 - s / steps;
      knocks.forEach((k, l) => [k.x.a, k.y.a, ...k.press].forEach((v, c) => { out[(i * count + l) * 4 + c] += v * share; }));
    }
  }
  return out;
}

/** Layer l of a baked table at u (0..1), as a pose to add to its own. */
export function knockAt(table, count, l, u, gain = 1) {
  const n = table.length / count / 4, at = (u - Math.floor(u)) * n, i = Math.floor(at) % n, f = at - Math.floor(at);
  const [x, y, ...press] = [0, 1, 2, 3].map((c) => gain * (table[(i * count + l) * 4 + c] * (1 - f) + table[(((i + 1) % n) * count + l) * 4 + c] * f));
  return knockPose(x, y, press);
}
export const knockPose = (x, y, press) => ({ wave: Array.from({ length: WAVE * 2 }, (_, i) => (i % 2 ? y : x)), press });
