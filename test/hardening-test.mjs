import { BASE, ADMIN_USER, ADMIN_PASS, LEAD_SECRET } from './_env.mjs';
// 加固回归：分页上界、非法日期过滤、CSV 公式注入、服务端错误不回显内部细节

const checks = [];
function check(name, pass, extra) {
  checks.push({ name, pass: !!pass, extra: extra === undefined ? null : extra });
}

async function post(path, body, headers) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: JSON.stringify(body)
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* ignore */ }
  return { status: r.status, json, text };
}

(async () => {
  const login = await post('/api-login', { username: ADMIN_USER, password: ADMIN_PASS });
  const token = login.json && login.json.token;
  check('admin 登录成功', !!token);

  // 1) 深分页不应 500
  const deep = await post('/api-admin', { action: 'lead_list', token, page: 100000000, pageSize: 10 });
  check('page=1e8 不 500', deep.status === 200, deep.status);

  // 2) 非法 from/to 被忽略而不是 22007 → 500
  const badDate = await post('/api-admin', { action: 'lead_list', token, page: 1, pageSize: 10, from: 'abc', to: 'nonsense' });
  check('非法 from/to 返回 200', badDate.status === 200, badDate.status);

  // 3) 内部错误不回显 PG 细节
  const badAction = await post('/api-admin', { action: 'no_such_action', token });
  const leak = JSON.stringify(badAction.json || {});
  check('错误响应不含 detail 字段', leak.indexOf('"detail"') < 0, leak.slice(0, 80));

  // 4) CSV 公式注入：= 开头的品牌名导出时前置单引号
  const probeId = 'formula-probe-' + Date.now();
  const brand = '=HYPERLINK("http://x","click")';
  const ins = await post('/api-lead', { brandName: brand, phone: '13600003333', jobId: probeId }, { 'x-ingest-secret': LEAD_SECRET });
  check('探针线索写入成功', ins.status === 200 && ins.json && ins.json.ok, ins.status);

  const exp = await post('/api-admin', { action: 'lead_export', token, source: 'geo-app', reveal: true });
  const csv = (exp.json && exp.json.data && exp.json.data.csv) || '';
  const line = csv.split(/\r?\n/).find((l) => l.indexOf('HYPERLINK') >= 0) || '';
  check('CSV 公式被单引号中和', line.indexOf("'=HYPERLINK") >= 0 || line.indexOf(",'=") >= 0, line.slice(0, 60));

  console.log(JSON.stringify({
    probeLead: { jobId: probeId, id: (ins.json && ins.json.id) || null },
    checks,
    passed: checks.filter((c) => c.pass).length,
    failed: checks.filter((c) => !c.pass).length
  }, null, 2));
  process.exit(checks.some((c) => !c.pass) ? 1 : 0);
})();
