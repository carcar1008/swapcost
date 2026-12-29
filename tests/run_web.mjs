// Prints the browser version's answer for one 3MF as JSON. Used by test_web.py.
import { openAsBlob } from "node:fs";
import { analyse, read } from "../docs/swapcost.js";

const result = analyse(await read(await openAsBlob(process.argv[2])));
for (const plate of result.plates) {
  // The list of swaps drives the 3D view, so it has to add up to the totals.
  const total = plate.events.reduce((sum, e) => sum + e.volume, 0);
  if (plate.events.length !== plate.swaps || Math.abs(total - plate.volume) > 0.01) {
    throw new Error("the list of swaps doesn't match the totals");
  }
  delete plate.events;
  delete plate.table;
}
console.log(JSON.stringify(result));
