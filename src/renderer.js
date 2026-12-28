import { MAX_LAYERS, WAVE } from './core.js';
import { MAX_PULLS } from './toy.js';

// The picture is a fine mesh whose points are pushed around; what lies between them stretches.
const VERT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray fields;     // see createField() in core.js, one slice per layer
uniform vec2 fieldSize, grid;
uniform int layers;
uniform vec2 wave[${MAX_LAYERS * WAVE}];
uniform vec4 shape[${MAX_LAYERS}];       // swell, roll, stretch, cross-axis coupling
uniform vec2 press[${MAX_LAYERS}];
uniform int pullCount;
uniform vec4 pullSpot[${MAX_PULLS}];     // where it was grabbed, sigma, layer
uniform vec2 pullSkin[${MAX_PULLS}];
out vec2 uv;

void main() {
  int row = int(grid.x) + 3;
  vec2 g = vec2(gl_VertexID % row, gl_VertexID / row) - 1.0;
  vec2 rest = clamp(g / grid, 0.0, 1.0);
  // One extra ring carries the mirrored picture, so moving its edge inwards uncovers no gap
  uv = rest + 0.5 * (step(grid + 0.5, g) - step(g, vec2(-0.5)));

  vec2 d = vec2(0.0);
  for (int i = 0; i < layers; i++) {
    vec4 f = textureLod(fields, vec3(rest, i), 0.0);
    if (f.x < 0.001) continue;
    vec2 q = f.yz / f.x;
    float s = min(length(q) / 1.5, 1.0) * ${WAVE - 1}.0;
    int k = min(int(s), ${WAVE - 2});
    vec2 m = mix(wave[i * ${WAVE} + k], wave[i * ${WAVE} + k + 1], s - float(k));
    // A soft weight held along its top, see rigPose() in core.js. Mirrored in test/core.test.js
    vec2 e = q / max(1.0, length(q));
    float ahead = dot(e, m);
    float crossAxis = shape[i].w;
    d += f.x * (m
      - 0.6 * (m * e.yx * e.yx - crossAxis * m.yx * e.x * e.y)
      + 0.3 * m * ahead
      + vec2(e.y, -crossAxis * e.x) * shape[i].y * 0.35
      + vec2(-crossAxis * e.x * (1.0 - 0.6 * e.y), e.y) * shape[i].z
      + e * shape[i].x
      - mat2(press[i].x, press[i].y, press[i].y, -press[i].x) * e); // flat where another layer pushes, wider across
    // Keep the grab on its own layer and let it go gently at the painted rim.
    for (int j = 0; j < pullCount; j++) {
      vec4 spot = pullSpot[j];
      if (int(spot.w) != i) continue;
      vec2 r = (rest * fieldSize - spot.xy) / spot.z;
      d += pullSkin[j] * exp(-0.5 * dot(r, r)) * min(1.0, 0.6 * f.x / spot.z);
    }
  }
  vec2 p = uv + d / fieldSize;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
in vec2 uv;
out vec4 color;
uniform sampler2D image;
uniform sampler2DArray fields;
uniform int layers, current;
uniform vec4 tone[${MAX_LAYERS}];        // colour, and 1 / radius or 0 when hidden
uniform float overlay, time, dpr;
uniform vec2 viewport;

void main() {
  // Test the destination, not the mesh's moving UV. A triangle can span a small erased hole.
  vec2 rest = vec2(gl_FragCoord.x, viewport.y - gl_FragCoord.y) / viewport;
  ivec2 at = ivec2(rest * vec2(textureSize(fields, 0).xy));
  bool painted = false;
  for (int i = 0; i < layers; i++) {
    if ((current < 0 || tone[i].w > 0.0) && texelFetch(fields, ivec3(at, i), 0).w > 0.0) {
      painted = true;
      break;
    }
  }
  // Keep mip selection independent of neighbouring deformed triangles outside the mask.
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  color = painted ? textureGrad(image, uv, dx, dy)
                  : textureGrad(image, rest, vec2(1.0 / viewport.x, 0.0), vec2(0.0, -1.0 / viewport.y));
  if (overlay <= 0.0) return;

  // Painted weight, before focus and edge softening. Match the brush scale in style.css.
  float lit = 0.0;
  vec3 veil = color.rgb;
  for (int i = 0; i < layers; i++) {
    if (tone[i].w == 0.0) continue;
    float weight = texelFetch(fields, ivec3(at, i), 0).w;
    if (weight == 0.0) continue;
    lit = max(lit, i == current ? 1.0 : 0.6);
    if (i == current) {
      vec3 ramp = mix(vec3(0.04, 0.42, 1.0), vec3(0.1, 0.9, 0.7), min(1.0, weight * 2.0));
      ramp = mix(ramp, vec3(1.0, 0.65, 0.0), max(0.0, weight * 2.0 - 1.0));
      veil = mix(color.rgb, ramp, 0.58);
    } else if (lit < 1.0) veil = mix(veil, tone[i].rgb, 0.4);
  }
  vec3 grey = vec3(dot(color.rgb, vec3(0.3, 0.59, 0.11)));
  vec4 dark = vec4(mix(grey, color.rgb, 0.12) * 0.4, max(color.a, 0.55));
  color = mix(color, mix(dark, vec4(veil, max(color.a, 0.55)), lit), overlay);

  vec2 border = min(rest, 1.0 - rest) * viewport;
  for (int i = 0; i < layers; i++) {
    vec4 f = texture(fields, vec3(rest, i));
    float shown = overlay * step(1e-6, tone[i].w);
    float rim = max(1.0 - smoothstep(0.6, 1.4, abs(f.w - 0.02) / max(fwidth(f.w), 1e-4) / dpr),
                    step(0.02, f.w) * (1.0 - step(2.5 * dpr, min(border.x, border.y))));
    vec3 line = tone[i].rgb;
    if (i == current) {
      // Thin steps at a third and two thirds of the motion, running dashes around the outside
      float lv = f.x * tone[i].w * 3.0;
      float steps = (1.0 - smoothstep(0.5, 1.5, abs(fract(lv - 0.5) - 0.5) / max(fwidth(lv), 1e-4) / dpr))
                  * step(0.5, lv) * step(lv, 2.5) * smoothstep(0.0005, 0.003, fwidth(lv));
      color = mix(color, vec4(1.0), shown * steps * 0.6);
      line = mix(line, vec3(1.0), smoothstep(0.42, 0.5, abs(fract((gl_FragCoord.x + gl_FragCoord.y) / (14.0 * dpr) - time) - 0.5) * 2.0));
    }
    color = mix(color, vec4(line, 1.0), shown * rim);
  }
}`;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { antialias: false, depth: false });
    if (!gl) throw new Error('WebGL2 unavailable');
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getProgramInfoLog(program) || 'shader link failed');
    }
    gl.useProgram(program);
    this.loc = (name) => (this.loc[name] ??= gl.getUniformLocation(program, name));
    gl.uniform1i(this.loc('image'), 0);
    gl.uniform1i(this.loc('fields'), 1);
    this.image = gl.createTexture();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  }

  setImage(source) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.image);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  #resize(w, h) {
    const gl = this.gl;
    this.size = `${w}x${h}`;
    gl.deleteTexture(this.fields);
    this.fields = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.fields);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, w, h, MAX_LAYERS);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, side, gl.CLAMP_TO_EDGE);
    for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, f, gl.LINEAR);

    const cols = Math.ceil(w / 2), rows = Math.ceil(h / 2), across = cols + 3;
    const index = new Uint32Array((cols + 2) * (rows + 2) * 6);
    let o = 0;
    for (let y = 0; y < rows + 2; y++) {
      for (let x = 0; x < cols + 2; x++) {
        const i = y * across + x;
        index.set([i, i + 1, i + across, i + 1, i + across + 1, i + across], o);
        o += 6;
      }
    }
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    this.count = index.length;
    gl.uniform2f(this.loc('fieldSize'), w, h);
    gl.uniform2f(this.loc('grid'), cols, rows);
  }

  setField(i, field) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    if (this.size !== `${field.w}x${field.h}`) this.#resize(field.w, field.h);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, field.w, field.h, 1, gl.RGBA, gl.FLOAT, field.data);
  }

  /**
   * poses: one per layer, see addPoses() in core.js, in the order of setField().
   * marks shows the painted areas: { amount 0..1, time, current, tones: [r,g,b, 1/radius or 0] per layer }
   */
  draw(poses, marks = null) {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform1i(this.loc('layers'), poses.length);
    const wave = new Float32Array(MAX_LAYERS * WAVE * 2), shape = new Float32Array(MAX_LAYERS * 4), press = new Float32Array(MAX_LAYERS * 2);
    poses.forEach((p, i) => {
      wave.set(p.wave, i * WAVE * 2);
      shape.set([p.swell, p.roll, p.stretch, p.coupling], i * 4);
      press.set(p.press, i * 2);
    });
    gl.uniform2fv(this.loc('wave'), wave);
    gl.uniform4fv(this.loc('shape'), shape);
    gl.uniform2fv(this.loc('press'), press);
    let count = 0;
    for (let i = 0; i < poses.length && count < MAX_PULLS; i++) {
      for (const p of poses[i].pulls) {
        gl.uniform4f(this.loc(`pullSpot[${count}]`), p.x, p.y, p.sigma, i);
        gl.uniform2f(this.loc(`pullSkin[${count}]`), p.lx, p.ly);
        if (++count === MAX_PULLS) break;
      }
    }
    gl.uniform1i(this.loc('pullCount'), count);
    gl.uniform2f(this.loc('viewport'), this.canvas.width, this.canvas.height);
    gl.uniform1f(this.loc('overlay'), marks?.amount ?? 0);
    gl.uniform1i(this.loc('current'), marks?.current ?? -1);
    if (marks) gl.uniform4fv(this.loc('tone'), marks.tones.flat());
    if (marks?.amount) {
      gl.uniform1f(this.loc('time'), marks.time);
      gl.uniform1f(this.loc('dpr'), globalThis.devicePixelRatio || 1);
    }
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
  }

  dispose() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
