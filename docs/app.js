const $ = (id) => document.getElementById(id);
const SPARE = ["#f4f4f0", "#d7263d", "#1b998b", "#f4b942", "#5b5f97", "#2e2e2e", "#8fc93a", "#e08dac"];

const worker = new Worker("worker.js", { type: "module" });
let latest = 0;
let opening = null; // what is being read: { title, isExample }
let title = "";
let isExample = true;
let data = null;

function ask(message) {
  worker.postMessage({ id: ++latest, ...message });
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
  $("height").placeholder = String(data.layer_height);
  $("seconds").placeholder = String(data.seconds_per_swap);
  if (fresh) {
    $("plate").replaceChildren(...data.plates.map((p, i) => new Option(p.name, i)));
    // Start on the plate that wastes the most.
    const worst = data.plates.reduce((best, p, i, all) => (p.swaps > all[best].swaps ? i : best), 0);
    $("plate").value = String(worst);
  }
  $("pick").hidden = data.plates.length < 2;
  show(data.plates[Number($("plate").value)]);
};

worker.onerror = () => {
  say("This browser can't run swapcost. Update it, or try a recent version of Chrome, Edge, Firefox or Safari.", true);
};

function rgb(filament) {
  const own = /^#([0-9a-f]{6})/i.exec(data.colours[filament - 1] ?? "")?.[1];
  const hex = own ?? SPARE[(filament - 1) % SPARE.length].slice(1);
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function drawModel({ width, height, colour, light }) {
  const canvas = $("model");
  canvas.width = width;
  canvas.height = height;
  const image = new ImageData(width, height);
  const colours = new Map();
  for (let i = 0; i < colour.length; i++) {
    const c = colour[i];
    if (!c) continue;
    if (!colours.has(c)) colours.set(c, rgb(c));
    const lit = light[i] / 255;
    // Lift dark filament a little so its shape still shows.
    colours.get(c).forEach((v, k) => { image.data[i * 4 + k] = (v * 0.88 + 26) * lit; });
    image.data[i * 4 + 3] = 255;
  }
  canvas.getContext("2d").putImageData(image, 0, 0);
}

function drawLayers({ layers, filaments, table }) {
  const canvas = $("layers");
  const width = 60;
  canvas.width = width;
  canvas.height = layers;
  const image = new ImageData(width, layers);
  for (let layer = 0; layer < layers; layer++) {
    const used = filaments.filter((_, i) => table[i][layer]);
    const y = layers - 1 - layer;
    for (let x = 0; x < width && used.length; x++) {
      const c = rgb(used[Math.floor((x / width) * used.length)]);
      image.data.set([...c, 255], (y * width + x) * 4);
    }
  }
  canvas.getContext("2d").putImageData(image, 0, 0);
}

function time(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return `${Math.round(seconds)} seconds`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

function element(name, className, ...children) {
  const el = document.createElement(name);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

const swaps = (n) => `${n.toLocaleString("en")} ${n === 1 ? "swap" : "swaps"}`;

function filamentLabel(c) {
  const chip = element("span", "chip");
  chip.style.backgroundColor = `rgb(${rgb(c)})`;
  return element("span", "", chip, `filament ${c}`);
}

function tips(plate) {
  const out = [];
  let ranked = Object.entries(plate.saved_if_separate).sort((a, b) => b[1] - a[1]);
  if (ranked.length === 2) ranked = ranked.slice(0, 1);
  for (const [c, saved] of ranked) {
    if (saved >= 5) out.push(["Print the ", filamentLabel(Number(c)), ` areas as separate parts. That saves ${swaps(saved)}.`]);
  }
  const [name, best] = Object.entries(plate.orientations).reduce((a, b) => (b[1] < a[1] ? b : a));
  if (best < plate.swaps * 0.8 && plate.swaps - best >= 5) {
    out.push([`Print the model ${name}. That needs ${swaps(best)} instead of ${plate.swaps.toLocaleString("en")}, but check the supports and the finish first.`]);
  }
  return out;
}

function show(plate) {
  $("shown").textContent = data.plates.length > 1 ? `${title}, ${plate.name}` : title;
  drawModel(plate.picture);
  drawLayers(plate);
  $("model").setAttribute("aria-label", `Side view of ${title}`);
  $("layers").setAttribute("aria-label", `${plate.mixed_layers} of ${plate.layers} layers use more than one filament`);

  const result = $("result");
  if (!plate.swaps) {
    result.replaceChildren(element("p", "sentence", "This plate needs no filament swaps, so there's nothing to save."));
    return;
  }
  const strong = (text) => element("strong", "", text);
  const grams = plate.grams < 1 ? "less than 1 g" : `about ${Math.round(plate.grams).toLocaleString("en")} g`;
  result.replaceChildren(
    element("p", "sentence", isExample ? "The example needs " : "This print needs ", strong(swaps(plate.swaps)),
      ". That flushes ", strong(grams), " of filament and takes ", strong(`about ${time(plate.seconds)}`), "."),
    element("p", "", `${plate.mixed_layers.toLocaleString("en")} of its ${plate.layers.toLocaleString("en")} layers use more than one filament.`),
  );
  const ideas = tips(plate);
  if (ideas.length) {
    result.append(element("h2", "", "Ways to cut it"), element("ul", "", ...ideas.map((parts) => element("li", "", ...parts))));
  }
  if (!data.has_flush_table) {
    result.append(element("p", "", "This file doesn't say how much your printer flushes, so 280 mm³ per swap was assumed."));
  }
}

$("open").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", (event) => {
  open(event.target.files[0]);
  event.target.value = "";
});
$("example").addEventListener("click", showExample);
$("plate").addEventListener("change", () => show(data.plates[Number($("plate").value)]));
$("settings").addEventListener("submit", (event) => event.preventDefault());
$("settings").addEventListener("change", (event) => {
  if (!event.target.reportValidity()) return;
  ask({ options: options() });
});

let inside = 0;
const over = (on) => $("bed").classList.toggle("over", on);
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
