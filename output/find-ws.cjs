const fs = require("fs");
const s = fs.readFileSync("E:/geo/output/chunk-1.js", "utf8");
const key = "选择一个工作区";
let from = 0, hits = 0;
while (true) {
  const i = s.indexOf(key, from);
  if (i < 0) break;
  hits++;
  console.log("=== HIT " + hits + " at " + i + " ===");
  console.log(s.slice(Math.max(0, i - 2500), i + 1500));
  from = i + 1;
  if (hits >= 3) break;
}
console.log("TOTAL_HITS_AT_LEAST=" + hits);
