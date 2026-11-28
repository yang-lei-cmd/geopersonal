const fs = require("fs");
const s = fs.readFileSync("E:/geo/output/chunk-1.js", "utf8");
for (const key of ["WOwLGG", "placeholder.workspace"]) {
  console.log("########## KEY: " + key);
  let from = 0, hits = 0;
  while (true) {
    const i = s.indexOf(key, from);
    if (i < 0) break;
    hits++;
    console.log("--- hit " + hits + " at " + i + " ---");
    console.log(s.slice(Math.max(0, i - 900), i + 900).replace(/\s+/g, " "));
    from = i + 1;
    if (hits >= 2) break;
  }
}
