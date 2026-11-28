import { BASE, ADMIN_USER, ADMIN_PASS } from './_env.mjs';

async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch (e) { /* ignore */ }
  return { status: r.status, json: j };
}

(async () => {
  const login = await post('/api-login', { username: ADMIN_USER, password: ADMIN_PASS });
  if (!login.json || !login.json.token) { console.log('LOGIN FAILED', JSON.stringify(login)); process.exit(1); }
  const token = login.json.token;

  const jc = await post('/api-admin', { action: 'export_job_create', token, keyword: 'S3-' });
  const jobId = jc.json.data.jobId;
  const steps = [];
  let last = null;
  for (let i = 0; i < 5; i++) {
    last = await post('/api-admin', { action: 'export_job_step', token, jobId, pageSize: 500 });
    steps.push({ status: last.json.data.status, processed: last.json.data.processed, total: last.json.data.total, done: last.json.data.done });
    if (last.json.data.done) break;
  }

  const st = await post('/api-admin', { action: 'export_job_status', token, jobId });
  const dl = await post('/api-admin', { action: 'export_job_download', token, jobId });

  let urlProbe = null;
  if (dl.json.data && dl.json.data.mode === 'url' && dl.json.data.url) {
    const r = await fetch(dl.json.data.url);
    const text = await r.text();
    const lines = text.split(/\r?\n/).filter(Boolean);
    urlProbe = {
      httpStatus: r.status,
      contentType: r.headers.get('content-type'),
      bytes: text.length,
      lines: lines.length,
      header: (lines[0] || '').slice(0, 90),
      hasS3Title: text.indexOf('S3-') >= 0
    };
  }

  console.log(JSON.stringify({
    jobId,
    steps,
    status: st.json.data,
    download: {
      mode: dl.json.data && dl.json.data.mode,
      count: dl.json.data && dl.json.data.count,
      bytes: dl.json.data && dl.json.data.bytes,
      urlHost: dl.json.data && dl.json.data.url ? new URL(dl.json.data.url).host : null,
      urlHasSign: dl.json.data && dl.json.data.url ? /q-sign|sign=/i.test(dl.json.data.url) : null,
      csLen: dl.json.data && dl.json.data.csv ? dl.json.data.csv.length : 0
    },
    urlProbe
  }, null, 2));
  process.exit(0);
})();
