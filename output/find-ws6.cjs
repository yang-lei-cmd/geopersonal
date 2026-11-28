const fs = require("fs");
const s = fs.readFileSync("E:/geo/output/chunk-1.js", "utf8");
let from = 0, n = 0;
while (true) {
  const i = s.indexOf("setPendingWorkspaceId", from);
  if (i < 0) break;
  n++;
  if (n === 2) { console.log("--- ctx at " + i + " ---"); console.log(s.slice(Math.max(0, i - 1800), i + 2200).replace(/\s+/g, " ")); }
  from = i + 1;
}
console.log("HITS=" + n);
