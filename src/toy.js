// What a layer does when it is handled: thrown around with the picture, or pulled and let go. No DOM.
import { MAX_LAG, TAU, WAVE, addPoses, axis, restLinks, rigPose, settleAxis, stepLinks, trailing, tuneLinks } from './core.js';

export const MAX_PULLS = 8; // over all layers together
const STEP = 1 / 240;
const BODY_HZ = 1.9, BODY = TAU * BODY_HZ, SKIN = TAU * 2.5; // the whole layer is slower than the spot that was pulled
const REACH = 0.45; // the body never moves further than this many radii, or the picture folds
const DRAG = 0.3; // how much of a pull the whole layer follows
const TRAIL = 128; // steps of the past kept for the outer parts to follow

const soft = (x, y, cap) => cap / Math.hypot(cap, x, y); // 1:1 for small moves, then ever more resistance
const springiness = (spring) => 0.32 - 0.25 * (spring / 100); // damping ratio
const BODY_DAMPING = 0.8; // the body rings a little longer than the skin
const quiet = (s, eps) => Math.abs(s.a) < eps && Math.abs(s.va) < eps * 12;

export function createToy() {
  const x = axis(), y = axis(), trail = new Float32Array(TRAIL * 2);
  let vx = 0, vy = 0, head = 0;

  return {
    /** Each: rest point x,y and offset lx,ly in mask texels, and sigma, how far around it the pull reaches. */
    pulls: [],
    /** Offset of the whole layer now and ever further back, see WAVE. */
    wave: new Float32Array(WAVE * 2),
    roll: 0, stretch: 0,
    active: false,
    /** Pendulums of a rigged layer, shaken by hand; see stepLinks(). */
    links: [],

    clear() {
      for (const s of [x, y]) Object.assign(s, axis());
      vx = vy = 0;
      trail.fill(0);
      this.wave.fill(0);
      this.roll = this.stretch = 0;
      this.pulls.length = 0;
      this.links = [];
      this.active = false;
    },

    /** spot: from paintAt(). Loosely painted spots give less. */
    grab({ x: px, y: py, radius, weight, share }) {
      const sigma = Math.max(8, radius * 0.5);
      const pull = {
        x: px, y: py, radius, sigma, share, cap: 1.15 * sigma * (0.25 + 0.75 * weight),
        held: true, tx: 0, ty: 0, lx: 0, ly: 0, skin: [axis(), axis()],
      };
      this.pulls.push(pull);
      this.active = true;
      return pull;
    },

    /** seconds since the last call, picture velocity in radii/s; spring: how long it keeps wobbling. A rig shakes by its own settings. */
    step(seconds, pictureX, pictureY, { spring, floppy, links = [], power, squash = 0, gel }) {
      const zeta = springiness(spring), tuned = links.length && tuneLinks(links, gel);
      if (this.links.length !== links.length + 1) this.links = restLinks(links.length);
      const n = Math.max(1, Math.ceil(seconds / STEP - 1e-6)), dt = seconds / n;
      for (let i = 0; i < n; i++) {
        // Inertia: when the picture changes speed, what is on it wants to keep the old one
        const k = Math.min(1, dt * 30), dvx = (pictureX - vx) * k, dvy = (pictureY - vy) * k;
        vx += dvx;
        vy += dvy;
        if (links.length) stepLinks(this.links, tuned, dvx, dvy, 0, dt);
        else {
          x.va -= dvx;
          y.va -= dvy;
        }
        let tx = 0, ty = 0, held = false;
        for (const p of this.pulls) {
          if (!p.held) {
            for (const s of p.skin) settleAxis(s, 0, SKIN, zeta, dt);
            continue;
          }
          const s = soft(p.tx, p.ty, p.cap), gx = p.tx * s, gy = p.ty * s;
          held = true;
          tx += (DRAG * gx) / p.radius;
          ty += (DRAG * gy) / p.radius;
          // What the body already contributes at this spot is left out, so it stays under the finger
          settleAxis(p.skin[0], gx * (1 - DRAG * p.share), 55, 1, dt);
          settleAxis(p.skin[1], gy * (1 - DRAG * p.share), 55, 1, dt);
        }
        settleAxis(x, tx, BODY, held ? 0.5 : zeta * BODY_DAMPING, dt);
        settleAxis(y, ty, BODY, held ? 0.5 : zeta * BODY_DAMPING, dt);
        head = (head + 1) % TRAIL;
        trail[head * 2] = x.a;
        trail[head * 2 + 1] = y.a;
      }
      const lag = Math.min(TRAIL - 1, (MAX_LAG * floppy) / 100 / BODY_HZ / dt) / (WAVE - 1);
      for (let j = 0; j < WAVE; j++) {
        const at = ((head - Math.round(j * lag) + TRAIL) % TRAIL) * 2, s = soft(trail[at], trail[at + 1], REACH);
        this.wave[j * 2] = trail[at] * s;
        this.wave[j * 2 + 1] = trail[at + 1] * s;
      }
      Object.assign(this, trailing(this.wave, squash));
      if (links.length) {
        const { wave, roll, stretch } = addPoses(this, rigPose((i, c) => this.links[i][c].a, links.length, { power, squash }));
        this.wave.set(wave);
        Object.assign(this, { roll, stretch });
      }
      for (const p of this.pulls) [p.lx, p.ly] = [p.skin[0].a, p.skin[1].a];
      this.pulls = this.pulls.filter((p) => p.held || !p.skin.every((s) => quiet(s, 0.25)));
      const moving = Math.hypot(vx, vy) > 0.01 || ![x, y, ...this.links.flat()].every((s) => quiet(s, 0.004));
      if (!moving && !this.pulls.length) this.clear();
      else this.active = true;
    },
  };
}

/* ---------- replaying a pull as a loop ---------- */

/** What is painted at a texel, or null where nothing is. share: how much it follows the body, 0..1. */
export function paintAt(field, x, y) {
  if (x < 0 || y < 0 || x >= field.w || y >= field.h) return null;
  const i = (Math.floor(y) * field.w + Math.floor(x)) * 4, weight = field.data[i + 3];
  return weight > 0.03 ? { x, y, radius: field.radius, weight, share: field.data[i] / field.radius } : null;
}

/** Stands in until someone pulls: the spot that moves most, tugged up and sideways. */
export function samplePull(field) {
  if (!field.bounds) return null;
  let best = 0;
  for (let i = 0; i < field.data.length; i += 4) if (field.data[i] > field.data[best]) best = i;
  const spot = paintAt(field, (best / 4) % field.w, Math.floor(best / 4 / field.w));
  if (!spot) return null;
  const path = Array.from({ length: 11 }, (_, i) => {
    const s = (i / 10) ** 2 * (3 - i / 5) * spot.radius;
    return [i * 0.035, 0.6 * s, -0.45 * s];
  });
  return { ...spot, path };
}

/**
 * Repeats a pull until its wobble repeats too, so whatever is still ringing at the end
 * of the clip is there at the start. pull: paintAt() plus path [[seconds, dx, dy], ...].
 * Returns { x, y, sigma, lx, ly, wave } per sample.
 */
export function bakePull(pull, params, seconds, samples) {
  const { path } = pull, recorded = path.at(-1)[0];
  // Slow pulls are sped up to leave most of the clip to the rebound
  const pulling = Math.min(Math.max(recorded, 0.15), 0.4 * seconds), release = pulling + 0.08;
  const aim = (time) => {
    const at = Math.min(1, time / pulling) * recorded;
    const j = Math.max(1, path.findIndex(([when]) => when >= at)), [t0, x0, y0] = path[j - 1], [t1, x1, y1] = path[j];
    const f = t1 > t0 ? Math.min(1, (at - t0) / (t1 - t0)) : 1;
    return [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
  };
  const toy = createToy(), p = toy.grab(pull);
  const sub = Math.ceil((60 * seconds) / samples), dt = seconds / samples / sub;
  const laps = 1 + Math.ceil(7 / (springiness(params.spring) * BODY_DAMPING * BODY * seconds));
  const out = [];
  for (let lap = 0; lap <= laps; lap++) {
    for (let i = 0; i < samples * sub; i++) {
      if (lap === laps && i % sub === 0) out.push({ x: p.x, y: p.y, sigma: p.sigma, lx: p.lx, ly: p.ly, wave: toy.wave.slice() });
      p.held = i * dt < release;
      if (p.held) [p.tx, p.ty] = aim(i * dt);
      if (!toy.pulls.includes(p)) toy.pulls.push(p); // it had come to rest
      toy.step(dt, 0, 0, params);
    }
  }
  return out;
}

/** Texel bounds of everything a baked pull moves: its skin reaches past the painted area. */
export function pullBounds([p], field) {
  const [x0, y0, x1, y1] = field.bounds, r = 4 * p.sigma;
  return [
    Math.max(0, Math.min(x0, p.x - r)), Math.max(0, Math.min(y0, p.y - r)),
    Math.min(field.w, Math.max(x1, p.x + r)), Math.min(field.h, Math.max(y1, p.y + r)),
  ];
}
