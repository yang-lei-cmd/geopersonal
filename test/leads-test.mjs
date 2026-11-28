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

(async () => {
  const out = {};

  // ---- admin ----
  const aLogin = await post('/api-login', { username: ADMIN_USER, password: ADMIN_PASS });
  const aTok = aLogin.json.token;

  const list = await post('/api-admin', { action: 'lead_list', token: aTok, page: 1, pageSize: 10 });
  out.adminList = {
    status: list.status,
    total: list.json.data.total,
    can_reveal: list.json.data.can_reveal,
    rows: list.json.data.list.map((r) => ({ source: r.source, brand: r.brand_name, phone: r.phone_masked, email: r.email_masked }))
  };

  const target = list.json.data.list.find((r) => r.source === 'geo-app');
  const reveal = await post('/api-admin', { action: 'lead_reveal', token: aTok, id: target.id });
  out.adminReveal = { status: reveal.status, phone: reveal.json.data && reveal.json.data.phone, email: reveal.json.data && reveal.json.data.email };

  const expAdmin = await post('/api-admin', { action: 'lead_export', token: aTok, source: 'geo-app', reveal: true });
  const csvAdmin = (expAdmin.json.data && expAdmin.json.data.csv) || '';
  out.adminExport = {
    status: expAdmin.status,
    count: expAdmin.json.data && expAdmin.json.data.count,
    revealed: expAdmin.json.data && expAdmin.json.data.revealed,
    dataLine: (csvAdmin.split(/\r?\n/)[1] || '').slice(0, 120)
  };

  // ---- editor ----
  const eLogin = await post('/api-login', { username: EDITOR_USER, password: EDITOR_PASS });
  const eTok = eLogin.json.token;

  const eList = await post('/api-admin', { action: 'lead_list', token: eTok, page: 1, pageSize: 10 });
  out.editorList = {
    status: eList.status,
    total: eList.json.data.total,
    can_reveal: eList.json.data.can_reveal,
    sample: eList.json.data.list.slice(0, 2).map((r) => ({ brand: r.brand_name, phone: r.phone_masked }))
  };

  const eReveal = await post('/api-admin', { action: 'lead_reveal', token: eTok, id: target.id });
  out.editorReveal = { status: eReveal.status, code: eReveal.json.code, message: eReveal.json.message };

  const eExp = await post('/api-admin', { action: 'lead_export', token: eTok, source: 'geo-app', reveal: true });
  const csvEd = (eExp.json.data && eExp.json.data.csv) || '';
  out.editorExport = {
    status: eExp.status,
    revealed: eExp.json.data && eExp.json.data.revealed,
    dataLine: (csvEd.split(/\r?\n/)[1] || '').slice(0, 120)
  };

  const checks = [];
  function check(name, pass, extra) {
    checks.push({ name, pass: !!pass, extra: extra === undefined ? null : extra });
  }
  const maskedOk = (out.adminList.rows || []).every(function (r) {
    return !r.phone || r.phone.indexOf('****') >= 0;
  });
  check('admin 列表全部打码', out.adminList.status === 200 && maskedOk);
  check('admin 可查看明文（11 位）', out.adminReveal.status === 200 && typeof out.adminReveal.phone === 'string' && out.adminReveal.phone.length === 11);
  check('admin 导出含明文', out.adminExport.revealed === true && /1\d{10}/.test(out.adminExport.dataLine || ''));
  check('editor 无查看权限', out.editorList.can_reveal === false);
  check('editor 越权 reveal 403', out.editorReveal.status === 403);
  check('editor 导出强制打码', out.editorExport.revealed === false && (out.editorExport.dataLine || '').indexOf('****') >= 0);

  console.log(JSON.stringify(Object.assign({}, out, {
    checks: checks,
    passed: checks.filter(function (c) { return c.pass; }).length,
    failed: checks.filter(function (c) { return !c.pass; }).length
  }), null, 2));
  process.exit(checks.some(function (c) { return !c.pass; }) ? 1 : 0);
})();
