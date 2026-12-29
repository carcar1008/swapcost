// The browser version of swapcost. It gives the same answers as the Python
// package in src/swapcost; tests/test_web.py checks that they agree.

const DEFAULT_FLUSH = 280;
const DEFAULT_SECONDS = 90;
const EPS = 1e-6;
const ORIENTATIONS = {
  "upside down": [2, -1],
  "on its left side": [0, 1],
  "on its right side": [0, -1],
  "standing on its front": [1, 1],
  "standing on its back": [1, -1],
};

export class ProjectError extends Error {}

/* ---------- zip ---------- */

async function openZip(blob) {
  const tailStart = Math.max(0, blob.size - 65557);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new ProjectError("This isn't a 3MF file, or it's damaged.");
  let size = tail.getUint32(end + 12, true);
  let offset = tail.getUint32(end + 16, true);
  if (offset === 0xffffffff || size === 0xffffffff) {
    if (end < 20 || tail.getUint32(end - 20, true) !== 0x07064b50) {
      throw new ProjectError("This 3MF file is damaged.");
    }
    const at = Number(tail.getBigUint64(end - 12, true));
    const big = new DataView(await blob.slice(at, at + 56).arrayBuffer());
    size = Number(big.getBigUint64(40, true));
    offset = Number(big.getBigUint64(48, true));
  }
  const dir = new DataView(await blob.slice(offset, offset + size).arrayBuffer());
  const names = new TextDecoder();
  const files = new Map();
  let p = 0;
  while (p + 46 <= dir.byteLength && dir.getUint32(p, true) === 0x02014b50) {
    const nameLength = dir.getUint16(p + 28, true);
    const extraLength = dir.getUint16(p + 30, true);
    const entry = {
      flags: dir.getUint16(p + 8, true),
      method: dir.getUint16(p + 10, true),
      packed: dir.getUint32(p + 20, true),
      start: dir.getUint32(p + 42, true),
    };
    const full = dir.getUint32(p + 24, true);
    const name = names.decode(new Uint8Array(dir.buffer, p + 46, nameLength));
    let x = p + 46 + nameLength;
    const extraEnd = x + extraLength;
    while (x + 4 <= extraEnd) {
      const id = dir.getUint16(x, true);
      const length = dir.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (full === 0xffffffff) q += 8;
        if (entry.packed === 0xffffffff) { entry.packed = Number(dir.getBigUint64(q, true)); q += 8; }
        if (entry.start === 0xffffffff) entry.start = Number(dir.getBigUint64(q, true));
      }
      x += 4 + length;
    }
    files.set(name, entry);
    p = extraEnd + dir.getUint16(p + 32, true);
  }
  return {
    has: (name) => files.has(name),
    async stream(name) {
      const entry = files.get(name);
      if (!entry) throw new ProjectError(`The project refers to a missing file: ${name}`);
      if (entry.flags & 1) throw new ProjectError("This 3MF file is locked with a password.");
      const head = new DataView(await blob.slice(entry.start, entry.start + 30).arrayBuffer());
      const from = entry.start + 30 + head.getUint16(26, true) + head.getUint16(28, true);
      const data = blob.slice(from, from + entry.packed).stream();
      if (entry.method === 0) return data;
      if (entry.method !== 8) throw new ProjectError("This 3MF file uses a compression type that isn't supported.");
      return data.pipeThrough(new DecompressionStream("deflate-raw"));
    },
    async text(name) {
      return new Response(await this.stream(name)).text();
    },
  };
}

/* ---------- xml ---------- */

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unescapeXml(s) {
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

function attributes(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out[m[1].slice(m[1].lastIndexOf(":") + 1)] = unescapeXml(m[2] ?? m[3]);
  }
  return out;
}

// Calls onTag(name, source, isClosing, isEmpty) for each tag, without building a tree.
async function scan(stream, onTag) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value) rest += value;
    let at = 0;
    for (;;) {
      const open = rest.indexOf("<", at);
      if (open < 0) { at = rest.length; break; }
      if (rest.startsWith("<!--", open)) {
        const close = rest.indexOf("-->", open + 4);
        if (close < 0) { at = open; break; }
        at = close + 3;
        continue;
      }
      let close = rest.indexOf(">", open);
      // A ">" inside quotes doesn't end the tag.
      while (close > 0 && insideQuotes(rest, open, close)) close = rest.indexOf(">", close + 1);
      if (close < 0) { at = open; break; }
      const first = rest.charCodeAt(open + 1);
      if (first !== 33 && first !== 63) {
        const closing = first === 47;
        const source = rest.slice(open + (closing ? 2 : 1), close);
        const name = /^[^\s/]+/.exec(source)?.[0] ?? "";
        onTag(name.slice(name.lastIndexOf(":") + 1), source, closing, source.endsWith("/"));
      }
      at = close + 1;
    }
    rest = rest.slice(at);
    if (done) break;
  }
  if (rest.trim()) throw new ProjectError("The model data in this file is damaged.");
}

function insideQuotes(s, from, to) {
  let quote = 0;
  for (let i = from; i < to; i++) {
    const c = s.charCodeAt(i);
    if (quote) { if (c === quote) quote = 0; } else if (c === 34 || c === 39) quote = c;
  }
  return quote !== 0;
}

/* ---------- geometry ---------- */

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

function matrix(text) {
  if (!text) return IDENTITY;
  const m = text.trim().split(/\s+/).map(Number);
  if (m.length !== 12 || m.some(Number.isNaN)) throw new ProjectError("The model data in this file is damaged.");
  return m;
}

function compose(a, b) {
  const out = [];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) {
      out.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c] + (r === 3 ? b[9 + c] : 0));
    }
  }
  return out;
}

class Numbers {
  constructor(size = 1024) { this.data = new Float64Array(size); this.length = 0; }
  room(n) {
    if (this.length + n <= this.data.length) return;
    const bigger = new Float64Array(Math.max(this.data.length * 2, this.length + n));
    bigger.set(this.data.subarray(0, this.length));
    this.data = bigger;
  }
  push3(a, b, c) {
    this.room(3);
    this.data[this.length++] = a; this.data[this.length++] = b; this.data[this.length++] = c;
  }
  view() { return this.data.subarray(0, this.length); }
}

/* ---------- colour painting (see src/swapcost/paint.py) ---------- */

function paintedPieces(code, tri, emit) {
  let pos = code.length;
  const take = () => {
    const n = pos > 0 ? parseInt(code[--pos], 16) : NaN;
    if (Number.isNaN(n)) throw new ProjectError("The color painting in this file is damaged.");
    return n;
  };
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const walk = (t) => {
    const nibble = take();
    const sides = nibble & 3;
    const high = nibble >> 2;
    if (!sides) { emit(high === 3 ? take() + 3 : high, t); return; }
    const a = t[high % 3], b = t[(high + 1) % 3], c = t[(high + 2) % 3];
    let children;
    if (sides === 1) {
      const m = mid(b, c);
      children = [[a, b, m], [m, c, a]];
    } else if (sides === 2) {
      const ab = mid(a, b), ac = mid(a, c);
      children = [[a, ab, ac], [ab, b, ac], [b, c, ac]];
    } else {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      children = [[a, ab, ca], [ab, b, bc], [bc, c, ca], [ab, bc, ca]];
    }
    for (let i = children.length - 1; i >= 0; i--) walk(children[i]);
  };
  walk(tri);
}

/* ---------- 3MF ---------- */

async function loadModel(zip, path) {
  const objects = new Map();
  const items = [];
  let current = null;
  const start = () => ({ v: new Numbers(), f: new Numbers(), paint: new Map(), parts: [] });
  await scan(await zip.stream(path), (name, source, closing, empty) => {
    if (closing) {
      if (name === "object") current = null;
      return;
    }
    if (name === "vertex" && current) {
      const a = attributes(source);
      current.v.push3(Number(a.x), Number(a.y), Number(a.z));
    } else if (name === "triangle" && current) {
      const a = attributes(source);
      const code = a.paint_color || a.mmu_segmentation;
      if (code) current.paint.set(current.f.length / 3, code);
      current.f.push3(Number(a.v1), Number(a.v2), Number(a.v3));
    } else if (name === "component" && current) {
      const a = attributes(source);
      current.parts.push([a.path ? normal(a.path) : path, a.objectid, matrix(a.transform)]);
    } else if (name === "object") {
      current = start();
      objects.set(attributes(source).id, current);
      if (empty) current = null;
    } else if (name === "item") {
      const a = attributes(source);
      items.push([a.objectid, matrix(a.transform), a.printable !== "0"]);
    }
  });
  return { objects, items };
}

function normal(path) {
  const out = [];
  for (const piece of path.split("/")) {
    if (piece === "..") out.pop();
    else if (piece && piece !== ".") out.push(piece);
  }
  return out.join("/");
}

function firstNumber(value, fallback) {
  if (Array.isArray(value)) value = value[0];
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isNaN(n) ? fallback : n;
}

async function readSettings(zip) {
  const s = {
    layerHeight: 0.2, firstLayer: 0.2, colours: [], density: [],
    flush: null, multiplier: 1, secondsPerSwap: null,
  };
  let raw;
  try {
    raw = JSON.parse(await zip.text("Metadata/project_settings.config"));
  } catch {
    return s;
  }
  s.layerHeight = firstNumber(raw.layer_height, 0.2) || 0.2;
  s.firstLayer = firstNumber(raw.initial_layer_print_height, s.layerHeight) || s.layerHeight;
  s.colours = raw.filament_colour ?? [];
  s.density = (raw.filament_density ?? []).map((x) => firstNumber(x, 1.24));
  s.multiplier = firstNumber(raw.flush_multiplier, 1);
  const values = raw.flush_volumes_matrix ?? [];
  const n = Math.round(Math.sqrt(values.length));
  if (n && n * n === values.length) s.flush = { n, values: values.map(Number) };
  s.secondsPerSwap = firstNumber(raw.creality_flush_time, null) || null;
  return s;
}

async function readModelSettings(zip) {
  const filament = new Map();
  const skip = new Set();
  const plates = [];
  if (!zip.has("Metadata/model_settings.config")) return { filament, skip, plates };
  let object = null, part = null, plate = null, instance = false;
  await scan(await zip.stream("Metadata/model_settings.config"), (name, source, closing, empty) => {
    if (closing) {
      if (name === "object") object = null;
      if (name === "part") part = null;
      if (name === "plate") plate = null;
      if (name === "model_instance") instance = false;
      return;
    }
    const a = attributes(source);
    if (name === "object") {
      object = empty ? null : a.id;
    } else if (name === "part" && object !== null) {
      if ((a.subtype ?? "normal_part") !== "normal_part") skip.add(`${object}/${a.id}`);
      part = empty ? null : a.id;
    } else if (name === "plate") {
      plate = { name: `Plate ${plates.length + 1}`, ids: new Set() };
      plates.push(plate);
      if (empty) plate = null;
    } else if (name === "model_instance") {
      instance = !empty;
    } else if (name === "metadata") {
      if (plate) {
        if (instance && a.key === "object_id") plate.ids.add(a.value);
        if (!instance && a.key === "plater_name" && a.value) plate.name = a.value;
      } else if (object !== null && a.key === "extruder" && /^\d+$/.test(a.value ?? "")) {
        const n = Number(a.value);
        if (part === null) filament.set(object, n);
        else if (n > 0) filament.set(`${object}/${part}`, n);
      }
    }
  });
  return { filament, skip, plates };
}

/** Read a 3MF project from a File or Blob. */
export async function read(blob) {
  const zip = await openZip(blob);
  const settings = await readSettings(zip);
  const { filament, skip, plates } = await readModelSettings(zip);

  let root = "3D/3dmodel.model";
  if (zip.has("_rels/.rels")) {
    await scan(await zip.stream("_rels/.rels"), (name, source, closing) => {
      if (closing || name !== "Relationship") return;
      const a = attributes(source);
      if (a.Type?.endsWith("/3dmodel") && a.Target) root = normal(a.Target);
    });
  }
  const models = new Map();
  const model = async (path) => {
    if (!models.has(path)) models.set(path, await loadModel(zip, path));
    return models.get(path);
  };

  const groups = new Map();
  const add = (plate, id, pid, object, m) => {
    if (skip.has(`${id}/${pid}`)) return;
    const own = filament.get(`${id}/${pid}`) || filament.get(id) || 1;
    if (!groups.has(plate)) groups.set(plate, new Map());
    const group = groups.get(plate);
    const target = (colour) => {
      if (!group.has(colour)) group.set(colour, new Numbers());
      return group.get(colour);
    };
    const v = object.v.view(), f = object.f.view();
    const moved = new Float64Array(v.length);
    for (let i = 0; i < v.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        moved[i + c] = v[i] * m[c] + v[i + 1] * m[3 + c] + v[i + 2] * m[6 + c] + m[9 + c];
      }
    }
    const point = (n) => {
      if (!(n >= 0 && n * 3 < moved.length)) throw new ProjectError("The model data in this file is damaged.");
      return [moved[n * 3], moved[n * 3 + 1], moved[n * 3 + 2]];
    };
    const put = (colour, t) => {
      const out = target(colour || own);
      for (const q of t) out.push3(q[0], q[1], q[2]);
    };
    for (let i = 0; i < f.length; i += 3) {
      const t = [point(f[i]), point(f[i + 1]), point(f[i + 2])];
      const code = object.paint.get(i / 3);
      if (code) paintedPieces(code, t, put);
      else put(own, t);
    }
  };
  const visit = async (plate, id, path, pid, m, depth) => {
    if (depth > 20) throw new ProjectError("The parts in this project refer to each other in a loop.");
    const object = (await model(path)).objects.get(pid);
    if (!object) throw new ProjectError(`Part ${pid} is missing from this project.`);
    if (object.f.length) add(plate, id, pid, object, m);
    for (const [sub, sid, cm] of object.parts) await visit(plate, id, sub, sid, compose(cm, m), depth + 1);
  };
  for (const [id, m, printable] of (await model(root)).items) {
    if (!printable) continue;
    const plate = Math.max(0, plates.findIndex((p) => p.ids.has(id)));
    await visit(plate, id, root, id, m, 0);
  }
  if (!groups.size) throw new ProjectError("There is nothing to print in this file.");
  return {
    settings,
    plates: [...groups.keys()].sort((a, b) => a - b).map((i) => ({
      name: plates[i]?.name ?? "Plate 1",
      triangles: new Map([...groups.get(i)].sort((a, b) => a[0] - b[0]).map(([c, t]) => [c, t.view()])),
    })),
  };
}

/* ---------- estimate ---------- */

function layerUse(triangles, first, height, axis, sign) {
  const filaments = [...triangles.keys()];
  let floor = Infinity, top = -Infinity;
  for (const t of triangles.values()) {
    for (let i = axis; i < t.length; i += 3) {
      const z = t[i] * sign;
      if (z < floor) floor = z;
      if (z > top) top = z;
    }
  }
  const count = 1 + Math.max(0, Math.ceil((top - floor - first) / height - EPS));
  const clip = (n) => Math.min(Math.max(n, 0), count - 1);
  const table = filaments.map((c) => {
    const t = triangles.get(c);
    const steps = new Int32Array(count + 1);
    for (let i = axis; i < t.length; i += 9) {
      const p = t[i] * sign, q = t[i + 3] * sign, r = t[i + 6] * sign;
      const b = clip(Math.ceil((Math.max(p, q, r) - floor - first) / height - EPS));
      const a = Math.min(clip(Math.floor((Math.min(p, q, r) - floor - first) / height + EPS) + 1), b);
      steps[a]++;
      steps[b + 1]--;
    }
    const used = new Uint8Array(count);
    let sum = 0;
    for (let i = 0; i < count; i++) used[i] = (sum += steps[i]) > 0 ? 1 : 0;
    return used;
  });
  return { filaments, table, count };
}

function* permutations(list) {
  if (list.length < 2) { yield list; return; }
  for (let i = 0; i < list.length; i++) {
    for (const rest of permutations([...list.slice(0, i), ...list.slice(i + 1)])) yield [list[i], ...rest];
  }
}

function less(a, b) {
  for (let i = 0; i < Math.min(a.length, 3); i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

function paths(used, cost) {
  const orders = used.length > 7
    ? used.map((_, i) => [...used.slice(i), ...used.slice(0, i)])
    : permutations(used);
  const best = new Map();
  for (const order of orders) {
    let volume = 0, weight = 0;
    for (let i = 1; i < order.length; i++) {
      const [v, w] = cost(order[i - 1], order[i]);
      volume += v;
      weight += w;
    }
    const start = order[0], end = order[order.length - 1];
    const key = `${start}/${end}`;
    if (!best.has(key) || less([volume, weight], best.get(key).total)) {
      best.set(key, { start, end, order, total: [volume, weight] });
    }
  }
  return [...best.values()];
}

function cheapestOrder({ filaments, table, count }, cost) {
  let state = new Map([[null, [0, 0, 0, null]]]);
  let previous = "", steps = [], size = 0;
  for (let layer = 0; layer < count; layer++) {
    const used = filaments.filter((_, i) => table[i][layer]);
    if (!used.length) continue;
    const key = used.join();
    if (key !== previous) { steps = paths(used, cost); previous = key; size = used.length; }
    const next = new Map();
    for (const [last, [volume, swaps, weight, before]] of state) {
      for (const { start, end, order, total } of steps) {
        const change = last !== null && last !== start;
        const extra = change ? cost(last, start) : [0, 0];
        const option = [volume + total[0] + extra[0], swaps + size - 1 + (change ? 1 : 0), weight + total[1] + extra[1], { before, layer, order }];
        if (!next.has(end) || less(option, next.get(end))) next.set(end, option);
      }
    }
    state = next;
  }
  return [...state.values()].reduce((a, b) => (less(b, a) ? b : a));
}

// Turns the chosen order into a list of swaps: the layer, the new filament and the volume.
function swapList(node, cost) {
  const chain = [];
  for (; node; node = node.before) chain.push(node);
  const list = [];
  let last = null;
  for (const { layer, order } of chain.reverse()) {
    for (const next of order) {
      if (last !== null && last !== next) list.push({ layer, to: next, volume: cost(last, next)[0] });
      last = next;
    }
  }
  return list;
}

export function estimate(triangles, s, seconds = null, axis = 2, sign = 1) {
  const use = layerUse(triangles, s.firstLayer, s.layerHeight, axis, sign);
  const cost = (a, b) => {
    const volume = s.flush && a <= s.flush.n && b <= s.flush.n
      ? s.flush.values[(a - 1) * s.flush.n + b - 1] * s.multiplier
      : DEFAULT_FLUSH;
    return [volume, (volume * (s.density[b - 1] ?? 1.24)) / 1000];
  };
  const [volume, swaps, grams, trail] = cheapestOrder(use, cost);
  let mixed = 0;
  for (let i = 0; i < use.count; i++) if (use.table.reduce((n, t) => n + t[i], 0) > 1) mixed++;
  return {
    layers: use.count, mixed_layers: mixed, swaps, volume, grams,
    seconds: swaps * (seconds || s.secondsPerSwap || DEFAULT_SECONDS),
    filaments: use.filaments, table: use.table, trail, cost,
  };
}

/** Analyse every plate. The result has the same field names as `swapcost --json`. */
export function analyse(project, { layerHeight = null, seconds = null } = {}) {
  const s = { ...project.settings };
  if (layerHeight) s.layerHeight = layerHeight;
  return {
    layer_height: s.layerHeight,
    first_layer: s.firstLayer,
    has_flush_table: s.flush !== null,
    seconds_per_swap: seconds || s.secondsPerSwap || DEFAULT_SECONDS,
    colours: s.colours,
    plates: project.plates.map(({ name, triangles }) => {
      const now = estimate(triangles, s, seconds);
      const saved = {}, turned = {};
      if (now.swaps) {
        for (const c of triangles.keys()) {
          const others = new Map([...triangles].filter(([k]) => k !== c));
          saved[c] = now.swaps - estimate(others, s, seconds).swaps;
        }
        for (const [label, [axis, sign]] of Object.entries(ORIENTATIONS)) {
          turned[label] = estimate(triangles, s, seconds, axis, sign).swaps;
        }
      }
      const { trail, cost, ...plain } = now;
      return { name, ...plain, events: swapList(trail, cost), saved_if_separate: saved, orientations: turned };
    }),
  };
}

/* ---------- picture ---------- */

/** Draw the plate from its longest side. Returns the filament and light for each pixel. */
export function picture(triangles, maxWidth = 560, maxHeight = 440) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const t of triangles.values()) {
    for (let i = 0; i < t.length; i++) {
      const c = i % 3;
      if (t[i] < low[c]) low[c] = t[i];
      if (t[i] > high[c]) high[c] = t[i];
    }
  }
  const side = high[1] - low[1] > high[0] - low[0];
  const across = side ? 1 : 0, deep = side ? 0 : 1;
  const w = Math.max(high[across] - low[across], 0.1), h = Math.max(high[2] - low[2], 0.1);
  const scale = Math.min(maxWidth / w, maxHeight / h);
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const colour = new Uint8Array(width * height), light = new Uint8Array(width * height);
  const depth = new Float32Array(width * height).fill(Infinity);
  for (const [c, t] of triangles) {
    for (let i = 0; i < t.length; i += 9) {
      const x = [], y = [], d = [];
      for (let k = 0; k < 9; k += 3) {
        x.push((t[i + k + across] - low[across]) * scale);
        y.push((high[2] - t[i + k + 2]) * scale);
        d.push(side ? -t[i + k + deep] : t[i + k + deep]);
      }
      const area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0]);
      if (Math.abs(area) < 1e-9) continue;
      const ux = x[1] - x[0], uy = y[1] - y[0], ud = (d[1] - d[0]) * scale;
      const vx = x[2] - x[0], vy = y[2] - y[0], vd = (d[2] - d[0]) * scale;
      let nx = uy * vd - ud * vy, ny = ud * vx - ux * vd, nd = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nd) || 1;
      if (nd > 0) { nx = -nx; ny = -ny; nd = -nd; }
      const shade = Math.max(0, (-0.45 * nx - 0.6 * ny - 0.66 * nd) / length);
      const lit = Math.round(120 + 135 * shade);
      const x0 = Math.max(0, Math.floor(Math.min(...x) - 0.5)), x1 = Math.min(width - 1, Math.ceil(Math.max(...x) - 0.5));
      const y0 = Math.max(0, Math.floor(Math.min(...y) - 0.5)), y1 = Math.min(height - 1, Math.ceil(Math.max(...y) - 0.5));
      for (let py = y0; py <= y1; py++) {
        for (let px = x0; px <= x1; px++) {
          const qx = px + 0.5, qy = py + 0.5;
          const b = ((qx - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (qy - y[0])) / area;
          const e = ((x[1] - x[0]) * (qy - y[0]) - (qx - x[0]) * (y[1] - y[0])) / area;
          if (b < -1e-6 || e < -1e-6 || b + e > 1 + 1e-6) continue;
          const z = d[0] + b * (d[1] - d[0]) + e * (d[2] - d[0]);
          const at = py * width + px;
          if (z < depth[at]) { depth[at] = z; colour[at] = Math.min(c, 255); light[at] = lit; }
        }
      }
    }
  }
  return { width, height, colour, light };
}

/* ---------- example ---------- */

/** A lighthouse with a painted spiral, made here so the page needs no sample file. */
export function example() {
  const white = new Numbers(), red = new Numbers();
  const around = 180, up = 450, tall = 90;
  const radius = (z) => {
    if (z < 4) return 21;
    if (z < 68) return 16 - (z - 4) * 0.085;
    if (z < 71) return 14;
    if (z < 81) return 7.5;
    return Math.max(0, 9.5 * (1 - (z - 81) / 9));
  };
  const point = (a, z, r) => [r * Math.cos((a / around) * 2 * Math.PI), r * Math.sin((a / around) * 2 * Math.PI), z];
  const quad = (out, a, b, c, d) => { for (const p of [a, b, c, a, c, d]) out.push3(...p); };
  for (let j = 0; j < up; j++) {
    const z0 = (j / up) * tall, z1 = ((j + 1) / up) * tall, m = (z0 + z1) / 2;
    const r0 = radius(z0 + 1e-6), r1 = radius(z1 - 1e-6), next = radius(z1 + 1e-6);
    for (let a = 0; a < around; a++) {
      const turn = (((a / around) * 2 + m / 16) % 2 + 2) % 2;
      const painted = m > 81 || (m > 4 && m < 68 && turn < 1);
      const out = painted ? red : white;
      quad(out, point(a, z0, r0), point(a + 1, z0, r0), point(a + 1, z1, r1), point(a, z1, r1));
      if (Math.abs(next - r1) > 0.5) quad(white, point(a, z1, r1), point(a + 1, z1, r1), point(a + 1, z1, next), point(a, z1, next));
      if (!j) quad(white, [0, 0, 0], point(a + 1, 0, r0), point(a, 0, r0), [0, 0, 0]);
    }
  }
  return {
    settings: {
      layerHeight: 0.2, firstLayer: 0.2, colours: ["#F4F4F0", "#D7263D"], density: [1.24, 1.24],
      flush: { n: 2, values: [0, 300, 560, 0] }, multiplier: 1, secondsPerSwap: null,
    },
    plates: [{ name: "Spiral lighthouse", triangles: new Map([[1, white.view()], [2, red.view()]]) }],
  };
}
