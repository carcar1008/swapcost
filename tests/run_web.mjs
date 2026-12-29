// Prints the browser version's answer for one 3MF as JSON. Used by test_web.py.
import { openAsBlob } from "node:fs";
import { analyse, read } from "../docs/swapcost.js";

const result = analyse(await read(await openAsBlob(process.argv[2])));
for (const plate of result.plates) delete plate.table;
console.log(JSON.stringify(result));
