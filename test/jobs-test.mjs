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

const checks = [];
function check(name, pass, extra) {
  checks.push({ name, pass: !!pass, extra: extra === undefined ? null : extra });
}

(async () => {
  const login = await post('/api-login', { username: ADMIN_USER, password: ADMIN_PASS });
  if (!login.json || !login.json.token) { console.log('LOGIN FAILED', JSON.stringify(login)); process.exit(1); }
  const token = login.json.token;

  const list = await post('/api-admin', { action: 'job_list', token, page: 1, pageSize: 10 });
  check('job_list 200', list.status === 200 && list.json && list.json.ok === true);

  const rows = (list.json && list.json.data && list.json.data.list) || [];
  const first = rows[0];
  check('列表行含 run_id', rows.length === 0 || !!first.run_id);

  // 用列表里的真实 run_id 验详情，不再依赖已清理的固定 id
  const detail = first ? await post('/api-admin', { action: 'job_detail', token, runId: first.run_id }) : null;
  if (detail) {
    check('job_detail 200', detail.status === 200 && detail.json && detail.json.ok === true);
    check('详情 brand 与列表一致', !!(detail.json && detail.json.data && detail.json.data.job
      && detail.json.data.job.request
      && detail.json.data.job.request.brandName === first.brand_name));
    check('admin 可见明文手机号', !!(detail.json && detail.json.data && detail.json.data.masked === false));
  }

  console.log(JSON.stringify({
    total: rows.length,
    rows: rows.map((r) => ({ run_id: r.run_id, brand: r.brand_name, status: r.status, mention_rate: r.mention_rate, phone: r.phone_masked })),
    checks,
    passed: checks.filter((c) => c.pass).length,
    failed: checks.filter((c) => !c.pass).length
  }, null, 2));

  process.exit(checks.some((c) => !c.pass) ? 1 : 0);
})();
