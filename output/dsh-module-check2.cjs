const http = require('node:http');

const TOKEN = 'Aq3PgmqAByL2fgUzBVwkB958UYv1m4PbZ-PMqurkTt0';

function req(path, cookie, redirects = 0) {
  return new Promise((resolve) => {
    const headers = { Accept: '*/*' };
    if (cookie) headers.Cookie = cookie;
    const r = http.request({ host: '127.0.0.1', port: 3080, path, method: 'GET', headers }, (res) => {
      let len = 0;
      const chunks = [];
      res.on('data', (c) => { len += c.length; if (chunks.length < 200) chunks.push(c); });
      res.on('end', async () => {
        const setCookie = res.headers['set-cookie'] || [];
        const nextCookie = setCookie.length ? setCookie.map((c) => c.split(';')[0]).join('; ') : cookie;
        if ((res.statusCode === 303 || res.statusCode === 302) && redirects < 3 && res.headers.location) {
          const loc = res.headers.location;
          const p = loc.startsWith('http') ? new URL(loc).pathname + (new URL(loc).search || '') : loc;
          const out = await req(p, nextCookie || cookie, redirects + 1);
          out.setCookie = setCookie;
          resolve(out);
          return;
        }
        resolve({
          status: res.statusCode,
          len,
          contentType: res.headers['content-type'],
          body: Buffer.concat(chunks).toString('utf8'),
          setCookie,
        });
      });
    });
    r.on('error', (e) => resolve({ status: 0, error: e.message }));
    r.setTimeout(20000, () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
    r.end();
  });
}

(async () => {
  const home = await req('/?token=' + TOKEN);
  const cookie = (home.setCookie || []).map((c) => c.split(';')[0]).join('; ');
  console.log('HOME status=' + home.status + ' bytes=' + home.len + ' cookie=' + (cookie ? 'yes' : 'no'));

  const html = home.body || '';
  const refs = [...html.matchAll(/(?:href|src)="(plugins\?[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  const uniq = [...new Set(refs)];
  console.log('MODULE_CHUNKS=' + uniq.length);

  for (const rel of uniq) {
    for (const prefix of ['/' + rel, '/' + rel.replace('plugins??', 'plugins/??')]) {
      const r = await req(prefix, cookie);
      console.log(`[${r.status}] bytes=${r.len} ${prefix.slice(0, 90)}...`);
      if (r.status === 200) break;
    }
  }

  const probes = [
    '/plugins/??@cloudbase/dsh-plugin/client.js',
    '/plugins??@cloudbase/dsh-plugin/client.js',
    '/plugins/@cloudbase/dsh-plugin/client.js',
  ];
  console.log('--- single module probes ---');
  for (const p of probes) {
    const r = await req(p, cookie);
    console.log(`[${r.status}] bytes=${r.len} ${p}`);
    if (r.status === 200) console.log('   head: ' + r.body.slice(0, 200).replace(/\s+/g, ' '));
  }
})();
