const http = require('node:http');
const fs = require('node:fs');
const TOKEN = 'Aq3PgmqAByL2fgUzBVwkB958UYv1m4PbZ-PMqurkTt0';

function get(path, cookie) {
  return new Promise((res) => {
    const h = { Accept: '*/*' };
    if (cookie) h.Cookie = cookie;
    const r = http.request({ host: '127.0.0.1', port: 3080, path, headers: h }, (x) => {
      const bufs = [];
      x.on('data', (c) => bufs.push(c));
      x.on('end', () => res({ s: x.statusCode, b: Buffer.concat(bufs), sc: x.headers['set-cookie'] || [], loc: x.headers.location }));
    });
    r.on('error', () => res({ s: 0, b: Buffer.from('') }));
    r.end();
  });
}

(async () => {
  const a = await get('/?token=' + TOKEN);
  const cookie = a.sc.map((c) => c.split(';')[0]).join('; ');
  const home = await get('/', cookie);
  const html = home.b.toString('utf8');
  const refs = [...html.matchAll(/(?:href|src)="(plugins\/\?\?[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  const uniq = [...new Set(refs)];
  console.log('CHUNKS=' + uniq.length);
  let i = 0;
  for (const rel of uniq) {
    i += 1;
    const p = '/' + rel;
    const r = await get(p, cookie);
    const out = `E:/geo/output/chunk-${i}.js`;
    fs.writeFileSync(out, r.b);
    console.log(`[${r.s}] bytes=${r.b.length} -> ${out} (${rel.slice(0, 60)}...)`);
  }
})();
