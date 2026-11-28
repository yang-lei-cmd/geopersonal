import { BASE, ADMIN_USER, ADMIN_PASS, JOB_SECRET } from './_env.mjs';
const ALLOWED = 'https://basic-cod-d4gklc8kg1f3cc079-1459328899.tcloudbaseapp.com';

async function call(path, headers, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
    body: JSON.stringify(body)
  });
  let j = null;
  try { j = JSON.parse(await r.text()); } catch (e) { /* ignore */ }
  return { status: r.status, acao: r.headers.get('access-control-allow-origin'), vary: r.headers.get('vary'), json: j };
}

const checks = [];
function check(name, pass, extra) {
  checks.push({ name, pass: !!pass, extra: extra === undefined ? null : extra });
}

(async () => {
  const loginAllowed = await call('/api-login', { Origin: ALLOWED }, { username: ADMIN_USER, password: ADMIN_PASS });
  const loginEvil = await call('/api-login', { Origin: 'https://evil.example' }, { username: ADMIN_USER, password: ADMIN_PASS });
  const loginNoOrigin = await call('/api-login', {}, { username: ADMIN_USER, password: ADMIN_PASS });

  check('白名单 Origin 回显 ACAO', loginAllowed.status === 200 && loginAllowed.acao === ALLOWED);
  check('白名单响应带 Vary: Origin', /origin/i.test(String(loginAllowed.vary || '')));
  check('非白名单 Origin 不回 ACAO', loginEvil.status === 200 && !loginEvil.acao);
  check('无 Origin 不回 ACAO', loginNoOrigin.status === 200 && !loginNoOrigin.acao);

  const token = loginAllowed.json && loginAllowed.json.token;
  const adminAllowed = await call('/api-admin', { Origin: ALLOWED }, { action: 'content_list', token, pageSize: 1 });
  const adminEvil = await call('/api-admin', { Origin: 'https://evil.example' }, { action: 'content_list', token, pageSize: 1 });
  check('api-admin 白名单回显', adminAllowed.status === 200 && adminAllowed.acao === ALLOWED);
  check('api-admin 非白名单不回显', adminEvil.status === 200 && !adminEvil.acao);

  const listPending = await call('/api-job', { 'x-ingest-secret': JOB_SECRET }, { op: 'list_pending', limit: 5 });
  check('api-job list_pending 200', listPending.status === 200 && Array.isArray(listPending.json && listPending.json.jobs));
  check('api-job 不给 ACAO（服务端接口）', !listPending.acao);

  const page = await fetch('https://basic-cod-d4gklc8kg1f3cc079-1459328899.tcloudbaseapp.com/admin/');
  const html = await page.text();
  check('管理页 200', page.status === 200);
  check('管理页含 CSP meta', html.indexOf('Content-Security-Policy') >= 0);

  console.log(JSON.stringify({
    loginAllowed: { status: loginAllowed.status, acao: loginAllowed.acao, vary: loginAllowed.vary },
    loginEvil: { status: loginEvil.status, acao: loginEvil.acao },
    loginNoOrigin: { status: loginNoOrigin.status, acao: loginNoOrigin.acao },
    adminAllowed: { status: adminAllowed.status, acao: adminAllowed.acao },
    adminEvil: { status: adminEvil.status, acao: adminEvil.acao },
    listPending: { status: listPending.status, jobs: (listPending.json && listPending.json.jobs || []).length },
    pageBytes: html.length,
    checks,
    passed: checks.filter((c) => c.pass).length,
    failed: checks.filter((c) => !c.pass).length
  }, null, 2));

  process.exit(checks.some((c) => !c.pass) ? 1 : 0);
})();
