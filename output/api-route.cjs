const fs = require("fs");
for (const f of ["E:/geo/output/chunk-1.js","E:/geo/output/chunk-2.js","E:/geo/output/chunk-3.js"]) {
  const s = fs.readFileSync(f, "utf8");
  const set = new Set();
  for (const m of s.matchAll(/`(\/api\/[a-zA-Z0-9_\/\-\$\{\}\.]+)`/g)) set.add(m[1]);
  for (const m of s.matchAll(/"(\/api\/[a-zA-Z0-9_\/\-]+)"/g)) set.add(m[1]);
  const ws = [...set].filter(x => /workspace|session|composer|input/i.test(x)).sort();
  console.log("### " + f + " total=" + set.size);
  console.log(ws.join("\n"));
}
