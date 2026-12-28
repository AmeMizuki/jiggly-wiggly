// Editor for one closed curve: tap to add a point, drag to move it, Delete or the button to remove it.
import { MAX_KEYS, curveAt } from './core.js';

const APART = 0.04; // points this close in time would be a jump
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v) => Math.round(v * 100) / 100;

/** get() returns the keys being edited, set(keys) takes a changed copy, label(v) names a point for screen readers. */
export function createCurveEditor(host, { get, set, label, selected }) {
  let at = -1; // the selected point
  host.innerHTML = '<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="zero" d="M0 50H100M25 0V100M50 0V100M75 0V100"/><path/><line y1="0" y2="100"/></svg>';
  const [, line] = host.querySelectorAll('path'), cursor = host.querySelector('line');
  const dots = () => [...host.querySelectorAll('button')];

  function show() {
    const keys = get();
    at = Math.min(at, keys.length - 1);
    line.setAttribute('d', Array.from({ length: 101 }, (_, i) => `${i ? 'L' : 'M'}${i} ${(50 - 44 * curveAt(keys, i / 100)).toFixed(1)}`).join(''));
    while (dots().length > keys.length) dots().at(-1).remove();
    while (dots().length < keys.length) host.append(Object.assign(document.createElement('button'), { type: 'button' }));
    dots().forEach((dot, i) => {
      const [t, v] = keys[i];
      dot.style.left = `${t * 100}%`;
      dot.style.top = `${50 - 44 * v}%`;
      dot.classList.toggle('on', i === at);
      dot.setAttribute('aria-label', label(t, v));
    });
    selected(keys[at], at >= 0 && keys.length > 1);
  }
  /** Moves a point, held between its neighbours. */
  function move(i, t, v) {
    const keys = get().map((k) => [...k]);
    const lo = i ? keys[i - 1][0] + APART : Math.max(0, keys.at(-1)[0] + APART - 1);
    const hi = i < keys.length - 1 ? keys[i + 1][0] - APART : Math.min(0.99, 1 - APART + keys[0][0]);
    keys[i] = [round(clamp(t, lo, hi)), round(clamp(v, -1, 1))];
    set(keys);
  }
  function remove() {
    if (at < 0 || get().length < 2) return;
    const keys = get().filter((_, i) => i !== at);
    at = Math.min(at, keys.length - 1);
    set(keys);
    dots()[at].focus();
  }
  const point = (e) => {
    const r = host.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, clamp((0.5 - (e.clientY - r.top) / r.height) / 0.44, -1, 1)];
  };

  let held = null;
  host.addEventListener('pointerdown', (e) => {
    if (e.button || held !== null) return;
    e.preventDefault();
    const [t, v] = point(e), keys = get(), wide = host.clientWidth, near = e.pointerType === 'touch' ? 24 : 12;
    const off = keys.map(([kt, kv]) => Math.hypot((kt - t) * wide, (kv - v) * 0.44 * host.clientHeight));
    const i = off.indexOf(Math.min(...off));
    if (off[i] <= near) at = i;
    else {
      // Where there is no room for another point, the nearest one comes instead
      const free = keys.length < MAX_KEYS && keys.every(([kt]) => Math.abs(kt - t) >= APART && Math.abs(kt - t) <= 1 - APART);
      if (free) {
        const next = [...keys, [round(clamp(t, 0, 0.99)), round(v)]].sort((a, b) => a[0] - b[0]);
        at = next.findIndex(([kt]) => kt === round(clamp(t, 0, 0.99)));
        set(next);
      } else { at = i; move(i, t, v); }
    }
    held = e.pointerId;
    host.setPointerCapture(held);
    show();
    dots()[at].focus();
  });
  host.addEventListener('pointermove', (e) => { if (e.pointerId === held) move(at, ...point(e)); });
  for (const type of ['pointerup', 'pointercancel']) host.addEventListener(type, (e) => { if (e.pointerId === held) held = null; });
  host.addEventListener('focusin', (e) => { const i = dots().indexOf(e.target); if (i >= 0 && i !== at) { at = i; show(); } });
  host.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.05], ArrowDown: [0, -0.05] }[e.key];
    if (by) { const [t, v] = get()[at]; move(at, t + by[0], v + by[1]); }
    else if (e.key === 'Delete' || e.key === 'Backspace') remove();
    else return;
    e.preventDefault();
    e.stopPropagation(); // elsewhere Delete clears the paint
  });
  return {
    show, remove,
    moveSelected(t, v) { if (at >= 0) move(at, t, v); },
    deselect() { at = -1; },
    cursor(t) { for (const end of ['x1', 'x2']) cursor.setAttribute(end, t * 100); },
  };
}
