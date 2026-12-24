import test from 'node:test';
import assert from 'node:assert/strict';
import { imageUrl } from '../src/source.js';
import {
  PRESETS, SHAPES, WAVE, addPoses, bakeLoop, bakeRig, createField, curveAt, fitSize, frameDelays, loopInfo, muxWebP, poseAt, poseRig, rigAt, stamp,
} from '../src/core.js';
import { bakeKnocks, findPairs, knockAt, moveOf } from '../src/contact.js';
import { bakePull, createToy, paintAt, pullBounds, samplePull } from '../src/toy.js';

/** The vertex shader, in JS: how far one layer moves a texel. */
function shift(field, { wave, swell, roll, stretch, press }, x, y) {
  const o = (y * field.w + x) * 4, A = field.data[o];
  if (!A) return [0, 0];
  const qx = field.data[o + 1] / A, qy = field.data[o + 2] / A;
  const s = Math.min(Math.hypot(qx, qy) / 1.5, 1) * (WAVE - 1), k = Math.min(Math.floor(s), WAVE - 2), f = s - k;
  const mx = wave[k * 2] * (1 - f) + wave[k * 2 + 2] * f, my = wave[k * 2 + 1] * (1 - f) + wave[k * 2 + 3] * f;
  const far = Math.max(1, Math.hypot(qx, qy)), ex = qx / far, ey = qy / far, ahead = ex * mx + ey * my, e2 = ex * ex + ey * ey;
  return [
    A * (mx - 0.6 * (mx * e2 - ex * ahead) + 0.3 * mx * ahead + ey * roll * 0.35 - ex * (1 - 0.6 * ey) * stretch + ex * swell - press[0] * ex - press[1] * ey),
    A * (my - 0.6 * (my * e2 - ey * ahead) + 0.3 * my * ahead - ex * roll * 0.35 + ey * stretch + ey * swell - press[1] * ex + press[0] * ey),
  ];
}

const LINK = { length: 5, mobility: 0.9, reaction: 1, settle: 1 };
const rig = (change, count = 1, body = {}) => ({ ...PRESETS.bounce, ...body, links: Array(count).fill({ ...LINK, ...change }) });
const RIGS = {
  run: PRESETS.run, bounce: PRESETS.bounce, custom: PRESETS.custom,
  soft: { ...PRESETS.bounce, gel: 0 }, firm: { ...PRESETS.bounce, gel: 100 },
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
    const n = 600, table = bakeRig(p, loopInfo({ ...p, speed: 0.2 }, 5, 15), n), y = Array.from({ length: n }, (_, i) => rigAt(table, p.links.length, i / n)[3 + 2 * p.links.length]); // y of the last pendulum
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

test('every other preset loops seamlessly within the 5 s / 15 fps cap', () => {
  const lowest = { ...PRESETS.swing, speed: 0.2, damping: 1 };
  for (const [name, p] of Object.entries({ ...PRESETS, lowest })) {
    if (p.links) continue;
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

test('a replayed pull loops cleanly, reaches out, rebounds, and stays inside its bounds', () => {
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
        const [x0, , x1] = pullBounds(m, field);
        assert.ok(x0 <= field.bounds[0] && x1 >= field.bounds[2] && x0 >= 0 && x1 <= w);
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
    const p = { ...rig({}), gel, speed: 0.2 }, n = 600, table = bakeRig(p, loopInfo(p, 5, 15), n);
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
const SIDEWAYS = { ...PRESETS.run, inX: 100, power: 100 };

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
  assert.ok(sideBySide(PRESETS.bounce, PRESETS.bounce).table.some((v) => Math.abs(v) > 0.02));
});

test('default wobbles are big enough to see and never fold the picture', () => {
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
      const loop = loopInfo(p, 3, 15), table = p.links ? bakeRig(p, loop) : bakeLoop(loop);
      let most = 0, flat = Infinity;
      for (let i = 0; i < loop.frames; i++) {
        const pose = p.links ? poseRig(p, table, i / loop.frames) : poseAt(p, table, i / loop.frames, loop.cycles);
        const shifted = ([dx, dy], x, y) => [x + dx, y + dy], move = (x, y) => shifted(shift(field, pose, x, y), x, y);
        for (let y = 2; y < h - 2; y += 2) {
          for (let x = 2; x < w - 2; x += 2) {
            const [ax, ay] = move(x, y), [bx, by] = move(x + 2, y), [cx, cy] = move(x, y + 2);
            most = Math.max(most, Math.hypot(ax - x, ay - y));
            flat = Math.min(flat, ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 4);
          }
        }
      }
      assert.ok(most > (name === 'breathe' ? 0.15 : 0.3) * field.radius, `${shape} ${name} moves ${most / field.radius}`);
      assert.ok(flat > 0, `${shape} ${name} folds: ${flat}`);
    }
  }
});

test('knocking together folds nothing either', () => {
  for (const [p, q] of [[SIDEWAYS, { ...SIDEWAYS, late: 0.5 }], [PRESETS.bounce, PRESETS.bounce], [RIGS.jagged, { ...RIGS.jagged, late: 0.3 }], [PRESETS.run, { ...PRESETS.custom, late: 0.2 }]]) {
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
      assert.ok(flat > 0, `gap ${gap} ${p.move ?? 'other'} folds: ${flat}`);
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
    o += 8 + view.getUint32(o + 4, true);
  }
  assert.equal(o, u8.length);
  assert.deepEqual(ids, ['VP8X', 'ANIM', 'ANMF', 'ANMF']);
});
