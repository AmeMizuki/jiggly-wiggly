// What a layer does when it is handled: thrown around with the picture, or pulled and let go. No DOM.
import { MAX_LAG, MAX_LAYERS, TAU, WAVE, addPoses, axis, restLinks, rigPose, settleAxis, stepLinks, tuneLinks } from './core.js';

export const MAX_PULLS = MAX_LAYERS * 2; // one pair of supports per layer
const STEP = 1 / 240;
const BODY_HZ = 1.9, BODY = TAU * BODY_HZ, SKIN = TAU * 2.5; // the whole layer is slower than the spot that was pulled
const IMPACT = TAU * 3.5; // a short, sharp surface hit before the slower body rebounds
const REACH = 0.45; // the body never moves further than this many radii, or the picture folds
const DRAG = 0.3; // how much of a pull the whole layer follows
const TRAIL = 128; // steps of the past kept for the outer parts to follow

const soft = (x, y, cap) => cap / Math.hypot(cap, x, y); // 1:1 for small moves, then ever more resistance
const springiness = (spring) => 0.32 - 0.25 * (spring / 100); // damping ratio
const BODY_DAMPING = 0.8; // the body rings a little longer than the skin
const quiet = (s, eps) => Math.abs(s.a) < eps && Math.abs(s.va) < eps * 12;

const PRESS_AXES = { front: [0, 0], down: [0, 1], right: [1, 0], up: [0, -1], left: [-1, 0] };

/** Follow the last half-fingertip of travel. Distance, not event rate, sets the angle. */
export function moveFingertip(p, x, y, direction) {
  if (direction === 'auto') {
    const dx = x - p.x, dy = y - p.y, distance = Math.hypot(dx, dy);
    if (distance) {
      const turn = 1 - Math.exp(-distance / (0.45 * p.sigma));
      p.tx += (dx / distance - p.tx) * turn;
      p.ty += (dy / distance - p.ty) * turn;
    }
  } else [p.tx, p.ty] = PRESS_AXES[direction];
  p.x = x;
  p.y = y;
}

export function createToy() {
  const x = axis(), y = axis(), trail = new Float32Array(TRAIL * 3); // x, y, seconds since previous sample
  const roll = axis(), pile = axis(); // liquid inside the moving skin
  let vx = 0, vy = 0, head = 0, amplitude = 0;

  return {
    /** Each: rest point x,y and offset lx,ly in mask texels, and sigma, how far around it the pull reaches. */
    pulls: [],
    /** Offset of the whole layer now and ever further back, see WAVE. */
    wave: new Float32Array(WAVE * 2),
    roll: 0, stretch: 0, press: [0, 0],
    active: false,
    /** Pendulums of a rigged layer, shaken by hand; see stepLinks(). */
    links: [],

    clear() {
      for (const s of [x, y, roll, pile]) Object.assign(s, axis());
      vx = vy = amplitude = 0;
      trail.fill(0);
      this.wave.fill(0);
      this.roll = this.stretch = this.press[0] = 0;
      this.pulls.length = 0;
      this.links = [];
      this.active = false;
    },

    /** spot: from paintAt(). Loosely painted spots give less. */
    grab({ x: px, y: py, radius, weight, share }) {
      const sigma = Math.max(1, radius * 0.5);
      const pull = {
        x: px, y: py, radius, sigma, share, cap: 1.15 * sigma * (0.25 + 0.75 * weight),
        held: true, tx: 0, ty: 0, lx: 0, ly: 0, skin: [axis(), axis()],
      };
      this.pulls.push(pull);
      this.active = true;
      return pull;
    },

    /** A fingertip sinks in under sustained pressure; a short tap still displaces the surface. */
    fingertip(spot, force, size) {
      this.pulls = this.pulls.filter((p) => p.held || !p.depth);
      const p = this.grab(spot);
      p.size = size;
      p.sigma = Math.max(1, spot.radius / 60);
      p.force = force;
      p.depth = { a: 0.16 * force, va: 6 * force };
      p.rim = axis();
      return p;
    },

    /** Kick the body towards the centre and dent the skin at the point of impact. */
    slap(spot, centre, force) {
      const dx = Math.tanh((centre.x - spot.x) / spot.radius), dy = 0.75;
      const kick = force / 100 * (0.4 + 0.6 * spot.share);
      const speed = 12 * kick / Math.hypot(dx, dy);
      x.va += dx * speed;
      y.va += dy * speed;
      const cap = Math.max(1, Math.hypot(x.va, y.va) / 18);
      x.va /= cap;
      y.va /= cap;
      // Repeated taps build momentum, not an unbounded stack of dents.
      this.pulls = this.pulls.filter((p) => !p.impact);
      const dent = this.grab(spot);
      dent.held = false;
      dent.impact = true;
      dent.sigma *= 0.84;
      dent.cap *= 0.52;
      dent.skin[1].a = dent.cap * 0.55 * kick;
      dent.skin[1].va = IMPACT * dent.cap * kick;
    },

    /** Two supports on the same painted strip, slightly below the pointer where possible. */
    lift(field, { x, y, radius }) {
      this.pulls.length = 0; // new supports replace the previous grip, not its momentum
      let row = y, left = x, right = x;
      const painted = (px, py) => px >= 0 && px < field.w && py < field.h &&
        field.data[(Math.floor(py) * field.w + Math.floor(px)) * 4 + 3] > 0.03;
      while (row - y < radius * 0.25 && painted(x, row + 1)) row++;
      while (x - left < radius && painted(left - 1, row)) left--;
      while (right - x < radius && painted(right + 1, row)) right++;
      return [-1, 1].map((side) => {
        const px = (left + right) / 2 + side * (right - left) * 0.25;
        const hand = this.grab(paintAt(field, px, row));
        hand.cap *= 0.65;
        hand.tx = -side * radius * 0.08;
        hand.ty = -radius * 0.32;
        return hand;
      });
    },

    /** seconds since the last call, picture velocity in radii/s; spring: how long it keeps wobbling. A rig shakes by its own settings. */
    step(seconds, pictureX, pictureY, { spring, floppy, links = [], power, squash = 0, gel }) {
      const zeta = springiness(spring), tuned = links.length && tuneLinks(links, gel);
      if (this.links.length !== links.length + 1) this.links = restLinks(links.length);
      const n = Math.max(1, Math.round(seconds / STEP)), dt = seconds / n;
      // A fast flick across a tiny patch must not wind up a huge spring behind the reach limit.
      const follow = 1 - Math.exp(-40 * dt);
      const fluid = TAU * (4.5 - 2 * floppy / 100);
      const speed = soft(pictureX, pictureY, 12);
      pictureX *= speed;
      pictureY *= speed;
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
          if (p.depth) {
            settleAxis(p.depth, p.held ? p.force : 0, p.held ? 15 : IMPACT, p.held ? 1 : zeta + 0.15, dt);
            // Turn smoothly without rotating the whole layer or losing the angle at rest.
            settleAxis(p.skin[0], p.tx, 52, 1, dt);
            settleAxis(p.skin[1], p.ty, 52, 1, dt);
            // The displaced filling follows the contact with a slight delay.
            settleAxis(p.rim, p.depth.a, 24, 0.6 + zeta, dt);
            continue;
          }
          if (!p.held) {
            if (p.impact) settleAxis(p.skin[1], 0, IMPACT, zeta + 0.18, dt);
            else for (const s of p.skin) settleAxis(s, 0, SKIN, zeta, dt);
            continue;
          }
          // Start 1:1. The first spring uses 80% of the reach, the second
          // spreads the remaining 20% over a stroke eight times as long.
          const d = Math.hypot(p.tx, p.ty) / p.cap;
          const s = 0.975 / Math.cbrt(1 + (d * 0.975 / 0.8) ** 3) + 0.025 / Math.sqrt(1 + (d / 8) ** 2);
          const gx = p.tx * s, gy = p.ty * s;
          held = true;
          // An off-centre grip transmits more of its pull to the weighted
          // body instead of stretching just the skin under the pointer.
          const drag = DRAG + 0.4 * (1 - p.share);
          tx += (drag * gx) / p.radius;
          ty += (drag * gy) / p.radius;
          settleAxis(p.skin[0], gx * (1 - drag * p.share), 40, 1, dt);
          settleAxis(p.skin[1], gy * (1 - drag * p.share), 40, 1, dt);
        }
        settleAxis(x, tx, BODY, held ? 0.5 : zeta * BODY_DAMPING, dt);
        settleAxis(y, ty, BODY, held ? 0.5 : zeta * BODY_DAMPING, dt);
        // Limit the swing's amplitude, not each position separately. Including
        // kinetic energy keeps a hard hit sinusoidal through both turning points.
        const distance = Math.hypot(x.a, y.a);
        amplitude += (Math.hypot(distance, x.va / BODY, y.va / BODY) - amplitude) * follow;
        const scale = soft(Math.max(distance, amplitude), 0, REACH);
        head = (head + 3) % trail.length;
        trail[head] = x.a * scale;
        // The weight rises on the arc of the filling, not the initial sideways
        // impact. That leaves a diagonal slap free to compress the bag first.
        trail[head + 1] = y.a * scale - 0.4 * roll.a ** 2;
        trail[head + 2] = dt;
        settleAxis(roll, trail[head], fluid, 0.62, dt);
        settleAxis(pile, trail[head + 1], 1.2 * fluid, 0.62, dt);
      }
      // A 60 Hz frame can contain four or five substeps. Walk the actual durations
      // once, interpolating each ring instead of rescaling the past by the latest dt.
      const lag = MAX_LAG * floppy / 100 / BODY_HZ / (WAVE - 1);
      let at = head, age = 0;
      for (let j = 0; j < WAVE; j++) {
        const delay = j * lag;
        let prev = (at || trail.length) - 3;
        while (prev !== head && trail[at + 2] && age + trail[at + 2] < delay) {
          age += trail[at + 2];
          at = prev;
          prev = (at || trail.length) - 3;
        }
        const f = prev === head || !trail[at + 2] ? 0 : (delay - age) / trail[at + 2];
        this.wave[j * 2] = trail[at] + (trail[prev] - trail[at]) * f;
        this.wave[j * 2 + 1] = trail[at + 1] + (trail[prev + 1] - trail[at + 1]) * f;
      }
      this.roll = roll.a;
      this.stretch = pile.a * (0.35 + 0.65 * squash / 100);
      if (links.length) {
        const { wave, roll, stretch } = addPoses(this, rigPose((i, c) => this.links[i][c].a, links.length, { power, squash }));
        this.wave.set(wave);
        Object.assign(this, { roll, stretch });
      }
      this.press[0] = 0;
      for (const p of this.pulls) {
        if (p.depth) {
          // The contact starts at 5% and spreads while held. Three sigmas span
          // the selected fraction of the painted radius; release keeps that footprint.
          if (p.held) {
            const target = Math.max(1, p.radius * p.size / 300);
            p.sigma += (target - p.sigma) * (1 - Math.exp(-14 * seconds));
          }
          // Signed heights in mask texels, towards the camera positive. A Gaussian twice
          // as wide displaces four times the volume at equal height.
          const depth = p.sigma * p.depth.a;
          p.lx = 1.15 * depth * p.skin[0].a;
          p.ly = 1.15 * depth * p.skin[1].a;
          p.lz = -1.65 * depth;
          p.rise = 1.65 * p.sigma * p.rim.a / 4;
          continue;
        }
        p.lx = p.skin[0].a;
        p.ly = p.skin[1].a;
        if (p.impact) this.press[0] = -0.23 * p.ly / p.cap;
      }
      this.pulls = this.pulls.filter((p) => p.held || (p.depth
        ? !quiet(p.depth, 0.004) || !quiet(p.rim, 0.004)
        : !p.skin.every((s) => quiet(s, 0.25))));
      const moving = Math.hypot(vx, vy) > 0.01 || ![x, y, roll, pile, ...this.links.flat()].every((s) => quiet(s, 0.004));
      if (!moving && !this.pulls.length) this.clear();
      else this.active = true;
    },
  };
}

/* ---------- replaying a pull as a loop ---------- */

/** Weight is the brush strength. Share is the effective response after pivot and rim falloff. */
export function paintAt(field, x, y) {
  if (x < 0 || y < 0 || x >= field.w || y >= field.h) return null;
  const i = (Math.floor(y) * field.w + Math.floor(x)) * 4, weight = field.data[i + 3];
  return weight > 0.03 ? { x, y, radius: field.radius, weight, share: field.data[i] / field.radius } : null;
}

function strongestSpot(field) {
  let best = -1;
  for (let i = 0; i < field.data.length; i += 4) {
    if (field.data[i + 3] > 0.03 && (best < 0 || field.data[i] > field.data[best])) best = i;
  }
  return best < 0 ? null : paintAt(field, (best / 4) % field.w + 0.5, Math.floor(best / 4 / field.w) + 0.5);
}

/** One left and one right grip drive all visible layers, even when their paint doesn't overlap. */
export function liftLayers(layers, x, y, squeeze = false) {
  const sides = [[], []];
  let cx = 0, cy = 0;
  for (const { field: { live: field }, toy, hidden } of layers) {
    if (hidden || !field.bounds) continue;
    const spot = paintAt(field, x, y) ?? strongestSpot(field);
    if (!spot) continue;
    const [x0, y0, x1, y1] = field.bounds;
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    cx += mx;
    cy += my;
    toy.lift(field, spot).forEach((p, i) => sides[i].push({ spot: p, toy, mx, my }));
  }
  const count = sides[0].length;
  if (squeeze && count > 1) {
    // Move both supports together towards the group's centre, independently of
    // where the pointer landed. Even the top layer should still rise.
    for (const side of sides) for (const { spot, mx, my } of side) {
      const dx = cx / count - mx, dy = cy / count - my;
      const k = 0.35 * soft(dx, dy, 0.65 * spot.radius);
      spot.tx += dx * k;
      spot.ty += dy * k;
    }
  }
  return sides;
}

/** Stands in until someone pulls: the spot that moves most, tugged up and sideways. */
export function samplePull(field) {
  if (!field.bounds) return null;
  const spot = strongestSpot(field);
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
