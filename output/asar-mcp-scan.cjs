const fs = require('node:fs');
const path = require('node:path');

const asarPath = 'D:\\DeepSeek Harness\\resources\\app.asar';
const buf = fs.readFileSync(asarPath);
const headerSize = buf.readUInt32LE(4);
const headerJson = buf.slice(8, 8 + headerSize).toString('utf8');
const header = JSON.parse(headerJson);

const results = [];
function walk(node, prefix) {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const p = prefix ? prefix + '/' + name : name;
    if (entry.files) walk(entry, p);
    else if (/mcp/i.test(p) && /\.(js|mjs|cjs|json)$/.test(p)) results.push({ p, size: entry.size });
  }
}
walk(header, '');
console.log('MATCHES=' + results.length);
for (const r of results.slice(0, 60)) console.log(r.p + '  (' + r.size + ')');

// extract helper: find entry by path
function findEntry(target) {
  const parts = target.split('/').filter(Boolean);
  let cur = header;
  for (const part of parts) {
    if (!cur.files || !cur.files[part]) return null;
    cur = cur.files[part];
  }
  return cur;
}
const outDir = 'E:\\geo\\output\\asar_dump';
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
let n = 0;
function dump(node, prefix) {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const p = prefix ? prefix + '/' + name : name;
    if (entry.files) { dump(entry, p); continue; }
    if (/mcp/i.test(p) && /\.(js|mjs|cjs)$/.test(p) && n < 25) {
      const start = 8 + headerSize + Number(entry.offset);
      const content = buf.slice(start, start + entry.size);
      const safe = p.replace(/[\\/]/g, '__');
      fs.writeFileSync(path.join(outDir, safe), content);
      n++;
    }
  }
}
dump(header, '');
console.log('EXTRACTED=' + n + ' -> ' + outDir);
