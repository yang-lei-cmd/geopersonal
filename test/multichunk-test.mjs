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

  // 1) 造 120 行做多分块导出测试
  const lines = ['title,category,tags,status,body'];
  for (let i = 1; i <= 120; i++) {
    lines.push('AsyncTest-' + String(i).padStart(3, '0') + ',异步测试,async,批量,' + '第' + i + '行正文');
  }
  const imp = await post('/api-admin', { action: 'import_csv', token, csv: lines.join('\n') });
  console.log('IMPORT', imp.status, JSON.stringify(imp.json.data || imp.json));

  // 2) 异步导出：pageSize=100 → 期望 2 个分块
  const jc = await post('/api-admin', { action: 'export_job_create', token, keyword: 'AsyncTest-', pageSize: 100 });
  const jobId = jc.json.data.jobId;
  const trail = [];
  let step = null;
  for (let i = 0; i < 10; i++) {
    step = await post('/api-admin', { action: 'export_job_step', token, jobId, pageSize: 100 });
    trail.push({ i, status: step.json.data.status, processed: step.json.data.processed, total: step.json.data.total, chunkRows: step.json.data.chunkRows });
    if (step.json.data.done) break;
  }
  const dl = await post('/api-admin', { action: 'export_job_download', token, jobId });
  const csv = (dl.json.data && dl.json.data.csv) || '';
  const bodyLines = csv.split(/\r?\n/).filter(Boolean);

  console.log(JSON.stringify({
    jobId,
    steps: trail,
    download: {
      ok: dl.json.ok,
      count: dl.json.data && dl.json.data.count,
      bytes: csv.length,
      totalLines: bodyLines.length,
      headerCount: bodyLines.filter((l) => l.startsWith('id,title,')).length,
      firstDataLine: (bodyLines[1] || '').slice(0, 80),
      lastDataLine: (bodyLines[bodyLines.length - 1] || '').slice(0, 80),
      containsAll120: bodyLines.length === 121 && csv.indexOf('AsyncTest-120') >= 0
    }
  }, null, 2));
  process.exit(0);
})();
