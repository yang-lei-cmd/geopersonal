const fs = require("fs");
const s = fs.readFileSync("E:/geo/output/chunk-1.js", "utf8");
const start = 3076620 + 10542 + 7000;
console.log(s.slice(start, start + 9000).replace(/\s+/g, " "));
