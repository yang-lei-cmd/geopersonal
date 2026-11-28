const fs = require("fs");
const s = fs.readFileSync("E:/geo/output/chunk-1.js", "utf8");
const keys = ["setWorkspace", "attachWorkspace", "workspace.set", "chooseWorkspace", "workspaceSelect", "selectWorkspace"];
for (const k of keys) {
  const idxs = [];
  let from = 0;
  while (true) { const i = s.indexOf(k, from); if (i < 0) break; idxs.push(i); from = i + 1; if (idxs.length > 8) break; }
  console.log(k + " -> " + idxs.length + " hits " + JSON.stringify(idxs.slice(0, 6)));
}
// print context of first setWorkspace
const i = s.indexOf("setWorkspace");
if (i > 0) console.log("CTX: " + s.slice(Math.max(0, i - 1200), i + 1200).replace(/\s+/g, " "));
