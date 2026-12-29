import { frameDelays, muxWebP } from './core.js';
import { Renderer } from './renderer.js';

// Lets the UI repaint between frames. setTimeout would be throttled to 1/s in a background tab.
const channel = new MessageChannel();
const breathe = () => new Promise((resolve) => {
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(0);
});

/**
 * Renders one repeating clip, including any rest frames.
 * job: { format, width, height, frames, fps, posesOf, bounds, image, fields, alpha, signal, onProgress }
 * posesOf(i) is what the preview draws for frame i; bounds are the texels that ever change.
 * ponytail: encodes on the main thread, yielding per frame; move to a worker if long exports feel sluggish.
 */
export async function exportClip(job) {
  const { width, height, frames, posesOf, signal } = job;
  const gl = document.createElement('canvas');
  gl.width = width;
  gl.height = height;
  const renderer = new Renderer(gl);
  try {
    renderer.setImage(job.image);
    job.fields.forEach((field, i) => renderer.setField(i, field));
    const eachFrame = async (encode) => {
      for (let i = 0; i < frames; i++) {
        renderer.draw(posesOf(i));
        await encode(i, gl);
        job.onProgress((i + 1) / frames);
        await breathe();
        signal.throwIfAborted();
      }
    };
    return await { gif, webp, webm }[job.format](job, eachFrame);
  } finally {
    renderer.dispose();
  }
}

/** Decode the actual capture (including pan and zoom), not the current preset or paint. */
export async function exportRecording({ url, seconds, format, fps, signal, onProgress }) {
  const video = document.createElement('video');
  video.muted = video.playsInline = true;
  const waitFor = (event) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const done = () => {
      video.onerror = video[event] = null;
      signal.removeEventListener('abort', done);
      if (signal.aborted || video.error) reject(signal.reason ?? video.error);
      else resolve();
    };
    signal.addEventListener('abort', done);
    video.onerror = video[event] = done;
  });
  try {
    video.src = url;
    await waitFor('onloadeddata');
    // MediaRecorder's WebM often has no duration header. Use the capture clock then.
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : seconds;
    const frames = Math.max(1, Math.round(duration * fps));
    const job = { width: video.videoWidth, height: video.videoHeight, frames, fps: frames / Math.max(duration, 1 / fps), alpha: false };
    return await { gif, webp }[format](job, async (encode) => {
      for (let i = 0; i < frames; i++) {
        signal.throwIfAborted();
        // Even at t=0, loadeddata can precede a drawable frame. GIF builds its palette from it.
        video.currentTime = i / job.fps;
        await waitFor('onseeked');
        await encode(i, video);
        onProgress((i + 1) / frames);
      }
    });
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}

function readable(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d', { willReadFrequently: true });
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => v * 0.9 - 6.75);

/** Ordered dither: hides 256-colour banding, and unlike error diffusion it does not crawl between frames. */
function dither(data, width) {
  for (let i = 0; i < data.length; i += 4) {
    const p = i >> 2, d = BAYER[((((p / width) | 0) & 3) << 2) | ((p % width) & 3)];
    data[i] += d;
    data[i + 1] += d;
    data[i + 2] += d;
  }
}

async function gif({ width, height, frames, fps, alpha }, eachFrame) {
  const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
  const ctx = readable(width, height);
  const delays = frameDelays(frames, fps, 100);
  const out = GIFEncoder();
  let palette, clear, prev;
  await eachFrame((i, canvas) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(canvas, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    // One palette for the whole clip: warping adds no new colours, and it can't flicker.
    if (!palette) {
      palette = quantize(data, 255);
      clear = palette.length;
      palette.push([0, 0, 0]);
    }
    dither(data, width);
    const index = applyPalette(data, palette.slice(0, clear));
    let frame = index;
    if (alpha) {
      for (let k = 0; k < index.length; k++) if (data[k * 4 + 3] < 128) index[k] = clear;
    } else if (prev) {
      // Pixels that did not change become transparent, which compresses to almost nothing
      frame = index.map((v, k) => (v === prev[k] ? clear : v));
    }
    prev = index;
    out.writeFrame(frame, width, height, {
      palette: i ? null : palette,
      delay: delays[i] * 10,
      repeat: 0,
      transparent: true,
      transparentIndex: clear,
      dispose: alpha ? 2 : 1,
    });
  });
  out.finish();
  return new Blob([out.bytesView()], { type: 'image/gif' });
}

async function webp({ width, height, frames: count, fps, alpha, fields, bounds: b }, eachFrame) {
  const delays = frameDelays(count, fps, 1000);
  // Only preset loops have a fixed moving rectangle. Recordings can move the whole picture.
  let x = 0, y = 0, w = width, h = height;
  if (b) {
    const sx = width / fields[0].w, sy = height / fields[0].h;
    x = Math.max(0, Math.floor((b[0] - 1) * sx / 2) * 2);
    y = Math.max(0, Math.floor((b[1] - 1) * sy / 2) * 2);
    w = Math.min(width, Math.ceil((b[2] + 1) * sx)) - x;
    h = Math.min(height, Math.ceil((b[3] + 1) * sy)) - y;
  }
  const full = readable(width, height), part = w === width && h === height ? full : readable(w, h);
  const frames = [];
  await eachFrame(async (i, canvas) => {
    const rect = i ? { x, y, w, h } : { x: 0, y: 0, w: width, h: height };
    const ctx = i ? part : full;
    ctx.clearRect(0, 0, rect.w, rect.h);
    ctx.drawImage(canvas, -rect.x, -rect.y);
    frames.push({ ...rect, duration: delays[i], data: await stillWebP(ctx, rect.w, rect.h) });
  });
  return muxWebP(width, height, frames, alpha);
}

async function stillWebP(ctx, w, h) {
  const blob = await new Promise((resolve) => ctx.canvas.toBlob(resolve, 'image/webp', 0.86));
  if (blob?.type === 'image/webp') return new Uint8Array(await blob.arrayBuffer());
  // Safari silently hands back PNG, so bring our own encoder there
  const { default: encode } = await import('@jsquash/webp/encode.js');
  return new Uint8Array(await encode(ctx.getImageData(0, 0, w, h), { quality: 86 }));
}

async function webm({ width, height, fps, alpha }, eachFrame) {
  const { Output, WebMOutputFormat, BufferTarget, CanvasSource, QUALITY_VERY_HIGH, getFirstEncodableVideoCodec } =
    await import('mediabunny');
  const codec = globalThis.VideoEncoder &&
    await getFirstEncodableVideoCodec(['vp9', 'vp8'], { width, height, quality: QUALITY_VERY_HIGH });
  if (!codec) throw Object.assign(new Error('no WebM encoder'), { code: 'noWebm' });

  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  let source;
  try {
    await eachFrame(async (i, canvas) => {
      if (!source) {
        source = new CanvasSource(canvas, { codec, quality: QUALITY_VERY_HIGH, alpha: alpha ? 'keep' : 'discard' });
        output.addVideoTrack(source, { frameRate: fps });
        await output.start();
      }
      await source.add(i / fps, 1 / fps);
    });
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return new Blob([output.target.buffer], { type: 'video/webm' });
}
