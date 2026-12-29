import { createView } from "./view.js";

const $ = (id) => document.getElementById(id);
const SPARE = ["#f4f4f0", "#d7263d", "#1b998b", "#f4b942", "#5b5f97", "#2e2e2e", "#8fc93a", "#e08dac"];
const INVITE = $("shown").textContent;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

let view = null;
try {
  view = createView($("view"), { still: () => calm.matches });
} catch (error) {
  console.error(error);
}

const worker = new Worker("worker.js", { type: "module" });
let latest = 0;
let opening = null; // what is being read: { title, isExample }
let title = "";
let isExample = true;
let data = null;
let shapes = [];
let plate = null;
let layer = 0; // how many layers are printed; not always whole while it plays
let playing = 0;

function ask(message) {
  worker.postMessage({ id: ++latest, flat: !view, ...message });
}

function options() {
  const number = (input) => (input.value && input.validity.valid ? Number(input.value) : null);
  return { layerHeight: number($("height")), seconds: number($("seconds")) };
}

function say(text, bad = false) {
  $("message").textContent = text;
  $("message").classList.toggle("bad", bad);
}

function open(file) {
  if (!file) return;
  if (!/\.3mf$/i.test(file.name)) {
    say("That isn't a 3MF file. In your slicer, save the project as a 3MF and open that.", true);
    return;
  }
  opening = { title: file.name, isExample: false };
  $("settings").reset();
  say(`Reading ${file.name}. Big models can take a few seconds.`);
  ask({ file });
}

function showExample() {
  opening = { title: "Example: a lighthouse with a painted spiral", isExample: true };
  $("settings").reset();
  ask({ useExample: true });
}

worker.onmessage = ({ data: reply }) => {
  if (reply.id !== latest) return;
  if (reply.error) {
    opening = null;
    say(reply.error, true);
    return;
  }
  const fresh = opening !== null;
  if (fresh) ({ title, isExample } = opening);
  opening = null;
  data = reply.result;
  say("");
  $("example").hidden = isExample;
  $("shown").textContent = isExample ? INVITE : `Showing ${title}`;
  $("height").placeholder = String(data.layer_height);
  $("seconds").placeholder = String(data.seconds_per_swap);
  if (fresh) {
    shapes = data.shapes;
    $("plate").replaceChildren(...data.plates.map((p, i) => new Option(p.name, i)));
    // Start on the plate that wastes the most.
    const worst = data.plates.reduce((best, p, i, all) => (p.swaps > all[best].swaps ? i : best), 0);
    $("plate").value = String(worst);
  }
  $("pick").hidden = data.plates.length < 2;
  showPlate(fresh);
};

worker.onerror = () => {
  say("This browser can't run swapcost. Update it, or try a recent version of Chrome, Edge, Firefox or Safari.", true);
};

function rgb(filament) {
  const own = /^#([0-9a-f]{6})/i.exec(data.colours[filament - 1] ?? "")?.[1];
  const hex = own ?? SPARE[(filament - 1) % SPARE.length].slice(1);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function drawFlat({ width, height, colour, light }) {
  const canvas = $("view");
  canvas.classList.add("flat");
  canvas.width = width;
  canvas.height = height;
  const image = new ImageData(width, height);
  for (let i = 0; i < colour.length; i++) {
    if (!colour[i]) continue;
    rgb(colour[i]).forEach((v, k) => { image.data[i * 4 + k] = (v * 0.88 + 26) * (light[i] / 255); });
    image.data[i * 4 + 3] = 255;
  }
  canvas.getContext("2d").putImageData(image, 0, 0);
}

function drawLayers({ layers, filaments, table }) {
  const canvas = $("layers");
  const height = 60;
  canvas.width = layers;
  canvas.height = height;
  const image = new ImageData(layers, height);
  for (let x = 0; x < layers; x++) {
    const used = filaments.filter((_, i) => table[i][x]);
    for (let y = 0; y < height && used.length; y++) {
      image.data.set([...rgb(used[Math.floor((y / height) * used.length)]), 255], (y * layers + x) * 4);
    }
  }
  canvas.getContext("2d").putImageData(image, 0, 0);
}

const count = (n) => n.toLocaleString("en");
const swapsText = (n) => `${count(n)} ${n === 1 ? "swap" : "swaps"}`;

function weight(grams) {
  return grams > 0 && grams < 1 ? "<1 g" : `${count(Math.round(grams))} g`;
}

function time(seconds) {
  const minutes = Math.round(seconds / 60);
  if (seconds && minutes < 1) return `${Math.round(seconds)} s`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

function element(name, className, ...children) {
  const el = document.createElement(name);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

/* ---------- playback ---------- */

// Swaps done once `layer` layers are printed, counting part of the layer in progress.
function swapsAt(at) {
  const whole = Math.floor(at);
  const done = plate.sofar[whole];
  return whole >= plate.layers ? done : done + (plate.sofar[whole + 1] - done) * (at - whole);
}

function seek(at) {
  layer = Math.min(Math.max(at, 0), plate.layers);
  const swaps = swapsAt(layer);
  const whole = Math.floor(swaps + 1e-6);
  const share = plate.swaps ? whole / plate.swaps : 0;
  const shownLayer = Math.round(layer);
  const s = data.first_layer + Math.max(0, layer - 1) * data.layer_height;
  view?.show(layer >= plate.layers ? Infinity : layer < 1 ? data.first_layer * layer : s, swaps);
  $("swaps").textContent = count(whole);
  $("swap-word").textContent = whole === 1 ? "swap" : "swaps";
  $("grams").textContent = weight(whole === plate.swaps ? plate.grams : plate.volumes[whole] * (plate.grams / (plate.volume || 1)));
  $("time").textContent = time(plate.seconds * share);
  $("at").textContent = `Layer ${count(shownLayer)} of ${count(plate.layers)}`;
  $("layer").value = String(shownLayer);
  $("layer").setAttribute("aria-valuetext", `Layer ${shownLayer} of ${plate.layers}, ${swapsText(whole)} so far`);
}

function stop() {
  cancelAnimationFrame(playing);
  playing = 0;
  $("deck").classList.remove("playing");
  $("play").setAttribute("aria-label", "Play the print");
}

function play(seconds) {
  stop();
  const from = layer >= plate.layers ? 0 : layer;
  const start = performance.now();
  $("deck").classList.add("playing");
  $("play").setAttribute("aria-label", "Pause");
  const step = (now) => {
    const at = from + (Math.max(0, now - start) / 1000 / seconds) * plate.layers;
    seek(at);
    if (at >= plate.layers) stop();
    else playing = requestAnimationFrame(step);
  };
  playing = requestAnimationFrame(step);
}

/* ---------- plate ---------- */

function showPlate(fresh) {
  stop();
  const at = Number($("plate").value);
  plate = data.plates[at];
  plate.sofar = new Uint32Array(plate.layers + 1);
  plate.volumes = [0];
  for (const e of plate.events) {
    plate.sofar[e.layer + 1]++;
    plate.volumes.push(plate.volumes[plate.volumes.length - 1] + e.volume);
  }
  for (let i = 1; i <= plate.layers; i++) plate.sofar[i] += plate.sofar[i - 1];
  $("layer").max = String(plate.layers);
  drawLayers(plate);
  if (view) {
    if (fresh) view.load(shapes[at], rgb);
    view.setEvents(plate.events);
  } else if (fresh) {
    drawFlat(shapes[at].picture);
  }
  $("view").setAttribute("aria-label", `3D view of ${title}${plate.swaps ? ` and the ${weight(plate.grams)} of filament it flushes` : ""}. Use the arrow keys to turn it.`);
  advise();
  seek(plate.layers);
  if (fresh && !calm.matches) {
    seek(0);
    play(6);
  }
}

function filamentLabel(c) {
  const chip = element("span", "chip");
  chip.style.backgroundColor = `rgb(${rgb(c)})`;
  return element("span", "", chip, `filament ${c}`);
}

function ideas() {
  const out = [];
  let ranked = Object.entries(plate.saved_if_separate).sort((a, b) => b[1] - a[1]);
  if (ranked.length === 2) ranked = ranked.slice(0, 1);
  for (const [c, saved] of ranked) {
    if (saved >= 5) out.push([saved, "Print the ", filamentLabel(Number(c)), " areas as separate parts, then put them together."]);
  }
  const [name, best] = Object.entries(plate.orientations).reduce((a, b) => (b[1] < a[1] ? b : a));
  if (best < plate.swaps * 0.8 && plate.swaps - best >= 5) {
    out.push([plate.swaps - best, `Print the model ${name}. Check the supports and the finish first.`]);
  }
  return out;
}

function advise() {
  const list = plate.swaps ? ideas() : [];
  $("assumed").hidden = !plate.swaps || data.has_flush_table;
  if (!plate.swaps) {
    $("summary").textContent = "This plate needs no filament swaps, so there's nothing to save.";
  } else {
    const what = isExample ? "The example" : "This print";
    const spool = (plate.grams / 1000) * 100;
    const part = spool < 1 ? "less than 1%" : `about ${Math.round(spool)}%`;
    $("summary").textContent = `${what} needs ${swapsText(plate.swaps)} and flushes ${part} of a 1 kg spool. `
      + (list.length ? "" : "There's no easy way to cut that much further.");
  }
  $("ideas").replaceChildren(...list.map(([saved, ...text]) => element(
    "li", "", element("strong", "", `${count(saved)} fewer`), element("span", "", ...text),
  )));
}

/* ---------- controls ---------- */

$("open").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", (event) => {
  open(event.target.files[0]);
  event.target.value = "";
});
$("example").addEventListener("click", () => {
  showExample();
  $("open").focus();
});
$("play").addEventListener("click", () => { if (plate) playing ? stop() : play(10); });
$("layer").addEventListener("input", (event) => {
  if (!plate) return;
  stop();
  seek(Number(event.target.value));
});
$("plate").addEventListener("change", () => showPlate(true));
$("settings").addEventListener("submit", (event) => event.preventDefault());
$("settings").addEventListener("change", (event) => {
  if (!event.target.reportValidity()) return;
  ask({ options: options() });
});

let inside = 0;
const over = (on) => document.body.classList.toggle("over", on);
addEventListener("dragenter", (event) => { event.preventDefault(); inside++; over(true); });
addEventListener("dragleave", () => { inside = Math.max(0, inside - 1); if (!inside) over(false); });
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => {
  event.preventDefault();
  inside = 0;
  over(false);
  open(event.dataTransfer.files[0]);
});

showExample();
