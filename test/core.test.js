import test from 'node:test';
import assert from 'node:assert/strict';
import { imageUrl } from '../src/source.js';
import {
  PRESETS, SHAPES, WAVE, addPoses, bakeLoop, bakeRig, createField, curveAt, fitSize, frameDelays, loopInfo, muxWebP, poseAt, poseRig, poseSwing, rigAt, rigGain, stamp,
} from '../src/core.js';
import { bakeKnocks, findPairs, knockAt, moveOf } from '../src/contact.js';
import { bakePull, createToy, liftLayers, moveFingertip, paintAt, samplePull } from '../src/toy.js';

/** The vertex shader, in JS: how far one layer moves a texel. */
function shift(field, { wave, swell, roll, stretch, press, coupling }, x, y) {
  const o = (y * field.w + x) * 4, A = field.data[o];
  if (!A) return [0, 0];
  const qx = field.data[o + 1] / A, qy = field.data[o + 2] / A;
  const s = Math.min(Math.hypot(qx, qy) / 1.5, 1) * (WAVE - 1), k = Math.min(Math.floor(s), WAVE - 2), f = s - k;
  const mx = wave[k * 2] * (1 - f) + wave[k * 2 + 2] * f, my = wave[k * 2 + 1] * (1 - f) + wave[k * 2 + 3] * f;
  const far = Math.max(1, Math.hypot(qx, qy)), ex = qx / far, ey = qy / far, ahead = ex * mx + ey * my;
  return [
    A * (mx - 0.6 * (mx * ey * ey - coupling * ex * ey * my) + 0.3 * mx * ahead + ey * roll * 0.35 - coupling * ex * (1 - 0.6 * ey) * stretch + ex * swell - press[0] * ex - press[1] * ey),
    A * (my - 0.6 * (my * ex * ex - coupling * ex * ey * mx) + 0.3 * my * ahead - coupling * ex * roll * 0.35 + ey * stretch + ey * swell - press[1] * ex + press[0] * ey),
  ];
}

const LINK = { length: 5, mobility: 0.9, reaction: 1, settle: 1 };
// Stress the rig at high strength independently of the gentler starting settings.
const vertical = { ...PRESETS.custom, speed: 0.7, inX: 0, inY: 100, power: 90, squash: 80, curves: { ...PRESETS.custom.curves, y: SHAPES.hop } };
// A brief impulse leaves the rest of the beat free to measure the decay.
const impulse = { ...vertical.curves, y: [[0, 0], [0.04, 1], [0.08, 0]] };
const rig = (change, count = 1, body = {}) => ({
  ...vertical, curves: { ...vertical.curves, x: SHAPES.snap, tilt: SHAPES.snap },
  ...body, links: Array(count).fill({ ...LINK, ...change }),
});
const RIGS = {
  vertical, custom: PRESETS.custom,
  soft: { ...vertical, gel: 0 }, firm: { ...vertical, gel: 100 },
  jagged: {
    ...PRESETS.custom, inX: 100, inY: 100, tilt: 100, swell: 100, power: 100, gel: 0, speed: 2,
    curves: { x: SHAPES.snap, y: [[0, -1], [0.05, 1], [0.1, -1], [0.5, 1], [0.55, -1]], tilt: SHAPES.snap, puff: SHAPES.smooth },
  },
  restless: rig({ length: 2, mobility: 1, settle: 0.3 }, 4, { inX: 100, tilt: 100, power: 100 }),
  even: rig({ length: 10, mobility: 1, reaction: 0.5, settle: 0.3 }, 4, { inX: 100, tilt: 100, power: 100 }),
  sluggish: rig({ length: 30, mobility: 1, reaction: 0.5, settle: 0.3 }, 2, { inX: 100, tilt: 100, power: 100 }),
};

test('pendulum rigs loop seamlessly, whatever their settings', () => {
  for (const [name, p] of Object.entries(RIGS)) {
    for (const seconds of [1, 5]) {
      const n = 600, table = bakeRig(p, loopInfo(p, seconds, 15), n), wave = (i) => poseRig(p, table, i / n).wave;
      for (const c of [0, 1, WAVE * 2 - 2, WAVE * 2 - 1]) {
        let step = 1e-4;
        for (let i = 1; i < n; i++) step = Math.max(step, Math.abs(wave(i)[c] - wave(i - 1)[c]));
        assert.ok(Math.abs(wave(0)[c] - wave(n - 1)[c]) <= step * 1.05, `${name} ${seconds}s channel ${c}`);
      }
    }
  }
});

test('every setting of a pendulum does what it says', () => {
  const measure = (p) => {
    const n = 600, table = bakeRig({ ...p, curves: impulse }, loopInfo({ ...p, speed: 0.2 }, 5, 15), n), y = Array.from({ length: n }, (_, i) => rigAt(table, p.links.length, i / n)[3 + 2 * p.links.length]); // y of the last pendulum
    const peak = Math.max(...y.map(Math.abs)), late = Math.max(...y.slice(180, 300).map(Math.abs));
    let turns = 0;
    for (let i = 61; i < 300; i++) if (y[i] * y[i - 1] < 0) turns++;
    return { peak, late: late / peak, turns };
  };
  const plain = measure(rig({}));
  assert.ok(measure(rig({ length: 20 })).turns < plain.turns);
  assert.ok(measure(rig({ mobility: 0.6 })).peak < 0.7 * plain.peak);
  assert.ok(measure(rig({ settle: 3 })).late < 0.5 * plain.late);
  assert.ok(measure(rig({ length: 12, reaction: 1.6 })).turns > measure(rig({ length: 12 })).turns);
});

test('shaking the picture moves a rig by its own settings, then it rests', () => {
  const swing = (mobility) => {
    const toy = createToy(), p = { spring: 70, floppy: 60, ...rig({ mobility }, 2) };
    let far = 0;
    for (let i = 0; i < 600; i++) { toy.step(1 / 60, i < 12 ? 3 : 0, 0, p); far = Math.max(far, Math.abs(toy.wave[0])); }
    assert.equal(toy.active, false);
    return far;
  };
  assert.ok(swing(0.9) > 0.1 && swing(0.9) > swing(0.6));
});

test('zeroed custom channels stay still across the patch, not only at its centre', () => {
  const field = createField(100, 100), mask = new Uint8Array(10000);
  stamp(mask, 100, 100, 50, 50, 50, 50, 40, 1, false);
  field.update(mask, { soften: 40, focus: 35 }, [50, 50]);
  for (const [inX, inY, tilt, swell] of [[0, 0, 0, 0], [100, 0, 0, 0], [0, 100, 0, 0], [50, 50, 0, 0], [0, 0, 50, 0], [0, 0, 0, 50]]) {
    const p = { ...PRESETS.custom, curves: { ...PRESETS.custom.curves, tilt: SHAPES.smooth, puff: SHAPES.smooth }, inX, inY, tilt, swell, power: 80, squash: 80 };
    const loop = loopInfo(p, 3, 15), table = bakeRig(p, loop), max = [0, 0];
    for (let i = 0; i < loop.frames; i++) {
      const pose = addPoses(poseRig(p, table, i / loop.frames), addPoses());
      for (const x of [30, 50, 65]) for (const y of [35, 50, 70]) {
        shift(field, pose, x, y).forEach((v, c) => { max[c] = Math.max(max[c], Math.abs(v)); });
      }
    }
    for (const [axis, amount] of [inX, inY].entries()) {
      if (amount || tilt || swell) assert.ok(max[axis] > 0.1);
      else assert.equal(max[axis], 0);
    }
  }
});

test('smooth vertical motion has only two turns per beat and no snap through centre', () => {
  for (const speed of [0.35, 0.6, 1, 1.3, 1.6]) {
    const p = { ...structuredClone(PRESETS.custom), inX: 0, inY: 85, power: 85, speed };
    const loop = loopInfo(p, 3, 15), table = bakeRig(p, loop), n = 180;
    const y = Array.from({ length: n }, (_, i) => {
      const { wave, roll } = poseRig(p, table, i / n);
      assert.equal(Math.abs(roll) + Math.abs(wave[0]), 0);
      return wave[1];
    });
    const dy = y.map((v, i) => v - y[(i + n - 1) % n]);
    const turns = dy.filter((d, i) => d * dy[(i + n - 1) % n] < 0).length;
    assert.equal(turns, 2 * loop.cycles, `${speed} Hz`);
    const range = Math.max(...y) - Math.min(...y);
    assert.ok(Math.max(...dy.map(Math.abs)) < 6 * range * loop.cycles / n, `${speed} Hz`);
  }
});

test('smooth vertical motion keeps the rim and squash on the same beat as the centre', () => {
  for (const speed of [0.6, 1, 1.3]) {
    const p = { ...PRESETS.custom, speed, inX: 0, inY: 85 };
    const loop = loopInfo(p, 3, 15), rig = bakeRig(p, loop);
    for (const side of [-1, 1]) {
      const rim = (u) => {
        const pose = poseRig(p, rig, u);
        return pose.wave[2 * WAVE - 1] + side * pose.stretch;
      };
      const y = Array.from({ length: 120 }, (_, i) => rim(i / 120 / loop.cycles));
      assert.ok(Math.max(...y) - Math.min(...y) > 0.02);
      for (let i = 0; i < 60; i++) assert.ok(Math.abs(y[i] + y[i + 60]) < 1e-6);
    }
  }
});

test('custom pauses reserve the end of the clip without cutting a beat in half', () => {
  for (const inX of [0, 45]) {
    const p = { ...PRESETS.custom, inX, inY: 60, hold: 1 };
    const loop = loopInfo(p, 3, 15), rig = bakeRig(p, loop);
    assert.equal(loop.cycles, 2);
    const travel = (i) => Math.max(...poseRig(p, rig, i / loop.activeFrames, rigGain(loop, i)).wave.map(Math.abs));
    assert.equal(travel(0), 0);
    assert.ok(travel(5) > 0.01);
    for (let i = 30; i < 45; i++) assert.equal(travel(i), 0);
    assert.equal(rigGain(loopInfo({ ...p, hold: 0 }, 3, 15), 0), 1);
    assert.equal(loopInfo(p, 1, 8).activeFrames, 4);
  }
});

test('both axes cross the loop seam at speed, including delayed layers and the trailing rim', () => {
  for (const [axis, preset] of [PRESETS.swingX, PRESETS.swingY].entries()) {
    for (const delay of [0, 100]) for (const floppy of [0, 100]) {
      const p = { ...preset, delay, floppy, swings: 3 };
      for (const [seconds, fps] of [[1, 8], [3, 15]]) {
        const { frames, swings } = loopInfo(p, seconds, fps);
        assert.equal(swings, seconds);
        const at = (frame) => poseSwing(p, frame / frames, 1, swings).wave;
        for (let k = axis; k < 2 * WAVE; k += 2) {
          const before = at(frames)[k] - at(frames - 0.01)[k], after = at(0.01)[k] - at(0)[k];
          assert.ok(Math.abs(at(frames)[k] - at(0)[k]) < 1e-6);
          assert.ok(Math.abs(after) > 0.0003 && Math.abs(before / after - 1) < 0.02);
          assert.equal(at(1)[k ^ 1], 0);
        }
      }
    }
  }
});

test('consecutive swings cross centre without stopping and stay visible through the last return', () => {
  for (const [axis, preset] of [PRESETS.swingX, PRESETS.swingY].entries()) {
    const p = { ...preset, swings: 3 };
    const at = (beat) => poseSwing(p, beat / 3).wave[axis] * (axis ? -1 : 1);
    for (let i = 0; i < 3; i++) {
      assert.ok(at(i + 0.25) > 0.2 && at(i + 0.75) < -0.14);
      if (i) assert.ok(at(i + 0.02) - at(i - 0.02) > 0.03);
    }
    assert.ok(at(2.9) < -0.05);
    assert.equal(Math.abs(at(3)), 0);
    assert.equal(loopInfo(p, 1, 8).swings, 1);
    assert.equal(loopInfo(p, 3, 15).swings, 3);
  }
});

test('repeating wobbles loop seamlessly within the 5 s / 15 fps cap', () => {
  const lowest = { ...PRESETS.breathe, speed: 0.2, damping: 1 };
  for (const [name, p] of Object.entries({ breathe: PRESETS.breathe, lowest })) {
    for (const seconds of [1, 2.5, 5, 9]) {
      for (const fps of [8, 15, 60]) {
        const loop = loopInfo(p, seconds, fps);
        assert.ok(loop.frames <= 75, name);
        // The jump from the last sample to the first is no bigger than any other step
        const n = 600, m = bakeLoop(loop, n);
        for (let c = 0; c < 2; c++) {
          let step = 0;
          for (let i = 1; i < n; i++) step = Math.max(step, Math.abs(m[i * 2 + c] - m[i * 2 - 2 + c]));
          assert.ok(Math.abs(m[c] - m[(n - 1) * 2 + c]) <= step * 1.05, `${name} ${seconds}s channel ${c}`);
        }
      }
    }
  }
});

const SOFT = { soften: 40, focus: 40 };

const run = (toy, seconds, vx, spring, each = () => {}) => {
  for (let i = 0; i < seconds * 60; i++) { toy.step(1 / 60, vx, 0, { spring, floppy: 50 }); each(); }
};

test('fingertips depress independently without translating the skin or the body', () => {
  const toy = createToy(), spot = { x: 50, y: 50, radius: 40, weight: 1, share: 1 };
  const light = toy.fingertip(spot, 0.25, 40), firm = toy.fingertip({ ...spot, x: 80 }, 1, 40);
  run(toy, 1 / 60, 0, 70);
  const initial = firm.lz + firm.rise;
  assert.ok(initial < 0 && firm.rise > 0 && firm.rise < -firm.lz / 4);
  run(toy, 0.5, 0, 70);
  const bottom = firm.lz + firm.rise;
  assert.ok(bottom < initial * 2 && bottom < (light.lz + light.rise) * 3);
  assert.ok(Math.abs(firm.lz + 4 * firm.rise) < 0.02 * firm.sigma, 'displaced volume returns around the finger');
  assert.ok(toy.wave.every((v) => v === 0));
  assert.ok(toy.pulls.every((p) => p.lx === 0 && p.ly === 0));
  firm.held = false;
  light.force = 0.6;
  run(toy, 0.15, 0, 70);
  assert.ok(firm.lz + firm.rise > 0 && light.lz + light.rise < initial);
  light.held = false;
  run(toy, 8, 0, 70);
  assert.equal(toy.active, false);
});

test('contact starts small, spreads to the chosen size independently of force and retains it on release', () => {
  const toy = createToy(), spot = { x: 100, y: 100, radius: 120, weight: 1, share: 1 };
  const small = toy.fingertip(spot, 1, 5), large = toy.fingertip({ ...spot, x: 180 }, 0.5, 100);
  assert.equal(large.sigma, small.sigma);
  run(toy, 1 / 60, 0, 70);
  assert.ok(large.sigma > small.sigma && large.sigma < spot.radius / 6);
  run(toy, 0.6, 0, 70);
  assert.ok(Math.abs(large.sigma * 3 - spot.radius) < 0.1);
  assert.ok(large.sigma > 15 * small.sigma);
  large.size = 5;
  run(toy, 0.6, 0, 70);
  assert.ok(Math.abs(large.sigma - small.sigma) < 0.02);
  assert.ok(Math.abs(large.lz * 2 - small.lz) < 0.05);
  const width = large.sigma;
  large.held = false;
  run(toy, 0.15, 0, 70);
  assert.ok(large.lz + large.rise > 0 && large.sigma === width);
});

test('each dent leans along its own stroke, holds its angle, and follows a reversal', () => {
  const toy = createToy(), spot = { x: 20, y: 20, radius: 50, weight: 1, share: 1 };
  const down = toy.fingertip(spot, 1, 50), right = toy.fingertip(spot, 1, 50);
  moveFingertip(down, 20, 40, 'auto');
  for (let x = 21; x <= 40; x++) moveFingertip(right, x, 20, 'auto');
  run(toy, 0.5, 0, 70);
  assert.ok(down.ly > down.sigma && down.lx === 0 && down.lz < 0);
  assert.ok(right.lx > right.sigma && right.ly === 0 && right.lz < 0);
  assert.ok(Math.abs(down.ly - right.lx) < 1e-6);
  moveFingertip(right, 25, 20, 'auto');
  run(toy, 0.2, 0, 70);
  assert.ok(right.lx < 0 && down.ly > down.sigma);
  assert.ok(toy.wave.every((v) => v === 0));
  down.held = right.held = false;
  run(toy, 8, 0, 70);
  assert.equal(toy.active, false);
});

test('fixed press directions tilt a stationary contact without reversing its depth', () => {
  for (const [direction, x, y] of [['down', 0, 1], ['right', 1, 0], ['up', 0, -1], ['left', -1, 0], ['front', 0, 0]]) {
    const toy = createToy(), p = toy.fingertip({ x: 50, y: 50, radius: 50, weight: 1, share: 1 }, 0.75, 20);
    moveFingertip(p, 50, 50, direction);
    run(toy, 0.3, 0, 70);
    assert.ok(Math.sign(p.lx) === x && Math.sign(p.ly) === y && p.lz + p.rise < 0);
  }
});

test('a fingertip released before the first frame still dents and rebounds', () => {
  const toy = createToy();
  const finger = toy.fingertip({ x: 50, y: 50, radius: 40, weight: 1, share: 1 }, 1, 20);
  finger.held = false;
  run(toy, 1 / 60, 0, 70);
  assert.ok(finger.lz + finger.rise < 0);
  run(toy, 0.15, 0, 70);
  assert.ok(finger.lz + finger.rise > 0);
});

test('a slap compresses immediately and snaps back ahead of the body', () => {
  const toy = createToy(), spot = { x: 50, y: 50, radius: 40, weight: 1, share: 1 };
  toy.slap(spot, spot, 65);
  run(toy, 1 / 60, 0, 70);
  assert.ok(toy.press[0] < -0.06 && toy.pulls[0].ly > 4);
  run(toy, 10 / 60, 0, 70);
  assert.ok(toy.press[0] > 0 && toy.wave[1] > 0);
  run(toy, 8, 0, 70);
  assert.equal(toy.press[0], 0);
});

test('slaps scale with force, build momentum on repeated taps and ring out', () => {
  const spot = { x: 20, y: 40, radius: 30, weight: 1, share: 1 };
  const kick = (force, hits) => {
    const toy = createToy();
    for (let i = 0; i < hits; i++) toy.slap(spot, { x: 40 }, force);
    run(toy, 0.1, 0, 70);
    const down = toy.wave[1];
    assert.ok(toy.wave[0] > 0 && toy.pulls.length === 1 && toy.pulls[0].ly > 0);
    run(toy, 0.2, 0, 70);
    assert.ok(toy.wave[1] < 0);
    run(toy, 8, 0, 70);
    assert.equal(toy.active, false);
    return down;
  };
  assert.ok(kick(100, 1) > kick(25, 1) * 2);
  assert.ok(kick(50, 2) > kick(50, 1));
  assert.ok(kick(100, 50) < 0.45);
});

test('lifting supports two sides, follows independent hands and rebounds on release', () => {
  const field = createField(100, 100), mask = new Uint8Array(10000), toy = createToy();
  stamp(mask, 100, 100, 50, 50, 50, 50, 40, 1, false);
  field.update(mask, SOFT);
  const [left, right] = toy.lift(field, paintAt(field, 50, 50));
  run(toy, 0.3, 0, 70);
  assert.ok(left.x < 50 && right.x > 50 && left.y > 50);
  assert.ok(left.lx > 0 && right.lx < 0 && left.ly < 0 && right.ly < 0 && toy.wave[1] < 0);
  left.tx = right.tx = 16;
  right.ty = 10;
  run(toy, 0.3, 0, 70);
  assert.ok(toy.wave[0] > 0 && left.ly < 0 && right.ly > 0);
  left.held = right.held = false;
  run(toy, 0.25, 0, 70);
  assert.ok(toy.wave[0] < 0);
  run(toy, 8, 0, 70);
  assert.equal(toy.active, false);
});

test('one lift carries separated and overlapping layers but leaves hidden and empty ones alone', () => {
  const layers = Array.from({ length: 16 }, (_, i) => {
    const field = createField(120, 60), mask = new Uint8Array(7200), x = i % 2 ? 90 : 30;
    if (i !== 14) stamp(mask, 120, 60, x, 30, x, 30, 24, 1, false);
    field.update(mask, SOFT, [x, 30]);
    return { field, toy: createToy(), hidden: i === 15 };
  });
  const [left, right] = liftLayers(layers, 30, 30);
  for (const { spot } of left) spot.held = false;
  for (const { spot } of right) spot.tx += 15;
  layers.forEach(({ toy }, i) => {
    run(toy, 0.3, 0, 70);
    if (i < 14) assert.ok(toy.wave[1] < 0 && toy.wave[0] > 0);
    else assert.equal(toy.active, false);
  });
});

test('optional squeeze brings visible layers together without changing a solo lift', () => {
  const layers = [[30, 30], [90, 60], [150, 30]].map(([x, y]) => {
    const field = createField(180, 90), mask = new Uint8Array(180 * 90);
    stamp(mask, 180, 90, x, y, x, y, 24, 1, false);
    field.update(mask, SOFT, [x, y]);
    return { field, toy: createToy() };
  });
  layers[2].hidden = true;
  const lift = (squeeze) => {
    for (const l of layers) l.toy.clear();
    liftLayers(layers, 30, 30, squeeze);
    return layers.map(({ toy }) => {
      run(toy, 0.3, 0, 70);
      return toy.wave.slice(0, 2);
    });
  };
  const free = lift(false), together = lift(true);
  assert.ok(Math.abs(free[0][0]) < 0.01 && Math.abs(free[1][0]) < 0.01);
  assert.ok(together[0][0] > 0.04 && together[1][0] < -0.04);
  assert.ok(together[0][1] < 0 && together[0][1] > free[0][1] && together[1][1] < free[1][1]);
  assert.ok(!layers[2].toy.active);
  layers[1].hidden = true;
  assert.deepEqual(lift(true), free.map((v, i) => i ? new Float32Array(2) : v));
});

test('rapid reversals keep the same trailing wave across uneven display frames', () => {
  const field = createField(100, 100), mask = new Uint8Array(10000);
  stamp(mask, 100, 100, 50, 50, 50, 50, 30, 1, false);
  field.update(mask, SOFT);
  const spot = paintAt(field, 50, 50), params = { spring: 70, floppy: 90 };
  for (const mode of ['grab', 'lift', 'slap', 'shake']) {
    const trace = (jitter) => {
      const toy = createToy(), rim = [];
      const grips = mode === 'grab' ? [toy.grab(spot)] : mode === 'lift' ? toy.lift(field, spot) : [];
      for (let i = 0; i < 90; i++) {
        const [x, y] = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(i / 4) % 4];
        for (const p of grips) { p.tx = x * 80; p.ty = y * 80; }
        if (mode === 'slap' && i % 6 === 0) toy.slap(paintAt(field, i % 12 ? 35 : 65, 50), field.body, 95);
        const speed = mode === 'shake' ? 15 : 0;
        toy.step(1 / 60 + (i % 2 ? jitter : -jitter), speed * x, speed * y, params);
        if (i % 2) rim.push(...toy.wave.slice(-2)); // frame pairs end at the same instant
      }
      return rim;
    };
    const even = trace(0), uneven = trace(0.0018);
    assert.ok(even.some((v) => Math.abs(v) > 0.01), mode);
    assert.ok(even.every((v, i) => Math.abs(v - uneven[i]) < 0.005), mode);
  }
});

test('a hand-driven bag hangs from the top and its filling trails the skin', () => {
  const field = createField(101, 101), mask = new Uint8Array(101 ** 2);
  stamp(mask, 101, 101, 50.5, 50.5, 50.5, 50.5, 44, 1, false);
  field.update(mask, SOFT, [50, 85]);
  const top = paintAt(field.live, 50, 25), bottom = paintAt(field.live, 50, 75);
  assert.ok(top.share > 0.1 * bottom.share && bottom.share > 1.2 * top.share);
  const toy = createToy();
  run(toy, 0.1, 6, 70);
  assert.ok(toy.wave[1] < 0 && toy.wave[0] < toy.roll && toy.roll < 0);
  toy.clear();
  toy.slap(bottom, bottom, 90);
  run(toy, 0.1, 0, 70);
  assert.ok(toy.stretch > 0.04);
  run(toy, 0.17, 0, 70);
  assert.ok(toy.wave[1] < 0 && toy.stretch > 0, 'filling still falling as skin rebounds');
  run(toy, 0.1, 0, 70);
  assert.ok(toy.stretch < 0, 'the bag widens as the filling rises');
});

test('long drags still respond at the far end and hard impacts turn without flat peaks', () => {
  const params = { spring: 70, floppy: 60 }, spot = { x: 0, y: 0, radius: 40, weight: 1, share: 1 };
  const grip = createToy(), p = grip.grab(spot);
  p.tx = 140;
  run(grip, 0.4, 0, 70);
  const near = p.lx;
  p.tx = 360;
  run(grip, 0.4, 0, 70);
  assert.ok(p.lx > near + 0.02 * spot.radius && p.lx < p.cap);
  for (const mode of ['slap', 'shake']) {
    const toy = createToy(), samples = [];
    if (mode === 'slap') toy.slap(spot, spot, 100);
    for (let i = 0; i < 36; i++) {
      toy.step(1 / 60, mode === 'shake' && i < 9 ? 45 : 0, 0, params);
      samples.push(toy.wave[mode === 'slap' ? 1 : 0]);
    }
    const peak = Math.max(...samples);
    assert.ok(peak > 0.3 && peak < 0.45, mode);
    assert.ok(samples.filter((v) => v > 0.9 * peak).length <= 5, mode);
    assert.ok(samples.slice(1).every((v, i) => Math.abs(v - samples[i]) < 0.13), mode);
  }
});

test('moving the pivot redirects all four live tools without repainting', () => {
  const field = createField(140, 100), mask = new Uint8Array(14000);
  stamp(mask, 140, 100, 45, 50, 95, 50, 36, 1, false);
  const { live } = field;
  for (const mode of ['grab', 'lift', 'slap', 'shake']) {
    const move = (x) => {
      field.update(mask, SOFT, [x + 0.5, 50.5]);
      const toy = createToy(), spot = paintAt(live, 70, 50);
      if (mode === 'grab') toy.grab(spot).ty = 55;
      if (mode === 'lift') liftLayers([{ field, toy }], 70, 50);
      if (mode === 'slap') toy.slap(spot, live.body, 90);
      run(toy, 0.1, mode === 'shake' ? 6 : 0, 70);
      const pose = addPoses(toy);
      return [45, 95].map((px) => Math.hypot(...shift(live, pose, px, 50)));
    };
    const left = move(45), right = move(95);
    assert.ok(left[0] > left[1] && right[1] > right[0], `${mode}: ${left} / ${right}`);
    assert.deepEqual(move(45), left);
  }
});

test('live weights follow focus changes and repainting without losing distant motion', () => {
  const field = createField(160, 100), mask = new Uint8Array(16000);
  const update = (focus) => field.update(mask, { soften: 0, focus }, [40, 50]);
  stamp(mask, 160, 100, 40, 50, 120, 50, 30, 1, false);
  update(0);
  const broad = paintAt(field.live, 100, 50).share;
  update(100);
  const focused = paintAt(field.live, 100, 50).share;
  assert.ok(focused > 0.5 && broad > focused);
  stamp(mask, 160, 100, 100, 50, 100, 50, 10, 1, true);
  update(100);
  assert.equal(paintAt(field.live, 100, 50), null);
  stamp(mask, 160, 100, 100, 50, 100, 50, 11, 0.4, false);
  update(100);
  const repainted = paintAt(field.live, 100, 50).share;
  assert.ok(repainted > 0 && repainted < focused / 2);
});

test('hands move distant paint even with a tightly focused edge pivot, without moving a cut', () => {
  const field = createField(160, 100), mask = new Uint8Array(16000);
  stamp(mask, 160, 100, 40, 50, 120, 50, 30, 1, false);
  stamp(mask, 160, 100, 80, 30, 80, 30, 5, 1, true);
  field.update(mask, { soften: 40, focus: 100 }, [18, 50]);
  const { live } = field, spot = paintAt(live, 40, 50);
  assert.ok(paintAt(field, 120, 50).share < 0.05);
  const far = paintAt(live, 120, 50).share;
  const peak = paintAt(live, 18, 50).share;
  assert.ok(far > 0.5 * peak && peak > far);
  for (const mode of ['grab', 'lift', 'slap', 'shake']) {
    const toy = createToy();
    if (mode === 'grab') toy.grab(spot).tx = 80;
    if (mode === 'lift') liftLayers([{ field, toy }], 40, 50);
    if (mode === 'slap') toy.slap(spot, live.body, 100);
    // The rim trails the centre, so their peaks occur on different frames.
    let centre = 0, distant = 0;
    run(toy, 0.4, mode === 'shake' ? 8 : 0, 70, () => {
      const pose = addPoses(toy);
      centre = Math.max(centre, Math.hypot(...shift(live, pose, 18, 50)));
      distant = Math.max(distant, Math.hypot(...shift(live, pose, 120, 50)));
      assert.deepEqual(shift(live, pose, 80, 30), [0, 0]);
      assert.deepEqual(shift(live, pose, 5, 50), [0, 0]);
    });
    assert.ok(centre > 2 && distant > 0.3 * centre && distant < 0.85 * centre, `${mode}: ${centre} / ${distant}`);
  }
  mask.fill(0);
  field.update(mask, SOFT);
  assert.equal(paintAt(live, 120, 50), null);
});

test('a pulled area follows, overshoots when released, wobbles, then rests', () => {
  const crossings = (spring) => {
    const toy = createToy(), p = toy.grab({ x: 100, y: 100, radius: 60, weight: 1, share: 0 });
    p.tx = 20;
    run(toy, 0.5, 0, spring);
    assert.ok(p.lx > 14 && p.lx <= 20);
    p.tx = 5000;
    run(toy, 0.5, 0, spring);
    assert.ok(p.lx < 1.6 * p.sigma, 'the shader folds the picture beyond this');
    p.held = false;
    let n = 0, was = p.lx;
    run(toy, 8, 0, spring, () => { if (p.lx * was < 0 && Math.abs(p.lx - was) > 0.5) n++; was = p.lx; });
    assert.equal(toy.active, false);
    return n;
  };
  assert.ok(crossings(70) >= 3);
  assert.ok(crossings(100) > crossings(0));
});

test('a replayed pull loops cleanly, reaches out and rebounds', () => {
  const w = 200, h = 150, mask = new Uint8Array(w * h), field = createField(w, h);
  field.update(mask, SOFT);
  assert.equal(samplePull(field), null);
  stamp(mask, w, h, 80, 75, 120, 75, 40, 1, false);
  field.update(mask, SOFT);
  const slow = { ...paintAt(field, 100, 75), path: [[0, 0, 0], [6, 25, 0]] }; // longer than any clip
  const jab = { ...slow, path: [[0, 0, 0], [0, 25, 0]] }; // no time at all
  for (const pull of [samplePull(field), slow, jab]) {
    for (const seconds of [1, 5]) {
      for (const spring of [0, 100]) {
        const n = 600, m = bakePull(pull, { spring, floppy: 50 }, seconds, n), l = m.map((p) => p.lx);
        let step = 0;
        for (let i = 1; i < n; i++) step = Math.max(step, Math.abs(l[i] - l[i - 1]));
        assert.ok(Math.abs(l[0] - l[n - 1]) <= step * 1.05);
        assert.ok(Math.abs(m[0].wave[0] - m[n - 1].wave[0]) < 0.03);
        assert.ok(Math.max(...l) > 10 && Math.min(...l) < -1);
        // Even a slow pull leaves more than half of the clip to the rebound
        assert.ok(l.indexOf(Math.max(...l)) < n * 0.55);
      }
    }
  }
  assert.equal(paintAt(field, 2, 2), null);
  assert.equal(paintAt(field, -1, 500), null);
});

test('dragging the picture leaves its contents behind, stopping throws them forward', () => {
  const toy = createToy();
  run(toy, 0.15, 3, 70);
  assert.ok(toy.wave[0] < -0.05);
  run(toy, 2, 3, 70); // steady speed: no force
  assert.ok(Math.abs(toy.wave[0]) < 0.05);
  run(toy, 0.15, 0, 70);
  assert.ok(toy.wave[0] > 0.05);
  run(toy, 8, 0, 70);
  assert.equal(toy.active, false);
});

test('GIF delays average out to exactly 15 fps', () => {
  const d = frameDelays(75, 15, 100);
  assert.equal(d.reduce((a, b) => a + b), 500);
  assert.deepEqual([...new Set(d)].sort(), [6, 7]);
});

test('a fine tap keeps its weight and the export bounds exclude the unpainted rim', () => {
  const mask = new Uint8Array(400 * 200), field = createField(400, 200);
  for (const weight of [0.05, 0.5, 1]) {
    stamp(mask, 400, 200, 30, 40, 30, 40, 1, weight, false);
    field.update(mask, { soften: 100, focus: 35 });
    assert.deepEqual(field.bounds, [29, 39, 31, 41]);
    assert.ok(Math.abs(paintAt(field, 30, 40).weight - weight) < 0.002);
    assert.ok(field.data[(40 * 400 + 30) * 4] > 0);
    stamp(mask, 400, 200, 30, 40, 30, 40, 1, weight, true);
    assert.ok(!mask.some(Boolean));
  }
});

test('lower brush hardness gives proportionally less movement; radius is unaffected', () => {
  const at = (hardness) => {
    const mask = new Uint8Array(100 * 80), field = createField(100, 80);
    stamp(mask, 100, 80, 50, 40, 50, 40, 20, hardness, false);
    field.update(mask, { soften: 0, focus: 40 });
    return field.data[(40 * 100 + 50) * 4] / field.radius;
  };
  assert.ok(Math.abs(at(1) - 1) < 0.03);
  assert.ok(Math.abs(at(0.3) - 0.3) < 0.01);
});

test('one pass of the eraser leaves nothing behind, whatever the hardness', () => {
  const w = 120, h = 90, mask = new Uint8Array(w * h), field = createField(w, h);
  for (const hardness of [0.05, 0.5, 1]) {
    stamp(mask, w, h, 30, 40, 90, 50, 15, 1, false);
    stamp(mask, w, h, 30, 40, 90, 50, 15, hardness, true);
    assert.ok(mask.every((v) => v === 0));
  }
  // Erasing half of a filled mask: softening must not bleed back over the cut
  mask.fill(255);
  stamp(mask, w, h, 60, 0, 60, h, 20, 0.05, true);
  field.update(mask, { soften: 100, focus: 0 });
  for (let i = 0; i < w * h; i++) if (!mask[i]) assert.equal(field.data[i * 4], 0);
  assert.ok(field.data[(45 * w + 12) * 4] > 0.8 * field.radius);
  assert.ok(field.data[(45 * w + 80) * 4] < 0.1 * field.radius); // and the cut has no hard step
});

test('image addresses: share links become files, non-addresses are refused', () => {
  assert.equal(imageUrl(' https://a.com/x.png?y=1 '), 'https://a.com/x.png?y=1');
  assert.equal(imageUrl('a.com/x.png'), 'https://a.com/x.png');
  assert.equal(imageUrl('https://drive.google.com/file/d/1AbC_-9/view?usp=sharing'), 'https://lh3.googleusercontent.com/d/1AbC_-9=w2048');
  assert.equal(imageUrl('https://www.dropbox.com/scl/fi/k/a.jpg?rlkey=z&dl=0'), 'https://dl.dropboxusercontent.com/scl/fi/k/a.jpg?rlkey=z&dl=0');
  for (const bad of ['', 'hello', 'two words', 'javascript:alert(1)', 'file:///c:/a.png', 'data:text/html,x']) assert.equal(imageUrl(bad), null);
});

test('equal paint gets lighter with distance on every side, even at minimum focus', () => {
  const field = createField(121, 121), mask = new Uint8Array(121 ** 2).fill(255);
  for (const focus of [0, 35, 100]) {
    field.update(mask, { soften: 0, focus }, [60.5, 60.5]);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const weight = (d) => paintAt(field, 60 + dx * d, 60 + dy * d).share;
      assert.ok(weight(0) > weight(15) && weight(15) > weight(30) && weight(30) > weight(50));
    }
  }
});

test('a pivot near any painted edge keeps the strongest movement on that side', () => {
  const w = 121, field = createField(w, w), mask = new Uint8Array(w * w);
  stamp(mask, w, w, 60.5, 60.5, 60.5, 60.5, 45, 1, false);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const weight = (d) => field.data[((60 + dy * d) * w + 60 + dx * d) * 4];
    for (const focus of [0, 35, 100]) {
      field.update(mask, { soften: 40, focus }, [60.5 + 36 * dx, 60.5 + 36 * dy]);
      assert.ok(weight(36) > 0.85 * field.radius && weight(36) > 3 * weight(0));
      assert.ok(weight(36) > weight(24) && weight(24) > weight(0));
      assert.ok(weight(42) < weight(30), 'less room towards the near edge');
      assert.equal(weight(45), 0);
    }
  }
  mask.fill(255);
  field.update(mask, { soften: 0, focus: 0 }, [4.5, 60.5]);
  assert.ok(paintAt(field, 4, 60).share > 2 * paintAt(field, 60, 60).share);
});

test('a firm stroke carries motion beyond its width without moving the peak off the pivot', () => {
  const w = 100, h = 180, field = createField(w, h), mask = new Uint8Array(w * h);
  const at = (y) => paintAt(field, 50, y).share;
  stamp(mask, w, h, 50, 40, 50, 140, 30, 0.5, false);
  field.update(mask, { soften: 40, focus: 35 }, [50, 40]);
  const softRatio = at(100) / at(40);
  stamp(mask, w, h, 50, 40, 50, 140, 30, 1, false);
  field.update(mask, { soften: 40, focus: 35 }, [50, 40]);
  assert.ok(at(40) > at(55) && at(55) > at(70) && at(70) > at(100));
  assert.ok(at(100) > 0.6 && at(100) / at(40) > softRatio);
  assert.ok(at(140) > 0.45 && at(165) < 0.2);
});

test('motion peaks at the centre, fades away from it, and follows it when it is moved', () => {
  const w = 160, h = 120, mask = new Uint8Array(w * h), field = createField(w, h);
  stamp(mask, w, h, 50, 60, 110, 60, 35, 1, false);
  const at = (x, y) => field.data[(y * w + x) * 4];
  for (const pivot of [[50, 60], [105, 50]]) {
    const [px, py] = pivot, inward = px < 80 ? 1 : -1;
    field.update(mask, { soften: 40, focus: 50 }, pivot);
    let last = Infinity;
    for (const d of [0, 15, 30, 45, 60]) { const v = at(px + inward * d, py); assert.ok(v < last, `${pivot} ${d}`); last = v; }
    const near = at(px + inward * 40, py);
    field.update(mask, { soften: 40, focus: 100 }, pivot);
    assert.ok(at(px + inward * 40, py) < near); // focus gathers it
    assert.ok(at(px, py) > 0.8 * field.radius); // close to a rim it gives way a little
  }
});

test('soft sways on, firm is soon done', () => {
  const late = (gel) => {
    const p = { ...rig({}), curves: impulse, gel, speed: 0.2 }, n = 600, table = bakeRig(p, loopInfo(p, 5, 15), n);
    return Math.max(...Array.from({ length: 300 }, (_, i) => Math.abs(poseRig(p, table, (200 + i) / n).wave[1])));
  };
  assert.ok(late(0) > 1.5 * late(100));
});

test('designed curves pass through their keys, close, and never overshoot', () => {
  for (const keys of [...Object.values(SHAPES), [[0.2, 0.5], [0.9, -1]], RIGS.jagged.curves.y]) {
    const lo = Math.min(...keys.map((k) => k[1])) - 1e-9, hi = Math.max(...keys.map((k) => k[1])) + 1e-9;
    for (const [at, v] of keys) assert.ok(Math.abs(curveAt(keys, at) - v) < 1e-9);
    assert.ok(Math.abs(curveAt(keys, 0) - curveAt(keys, 0.99999)) < 1e-2);
    for (let i = 0; i < 500; i++) { const v = curveAt(keys, i / 500); assert.ok(v >= lo && v <= hi); }
  }
});

/** Two round layers side by side (or as given), each with its own settings. */
function sideBySide(p, q, gap = 0, seconds = 3) {
  const w = 200, h = 120, r = 40;
  const bodies = [p, q].map((s, i) => {
    const mask = new Uint8Array(w * h), field = createField(w, h), x = 100 + (i ? 1 : -1) * (r + gap / 2);
    stamp(mask, w, h, x, 60, x, 60, r, 1, false);
    field.update(mask, { soften: 40, focus: s.focus }, [x, 55]);
    return { field, bump: s.bump ?? 100 };
  });
  const pairs = findPairs(bodies), n = 180;
  const poses = [p, q].map((s) => {
    const loop = loopInfo(s, seconds, 15), table = bakeRig(s, loop);
    return Array.from({ length: n }, (_, i) => poseRig(s, table, i / n + (s.late ?? 0) / loop.cycles));
  });
  const moves = poses.map((all, i) => all.map((pose) => moveOf(pose, bodies[i].field.body.span)));
  return { bodies, pairs, poses, n, table: pairs.length ? bakeKnocks(pairs, moves, seconds) : null };
}
const SIDEWAYS = { ...PRESETS.custom, inX: 100, inY: 0, speed: 1, power: 100 };

test('neighbours knock into each other, the rest of the picture does not', () => {
  const late = { ...SIDEWAYS, late: 0.5 };
  const { table, n } = sideBySide(SIDEWAYS, late);
  const at = (i, l, c) => table[(i * 2 + l) * 4 + c], all = Array.from({ length: n }, (_, i) => i);
  assert.ok(Math.min(...all.map((i) => at(i, 0, 0))) < -0.08, 'the left one is pushed left');
  assert.ok(Math.max(...all.map((i) => at(i, 1, 0))) > 0.08, 'the right one is pushed right');
  assert.ok(Math.max(...all.map((i) => at(i, 0, 2))) > 0.05, 'and both are pressed flat');
  for (const l of [0, 1]) for (const c of [0, 1, 2, 3]) {
    let step = 1e-4;
    for (const i of all.slice(1)) step = Math.max(step, Math.abs(at(i, l, c) - at(i - 1, l, c)));
    assert.ok(Math.abs(at(0, l, c) - at(n - 1, l, c)) <= step * 1.05, 'and it loops');
  }
  assert.equal(sideBySide(SIDEWAYS, late, 90).pairs.length, 0);
  assert.equal(sideBySide(SIDEWAYS, { ...late, bump: 0 }).pairs.length, 0);
  assert.equal(sideBySide(SIDEWAYS, late, -70).pairs.length, 0, 'one lies on top of the other');
  // Thrown up they get wide, so even two that move alike meet
  assert.ok(sideBySide(vertical, vertical).table.some((v) => Math.abs(v) > 0.02));
});

test('default wobbles are gentle and neither they nor strong rigs fold the picture', () => {
  const w = 160, h = 120;
  const shapes = {
    round: [[80, 60, 80, 60, 40]], wide: [[50, 60, 110, 60, 30]], strand: [[80, 20, 80, 100, 10]],
  };
  for (const [shape, strokes] of Object.entries(shapes)) {
    const mask = new Uint8Array(w * h), field = createField(w, h);
    for (const [x0, y0, x1, y1, r] of strokes) stamp(mask, w, h, x0, y0, x1, y1, r, 1, false);
    const [x0, y0] = strokes[0];
    for (const [name, p] of Object.entries({ ...PRESETS, ...RIGS })) {
      if (name === 'pull') continue;
      field.update(mask, { soften: 40, focus: p.focus }, [x0, y0]);
      const loop = loopInfo(p, 3, 15), table = p.links ? bakeRig(p, loop) : p.swingAxis ? null : bakeLoop(loop);
      let most = 0, flat = Infinity;
      for (let i = 0; i < loop.frames; i++) {
        const pose = p.swingAxis ? poseSwing(p, i / loop.frames)
          : p.links ? poseRig(p, table, i / loop.frames) : poseAt(p, table, i / loop.frames, loop.cycles);
        const shifted = ([dx, dy], x, y) => [x + dx, y + dy], move = (x, y) => shifted(shift(field, pose, x, y), x, y);
        for (let y = 2; y < h - 2; y += 2) {
          for (let x = 2; x < w - 2; x += 2) {
            const [ax, ay] = move(x, y), [bx, by] = move(x + 2, y), [cx, cy] = move(x, y + 2);
            most = Math.max(most, Math.hypot(ax - x, ay - y));
            flat = Math.min(flat, ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 4);
          }
        }
      }
      const travel = most / field.radius;
      if (name in PRESETS) assert.ok(travel > 0.015 && travel < 0.3, `${shape} ${name} moves ${travel}`);
      else assert.ok(travel > 0.3, `${shape} ${name} moves ${travel}`);
      assert.ok(flat > 0, `${shape} ${name} folds: ${flat}`);
    }
  }
});

test('knocking together folds nothing either', () => {
  for (const [p, q] of [[SIDEWAYS, { ...SIDEWAYS, late: 0.5 }], [vertical, vertical], [RIGS.jagged, { ...RIGS.jagged, late: 0.3 }], [SIDEWAYS, { ...PRESETS.custom, late: 0.2 }]]) {
    for (const gap of [0, -20]) {
      const { bodies, poses, table, n } = sideBySide(p, q, gap), { w, h } = bodies[0].field;
      let flat = Infinity;
      for (let i = 0; i < n; i += 3) {
        const now = [0, 1].map((l) => addPoses(poses[l][i], knockAt(table, 2, l, i / n)));
        const move = (x, y) => bodies.reduce(([ax, ay], { field }, l) => { const [dx, dy] = shift(field, now[l], x, y); return [ax + dx, ay + dy]; }, [x, y]);
        for (let y = 2; y < h - 2; y += 2) for (let x = 2; x < w - 2; x += 2) {
          const [ax, ay] = move(x, y), [bx, by] = move(x + 2, y), [cx, cy] = move(x, y + 2);
          flat = Math.min(flat, ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 4);
        }
      }
      assert.ok(flat > 0, `gap ${gap} folds: ${flat}`);
    }
  }
});

test('separate blobs keep separate centres', () => {
  const w = 120, h = 60, mask = new Uint8Array(w * h), field = createField(w, h);
  stamp(mask, w, h, 25, 30, 25, 30, 12, 1, false);
  stamp(mask, w, h, 95, 30, 95, 30, 12, 1, false);
  field.update(mask, SOFT);
  for (const x of [25, 95]) assert.ok(Math.abs(field.data[(30 * w + x) * 4 + 1]) < 0.1 * field.radius);
  mask.fill(0);
  field.update(mask, SOFT);
  assert.equal(field.bounds, null);
});

test('blur keeps total weight in place on a non-square mask', () => {
  const w = 90, h = 50, mask = new Uint8Array(w * h), field = createField(w, h);
  stamp(mask, w, h, 60, 20, 60, 20, 8, 1, false);
  field.update(mask, { soften: 100, focus: 0 });
  let best = 0;
  for (let i = 0; i < w * h; i++) if (field.data[i * 4] > field.data[best * 4]) best = i;
  assert.ok(Math.abs((best % w) - 60) <= 1 && Math.abs(Math.floor(best / w) - 20) <= 1);
});

test('output size is even and never upscaled', () => {
  assert.deepEqual(fitSize(1024, 683, 720), [720, 480]);
  assert.deepEqual(fitSize(300, 200, 1080), [300, 200]);
});

test('muxed WebP has consistent chunk sizes', async () => {
  const still = new Uint8Array([...'RIFF\0\0\0\0WEBPVP8 '].map((c) => c.charCodeAt(0)).concat([3, 0, 0, 0, 1, 2, 3, 0]));
  const frame = { data: still, x: 0, y: 0, w: 10, h: 8, duration: 67 };
  const u8 = new Uint8Array(await muxWebP(10, 8, [frame, { ...frame, x: 2, w: 8 }], false).arrayBuffer());
  const view = new DataView(u8.buffer);
  assert.equal(view.getUint32(4, true), u8.length - 8);
  const ids = [];
  let o = 12;
  while (o < u8.length) {
    ids.push(String.fromCharCode(...u8.subarray(o, o + 4)));
    if (ids.at(-1) === 'ANIM') assert.equal(view.getUint16(o + 12, true), 0);
    o += 8 + view.getUint32(o + 4, true);
  }
  assert.equal(o, u8.length);
  assert.deepEqual(ids, ['VP8X', 'ANIM', 'ANMF', 'ANMF']);
});
