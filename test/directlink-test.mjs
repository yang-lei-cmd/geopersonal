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
  let step = null;
  for (let i = 0; i < 3; i++) {
    step = await post('/api-admin', { action: 'export_job_step', token, jobId, pageSize: 500 });
    if (step.json.data.done) break;
  }
  const st = await post('/api-admin', { action: 'export_job_status', token, jobId });
  const dl = await post('/api-admin', { action: 'export_job_download', token, jobId });

  let probe = null;
  if (dl.json.data && dl.json.data.mode === 'url' && dl.json.data.url) {
    const u = await fetch(dl.json.data.url);
    const t = await u.text();
    const lines = t.split(/\r?\n/).filter(Boolean);
    probe = {
      httpStatus: u.status,
      contentType: u.headers.get('content-type'),
      bytes: t.length,
      lines: lines.length,
      header: (lines[0] || '').replace('\uFEFF', '').slice(0, 80),
      hasS3: t.indexOf('S3-') >= 0,
      looksLikeJson: t.trim().startsWith('{"fd"')
    };
  }

  console.log(JSON.stringify({
    jobId,
    step: { status: step.json.data.status, processed: step.json.data.processed, total: step.json.data.total, done: step.json.data.done },
    jobStatus: st.json.data,
    download: {
      mode: dl.json.data && dl.json.data.mode,
      bytes: dl.json.data && dl.json.data.bytes,
      count: dl.json.data && dl.json.data.count,
      expiresIn: dl.json.data && dl.json.data.expiresIn,
      urlHead: dl.json.data && dl.json.data.url ? dl.json.data.url.slice(0, 110) : null,
      urlError: dl.json.data && dl.json.data.urlError
    },
    probe
  }, null, 2));
  process.exit(0);
})();
