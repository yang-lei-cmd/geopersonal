const fs = require("fs");
const s = fs.readFileSync("E:/geo/output/chunk-1.js", "utf8");
const start = 3076620;
const region = s.slice(start, start + 14000);
// find the component definitions after css
const jsxIdx = region.indexOf("react_jsx_runtime.jsx");
console.log("REGION_LEN=" + region.length + " firstJsx=" + jsxIdx);
// trim css block
const cssEnd = region.indexOf("`;function");
console.log("cssEnd=" + cssEnd);
console.log(region.slice(Math.max(0, cssEnd), cssEnd + 7000).replace(/\s+/g, " "));
