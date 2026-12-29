// The 3D view: the print, cut at the current layer, next to the filament it has flushed so far.

const MAX_BLOBS = 1200;

const MODEL_VS = `#version 300 es
in vec3 at;
uniform mat4 view;
uniform vec3 light;
uniform float cut, shadow;
out vec3 world;
void main() {
  world = at;
  vec3 p = at;
  if (shadow > 0.5) { p.z = min(p.z, cut); p = vec3(p.xy - light.xy * p.z / light.z, 0.0); }
  gl_Position = view * vec4(p, 1.0);
}`;
const MODEL_FS = `#version 300 es
precision highp float;
in vec3 world;
uniform vec3 colour, light, eye;
uniform float cut, top, shadow;
out vec4 result;
void main() {
  if (shadow > 0.5) { result = vec4(0.05, 0.14, 0.11, 0.2); return; }
  if (world.z > cut) discard;
  vec3 base = colour * 0.9 + 0.075;
  vec3 n = normalize(cross(dFdx(world), dFdy(world)));
  vec3 toEye = normalize(eye - world);
  if (dot(n, toEye) < 0.0) n = -n;
  // Seen through the cut, the inside is painted flat so the print looks solid.
  if (!gl_FrontFacing && cut < top) { result = vec4(base * 0.97, 1.0); return; }
  float key = max(dot(n, light), 0.0);
  float sky = 0.5 + 0.5 * n.z;
  float shine = pow(max(dot(n, normalize(light + toEye)), 0.0), 28.0) * 0.12;
  result = vec4(base * (0.36 + 0.24 * sky + 0.5 * key) + shine, 1.0);
}`;
const BLOB_VS = `#version 300 es
in vec3 at;
in vec4 place;
in vec4 tint;
uniform mat4 view;
uniform vec3 light;
uniform float shown, shadow;
out vec3 normal;
out vec3 colour;
void main() {
  float age = clamp((shown - float(gl_InstanceID)) / 5.0, 0.0, 1.0);
  float a = tint.w, c = cos(a), s = sin(a);
  // A lumpy, slightly squashed ball, different for each blob.
  float lump = 1.0 + 0.13 * sin(at.x * 5.0 + a * 7.0) * sin(at.y * 4.0 + a) + 0.1 * sin(at.z * 6.0 + a * 3.0);
  vec3 p = at * lump * vec3(1.12, 0.98, 0.88);
  mat3 spin = mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0) * mat3(1.0, 0.0, 0.0, 0.0, s, c, 0.0, -c, s);
  normal = spin * at;
  vec3 world = place.xyz + spin * p * place.w * step(0.0001, age);
  world.z += (1.0 - age) * (1.0 - age) * place.w * 9.0;
  if (shadow > 0.5) { world.z = max(world.z, 0.0); world = vec3(world.xy - light.xy * world.z / light.z, 0.0); }
  colour = tint.rgb;
  gl_Position = view * vec4(world, 1.0);
}`;
const BLOB_FS = `#version 300 es
precision highp float;
in vec3 normal;
in vec3 colour;
uniform vec3 light;
uniform float shadow;
out vec4 result;
void main() {
  if (shadow > 0.5) { result = vec4(0.05, 0.14, 0.11, 0.2); return; }
  vec3 n = normalize(normal);
  vec3 base = colour * 0.9 + 0.075;
  result = vec4(base * (0.32 + 0.3 * (0.5 + 0.5 * n.z) + 0.45 * max(dot(n, light), 0.0)), 1.0);
}`;
const PLATE_VS = `#version 300 es
in vec2 at;
uniform mat4 view;
uniform vec4 plate;
out vec2 spot;
void main() {
  spot = at * plate.zw;
  gl_Position = view * vec4(plate.xy + spot, -0.02, 1.0);
}`;
const PLATE_FS = `#version 300 es
precision highp float;
in vec2 spot;
uniform vec4 plate;
out vec4 result;
void main() {
  float corner = 8.0;
  vec2 q = abs(spot) - plate.zw + corner;
  float edge = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - corner;
  float soft = max(fwidth(edge), 0.0001);
  float inside = 1.0 - smoothstep(-soft, 0.0, edge);
  vec2 g = abs(fract(spot / 10.0 - 0.5) - 0.5) * 10.0;
  vec2 w = fwidth(spot);
  float line = max(1.0 - smoothstep(0.0, w.x * 1.3, g.x), 1.0 - smoothstep(0.0, w.y * 1.3, g.y));
  vec3 c = mix(vec3(0.76, 0.83, 0.79), vec3(0.67, 0.76, 0.71), line);
  result = vec4(c * inside, inside);
}`;

const LIGHT = (() => { const v = [-0.42, -0.5, 0.95], l = Math.hypot(...v); return v.map((x) => x / l); })();

function multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return out;
}

function ball() {
  const t = (1 + Math.sqrt(5)) / 2;
  const unit = (p) => { const l = Math.hypot(...p); return p.map((x) => x / l); };
  const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]].map((f) => f.map((i) => v[i]));
  for (let n = 0; n < 2; n++) {
    faces = faces.flatMap(([a, b, c]) => {
      const m = (p, q) => unit(p.map((x, i) => x + q[i]));
      const ab = m(a, b), bc = m(b, c), ca = m(c, a);
      return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]];
    });
  }
  return new Float32Array(faces.flat(2));
}

// Drop the blobs one by one onto a heap, always into the lowest spot of a few.
function heap(events, colourOf) {
  const group = Math.max(1, Math.ceil(events.length / MAX_BLOBS));
  const blobs = [];
  for (let i = 0; i < events.length; i += group) {
    const some = events.slice(i, i + group);
    const volume = some.reduce((sum, e) => sum + e.volume, 0);
    blobs.push({ r: Math.cbrt((volume * 3) / (4 * Math.PI)), to: some[some.length - 1].to });
  }
  const total = events.reduce((sum, e) => sum + e.volume, 0);
  const radius = Math.cbrt((total / 0.6) * 3 / (0.7 * Math.PI));
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const data = new Float32Array(blobs.length * 8);
  const done = [];
  let height = 0;
  blobs.forEach(({ r, to }, i) => {
    const reach = radius * Math.cbrt((i + 1) / blobs.length);
    let best = null;
    for (let k = 0; k < 14; k++) {
      const a = random() * 2 * Math.PI, d = Math.sqrt(random()) * reach;
      const x = Math.cos(a) * d, y = Math.sin(a) * d;
      let z = r * 0.85;
      for (const o of done) {
        const gap = (x - o.x) ** 2 + (y - o.y) ** 2, both = (r + o.r) * 0.88;
        if (gap < both * both) z = Math.max(z, o.z + Math.sqrt(both * both - gap));
      }
      const score = z + d * 0.62;
      if (!best || score < best.score) best = { x, y, z, r, score };
    }
    done.push(best);
    height = Math.max(height, best.z + r);
    data.set([best.x, best.y, best.z, r, ...colourOf(to).map((c) => c / 255), random() * 6.28], i * 8);
  });
  return { data, count: blobs.length, group, radius, height };
}

export function createView(canvas, { still }) {
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, stencil: true, premultipliedAlpha: true });
  if (!gl) return null;

  const program = (vs, fs) => {
    const p = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, "at");
    gl.bindAttribLocation(p, 1, "place");
    gl.bindAttribLocation(p, 2, "tint");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "shader");
    const names = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(p, i);
      names[name] = gl.getUniformLocation(p, name);
    }
    return { p, u: names };
  };

  let model, blob, plate, ballVao, ballPoints, blobData, plateVao;
  const setup = () => {
    model = program(MODEL_VS, MODEL_FS);
    blob = program(BLOB_VS, BLOB_FS);
    plate = program(PLATE_VS, PLATE_FS);
    const points = ball();
    ballPoints = points.length / 3;
    ballVao = gl.createVertexArray();
    gl.bindVertexArray(ballVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    blobData = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, blobData);
    for (const [slot, offset] of [[1, 0], [2, 16]]) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, 4, gl.FLOAT, false, 32, offset);
      gl.vertexAttribDivisor(slot, 1);
    }
    plateVao = gl.createVertexArray();
    gl.bindVertexArray(plateVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  };
  setup();

  let parts = [], source = null, colourOf = null, pile = null, events = [];
  let size = [1, 1, 1], box = null;
  let cut = Infinity, shown = 0;
  let yaw = -0.5, pitch = 0.42, spin = 0;
  let frame = 0, last = 0;

  const draw = (now) => {
    frame = 0;
    if (spin && !still()) {
      const step = Math.min(now - last, 40) / 1000;
      yaw += spin * step;
      spin *= Math.exp(-step * 4.5);
      if (Math.abs(spin) < 0.02) spin = 0;
    }
    last = now;
    paint();
    if (spin) redraw();
  };
  const redraw = () => { if (!frame) frame = requestAnimationFrame(draw); };

  function paint() {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * ratio)), h = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    if (!box) return;

    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const back = [sy * cp, -cy * cp, sp], right = [cy, sy, 0], up = [-sy * sp, cy * sp, cp];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // Step back just far enough for every corner to fit.
    const slope = Math.tan(0.24), wide = w / h;
    const corners = [];
    for (const x of [box.x0, box.x1]) for (const y of [box.y0, box.y1]) corners.push([x, y, 0]);
    corners.push(...box.tops);
    const centre = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, box.z1 * 0.3];
    let distance = 0;
    for (const c of corners) {
      const d = c.map((v, i) => v - centre[i]);
      distance = Math.max(distance, dot(d, back) + Math.max(Math.abs(dot(d, right)) / wide, Math.abs(dot(d, up))) / (slope * 0.96));
    }
    const eye = centre.map((v, i) => v + back[i] * distance);
    const reach = Math.hypot(box.x1 - box.x0, box.y1 - box.y0, box.z1) * 1.2;
    const near = Math.max(distance - reach, distance * 0.02), far = distance + reach;
    const look = new Float32Array([
      right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0,
      -dot(right, eye), -dot(up, eye), -dot(back, eye), 1,
    ]);
    const lens = new Float32Array([
      1 / (slope * wide), 0, 0, 0, 0, 1 / slope, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0,
    ]);
    const view = multiply(lens, look);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(plate.p);
    gl.uniformMatrix4fv(plate.u.view, false, view);
    gl.uniform4f(plate.u.plate, centre[0], centre[1], (box.x1 - box.x0) / 2, (box.y1 - box.y0) / 2);
    gl.bindVertexArray(plateVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const models = (shadow) => {
      gl.useProgram(model.p);
      gl.uniformMatrix4fv(model.u.view, false, view);
      gl.uniform3fv(model.u.light, LIGHT);
      gl.uniform3fv(model.u.eye, eye);
      gl.uniform1f(model.u.cut, Math.min(cut, size[2] + 1));
      gl.uniform1f(model.u.top, size[2]);
      gl.uniform1f(model.u.shadow, shadow);
      for (const part of parts) {
        gl.uniform3fv(model.u.colour, part.colour);
        gl.bindVertexArray(part.vao);
        gl.drawArrays(gl.TRIANGLES, 0, part.count);
      }
    };
    const blobs = (shadow) => {
      if (!pile) return;
      gl.useProgram(blob.p);
      gl.uniformMatrix4fv(blob.u.view, false, view);
      gl.uniform3fv(blob.u.light, LIGHT);
      gl.uniform1f(blob.u.shadow, shadow);
      gl.uniform1f(blob.u.shown, shown >= events.length ? pile.count + 5 : (shown / pile.group) + 0.0001);
      gl.bindVertexArray(ballVao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, ballPoints, pile.count);
    };

    // Shadows: each pixel is darkened once, however many triangles cover it.
    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.EQUAL, 0, 255);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    models(1);
    blobs(1);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    models(0);
    blobs(0);
  }

  function upload() {
    for (const part of parts) { gl.deleteBuffer(part.buffer); gl.deleteVertexArray(part.vao); }
    parts = source.parts.map(({ filament, points }) => {
      const vao = gl.createVertexArray(), buffer = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      return { vao, buffer, count: points.length / 3, colour: colourOf(filament).map((c) => c / 255) };
    });
  }

  function layOut() {
    const [w, d, h] = size;
    const pad = 10;
    box = { x0: -w / 2 - pad, x1: w / 2 + pad, y0: -d / 2 - pad, y1: d / 2 + pad, z1: h };
    box.tops = [[-w / 2, -d / 2, h], [w / 2, -d / 2, h], [-w / 2, d / 2, h], [w / 2, d / 2, h]];
    pile = events.length ? heap(events, colourOf) : null;
    if (pile) {
      const x = w / 2 + pad * 1.5 + pile.radius;
      for (let i = 0; i < pile.data.length; i += 8) pile.data[i] += x;
      box.x1 = x + pile.radius + pad;
      box.y0 = Math.min(box.y0, -pile.radius - pad);
      box.y1 = Math.max(box.y1, pile.radius + pad);
      box.z1 = Math.max(h, pile.height);
      box.tops.push([x, 0, pile.height]);
      gl.bindBuffer(gl.ARRAY_BUFFER, blobData);
      gl.bufferData(gl.ARRAY_BUFFER, pile.data, gl.STATIC_DRAW);
    }
  }

  // Turning it by hand: it follows the pointer and glides to a stop.
  let held = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    held = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, speed: 0 };
    spin = 0;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!held || e.pointerId !== held.id) return;
    const dx = (e.clientX - held.x) * 0.008, dy = (e.clientY - held.y) * 0.006;
    const dt = Math.max(e.timeStamp - held.t, 1) / 1000;
    yaw -= dx;
    pitch = Math.min(1.35, Math.max(0.08, pitch + dy));
    held = { ...held, x: e.clientX, y: e.clientY, t: e.timeStamp, speed: held.speed * 0.6 - (dx / dt) * 0.4 };
    redraw();
  });
  const letGo = (e) => {
    if (!held || e.pointerId !== held.id) return;
    if (e.type === "pointerup" && e.timeStamp - held.t < 60 && !still()) spin = Math.max(-6, Math.min(6, held.speed));
    held = null;
    last = performance.now();
    redraw();
  };
  canvas.addEventListener("pointerup", letGo);
  canvas.addEventListener("pointercancel", letGo);
  canvas.addEventListener("keydown", (e) => {
    const move = { ArrowLeft: [0.15, 0], ArrowRight: [-0.15, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[e.key];
    if (!move) return;
    e.preventDefault();
    yaw += move[0];
    pitch = Math.min(1.35, Math.max(0.08, pitch + move[1]));
    redraw();
  });
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
  canvas.addEventListener("webglcontextrestored", () => {
    parts = [];
    setup();
    if (source) { upload(); layOut(); redraw(); }
  });
  new ResizeObserver(redraw).observe(canvas);

  return {
    load(shape, colours) {
      source = shape;
      size = shape.size;
      colourOf = colours;
      yaw = -0.5;
      pitch = 0.42;
      spin = 0;
      upload();
    },
    setEvents(list) { events = list; layOut(); redraw(); },
    show(height, swaps) { cut = height; shown = swaps; redraw(); },
  };
}
