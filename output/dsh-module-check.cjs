const http = require('node:http');

const TOKEN = 'Aq3PgmqAByL2fgUzBVwkB958UYv1m4PbZ-PMqurkTt0';
const HOST = '127.0.0.1';
const PORT = 3080;

function req(path, cookie) {
  return new Promise((resolve) => {
    const headers = { Accept: '*/*' };
    if (cookie) headers.Cookie = cookie;
    const r = http.request({ host: HOST, port: PORT, path, method: 'GET', headers }, (res) => {
      let len = 0;
      const chunks = [];
      res.on('data', (c) => { len += c.length; if (chunks.length < 40) chunks.push(c); });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, len, contentType: res.headers['content-type'], body, setCookie: res.headers['set-cookie'] });
      });
    });
    r.on('error', (e) => resolve({ status: 0, error: e.message }));
    r.setTimeout(15000, () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
    r.end();
  });
}

(async () => {
  const home = await req('/?token=' + TOKEN);
  const setCookie = home.setCookie || [];
  const cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
  console.log('HOME status=' + home.status + ' cookie=' + (cookie ? cookie.slice(0, 40) + '...' : 'NONE'));

  const html = home.body;
  const hrefs = [...html.matchAll(/href="(plugins\/\?\?[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  const scripts = [...html.matchAll(/src="(plugins\/\?\?[^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));
  const all = [...new Set([...hrefs, ...scripts])];
  console.log('MODULE_CHUNKS=' + all.length);

  for (const rel of all) {
    const path = '/' + rel;
    const r = await req(path, cookie);
    const mods = rel.split('??')[1]?.split('&')[0].split(',').length || 0;
    console.log(`status=${r.status} bytes=${r.len} modules=${mods} ct=${r.contentType || '-'}`);
    if (r.status !== 200 && r.body) console.log('   BODY: ' + r.body.slice(0, 300).replace(/\s+/g, ' '));
  }

  // also probe the cloudbase client module alone
  const cb = await req('/plugins/??@cloudbase/dsh-plugin/client.js', cookie);
  console.log('cloudbase-alone status=' + cb.status + ' bytes=' + cb.len);
  if (cb.body) console.log('   head: ' + cb.body.slice(0, 400).replace(/\s+/g, ' '));
})();
