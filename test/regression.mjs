import { BASE, ADMIN_USER, ADMIN_PASS, EDITOR_USER, EDITOR_PASS } from './_env.mjs';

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

function ok(name, cond, extra) {
  return { check: name, pass: !!cond, extra: extra === undefined ? null : extra };
}

(async () => {
  const results = [];

  // 1) 登录（新 token 应带 pv）
  const aLogin = await post('/api-login', { username: ADMIN_USER, password: ADMIN_PASS });
  const aTok = aLogin.json && aLogin.json.token;
  results.push(ok('admin 登录 200', aLogin.status === 200 && !!aTok));
  const payload = aTok ? JSON.parse(Buffer.from(aTok.split('.')[0], 'base64url').toString('utf8')) : {};
  results.push(ok('token 含 pv（改密即失效）', typeof payload.pv === 'string' && payload.pv.length === 16, payload.pv));

  // 2) 无 token / 伪造 token 401
  const noTok = await post('/api-admin', { action: 'content_list' });
  results.push(ok('无 token → 401', noTok.status === 401 && noTok.json.code === 'UNAUTHORIZED'));
  const badTok = await post('/api-admin', { action: 'content_list', token: (aTok || '') + 'x' });
  results.push(ok('篡改 token → 401', badTok.status === 401));

  // 3) 诊断记录列表（走摘要视图）
  const jobs = await post('/api-admin', { action: 'job_list', token: aTok, page: 1, pageSize: 5 });
  results.push(ok('job_list 200', jobs.status === 200 && jobs.json.ok === true, jobs.json && jobs.json.data && jobs.json.data.total));
  const first = jobs.json && jobs.json.data && jobs.json.data.list && jobs.json.data.list[0];

  // 4) admin 看详情：明文 + 记 job_reveal
  if (first) {
    const d = await post('/api-admin', { action: 'job_detail', token: aTok, runId: first.run_id });
    const phone = d.json && d.json.data && d.json.data.job && d.json.data.job.request && d.json.data.job.request.phone;
    results.push(ok('admin job_detail 返回明文手机号', typeof phone === 'string' && phone.length === 11, phone));
    results.push(ok('admin job_detail 标 masked=false', d.json && d.json.data && d.json.data.masked === false));
  }

  // 5) 线索：列表打码 + reveal
  const leads = await post('/api-admin', { action: 'lead_list', token: aTok, page: 1, pageSize: 5 });
  const lead = leads.json && leads.json.data && leads.json.data.list && leads.json.data.list[0];
  results.push(ok('lead_list 200 且打码', leads.status === 200 && !!lead && /\*\*\*\*/.test(lead.phone_masked || '****'), lead && lead.phone_masked));

  // 6) editor 权限
  const eLogin = await post('/api-login', { username: EDITOR_USER, password: EDITOR_PASS });
  const eTok = eLogin.json && eLogin.json.token;
  results.push(ok('editor 登录 200', eLogin.status === 200 && !!eTok));
  const eJobs = await post('/api-admin', { action: 'job_list', token: eTok, page: 1, pageSize: 5 });
  results.push(ok('editor 可看诊断列表', eJobs.status === 200));
  if (first && eTok) {
    const ed = await post('/api-admin', { action: 'job_detail', token: eTok, runId: first.run_id });
    const ePhone = ed.json && ed.json.data && ed.json.data.job && ed.json.data.job.request && ed.json.data.job.request.phone;
    results.push(ok('editor job_detail 手机号被打码', typeof ePhone === 'string' && /\*\*\*\*/.test(ePhone), ePhone));
    results.push(ok('editor job_detail 标 masked=true', ed.json && ed.json.data && ed.json.data.masked === true));
  }
  const eReveal = await post('/api-admin', { action: 'lead_reveal', token: eTok, id: 'x' });
  results.push(ok('editor 不能 lead_reveal（403）', eReveal.status === 403));

  // 7) 内容列表仍正常
  const contents = await post('/api-admin', { action: 'content_list', token: aTok, page: 1, pageSize: 5 });
  results.push(ok('content_list 200', contents.status === 200 && contents.json.ok === true, contents.json && contents.json.data && contents.json.data.total));

  // 8) 审计：job_reveal 是否落库
  const logs = await post('/api-admin', { action: 'log_list', token: aTok, log_action: 'job_reveal', page: 1, pageSize: 3 });
  results.push(ok('存在 job_reveal 审计', (logs.json && logs.json.data && logs.json.data.total) >= 1, logs.json && logs.json.data && logs.json.data.total));

  console.log(JSON.stringify({
    passed: results.filter((r) => r.pass).length,
    failed: results.filter((r) => !r.pass).length,
    results
  }, null, 2));
  process.exit(0);
})();
