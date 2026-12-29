import { analyse, example, picture, ProjectError, read } from "./swapcost.js";

let project = null;
let queue = Promise.resolve();

async function handle({ id, file, useExample, options }) {
  try {
    // If a file can't be read, the last good one stays open.
    if (useExample) project = example();
    else if (file) project = await read(file);
    if (!project) return;
    const result = analyse(project, options);
    result.plates.forEach((plate, i) => { plate.picture = picture(project.plates[i].triangles); });
    postMessage({ id, result });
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
