const http = require('node:http');

function get(path) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: 3080, path }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
    });
    req.on('error', (e) => resolve({ status: 0, error: e.message }));
    req.setTimeout(4000, () => { req.destroy(); resolve({ status: 0, error: 'timeout' }); });
  });
}

(async () => {
  for (const p of ['/', '/index.html']) {
    const r = await get(p);
    console.log('=== ' + p + ' status=' + r.status);
    if (r.body) {
      const m = r.body.match(/src="([^"]+\.js)"/g);
      console.log((m || []).join('\n'));
      const links = r.body.match(/href="([^"]+)"/g);
      console.log((links || []).slice(0, 10).join('\n'));
    }
  }
})();
