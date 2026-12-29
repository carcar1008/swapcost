import { analyse, example, picture, ProjectError, read } from "./swapcost.js";

let project = null;
let queue = Promise.resolve();

// Plain 32-bit copies of the triangles for the 3D view, centred and with the longest side across.
function shape(triangles) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const t of triangles.values()) {
    for (let i = 0; i < t.length; i++) {
      const c = i % 3;
      if (t[i] < low[c]) low[c] = t[i];
      if (t[i] > high[c]) high[c] = t[i];
    }
  }
  const mid = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2];
  const size = high.map((h, i) => h - low[i]);
  const turn = size[1] > size[0];
  const parts = [...triangles].map(([filament, t]) => {
    const out = new Float32Array(t.length);
    for (let i = 0; i < t.length; i += 3) {
      const x = t[i] - mid[0], y = t[i + 1] - mid[1];
      out[i] = turn ? y : x;
      out[i + 1] = turn ? -x : y;
      out[i + 2] = t[i + 2] - low[2];
    }
    return { filament, points: out };
  });
  return { parts, size: turn ? [size[1], size[0], size[2]] : size };
}

async function handle({ id, file, useExample, options, flat }) {
  try {
    const fresh = Boolean(file || useExample);
    // If a file can't be read, the last good one stays open.
    if (useExample) project = example();
    else if (file) project = await read(file);
    if (!project) return;
    const result = analyse(project, options);
    const buffers = [];
    if (fresh) {
      result.shapes = project.plates.map(({ triangles }) => {
        if (flat) return { picture: picture(triangles) };
        const made = shape(triangles);
        buffers.push(...made.parts.map((p) => p.points.buffer));
        return made;
      });
    }
    postMessage({ id, result }, buffers);
  } catch (error) {
    const known = error instanceof ProjectError;
    if (!known) console.error(error);
    postMessage({
      id,
      error: known ? error.message : "This file couldn't be read. It may be damaged or too big for this browser.",
    });
  }
}

onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };
