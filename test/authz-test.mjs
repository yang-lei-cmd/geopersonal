// 权限与打码 oracle 回归（对应审核报告 P0-1 / P1-2 / P1-4）
import { BASE, ADMIN_USER, ADMIN_PASS, EDITOR_USER, EDITOR_PASS } from './_env.mjs';

const checks = [];
function check(name, pass, extra) {
  checks.push({ name, pass: !!pass, extra: extra === undefined ? null : extra });
}

async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* ignore */ }
  return { status: r.status, json, text };
}

async function login(u, p) {
  const r = await post('/api-login', { username: u, password: p });
  return r.json && r.json.token;
}

(async () => {
  const adminToken = await login(ADMIN_USER, ADMIN_PASS);
  const editorToken = await login(EDITOR_USER, EDITOR_PASS);
  check('admin 登录', !!adminToken);
  check('editor 登录', !!editorToken);
  if (!adminToken || !editorToken) {
    console.log(JSON.stringify({ checks, passed: 0, failed: checks.length }, null, 2));
    process.exit(1);
  }

  // P0-1：原型键不能穿透 handler 白名单，且响应里不能出现口令摘要
  for (const action of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const r = await post('/api-admin', { action, token: editorToken });
    check('原型键被拒: ' + action, r.status === 400 || r.status === 403, r.status);
    check('原型键响应无 password_hash: ' + action, r.text.indexOf('password_hash') < 0);
  }

  // P1-4：viewer 只读可用、写被拒
  const viewerName = 'qa_viewer';
  const viewerPass = 'Viewer#2026';
  const created = await post('/api-admin', {
    action: 'user_create',
    token: adminToken,
    username: viewerName,
    password: viewerPass,
    display_name: 'QA 只读',
    role: 'viewer',
    status: 'active'
  });
  if (created.status !== 200) {
    await post('/api-admin', {
      action: 'user_reset_password',
      token: adminToken,
      id: (created.json && created.json.data && created.json.data.id) || undefined,
      newPassword: viewerPass
    });
  }
  let viewerToken = await login(viewerName, viewerPass);
  if (!viewerToken) {
    const list = await post('/api-admin', { action: 'user_list', token: adminToken, keyword: viewerName, pageSize: 5 });
    const row = ((list.json && list.json.data && list.json.data.list) || [])[0];
    if (row) {
      await post('/api-admin', { action: 'user_reset_password', token: adminToken, id: row.id, newPassword: viewerPass });
      await post('/api-admin', { action: 'user_set_status', token: adminToken, id: row.id, status: 'active' });
      viewerToken = await login(viewerName, viewerPass);
    }
  }
  check('viewer 可登录', !!viewerToken, viewerToken ? null : '重置密码/启用后仍失败');

  if (viewerToken) {
    for (const action of ['content_list', 'lead_list', 'job_list']) {
      const r = await post('/api-admin', { action, token: viewerToken, pageSize: 1 });
      check('viewer 只读可用: ' + action, r.status === 200, r.status);
    }
    for (const action of ['content_create', 'import_csv', 'export_csv', 'export_job_create']) {
      const r = await post('/api-admin', { action, token: viewerToken });
      check('viewer 写被拒: ' + action, r.status === 403, r.status);
    }
    const reveal = await post('/api-admin', { action: 'lead_reveal', token: viewerToken, id: 'x' });
    check('viewer 揭示被拒', reveal.status === 403, reveal.status);
  }

  // P1-2：keyword 不再下推到 phone/email，手机号子串 oracle 失效
  const oracle = await post('/api-admin', { action: 'lead_list', token: editorToken, keyword: '136000', pageSize: 5 });
  const oracleTotal = (oracle.json && oracle.json.data && oracle.json.data.total) || 0;
  check('手机号子串不再命中', oracle.status === 200 && oracleTotal === 0, oracleTotal);

  // 清理：停用测试 viewer
  const list = await post('/api-admin', { action: 'user_list', token: adminToken, keyword: viewerName, pageSize: 5 });
  const row = ((list.json && list.json.data && list.json.data.list) || [])[0];
  if (row) await post('/api-admin', { action: 'user_set_status', token: adminToken, id: row.id, status: 'disabled' });

  console.log(JSON.stringify({ checks, passed: checks.filter((c) => c.pass).length, failed: checks.filter((c) => !c.pass).length }, null, 2));
  process.exit(checks.some((c) => !c.pass) ? 1 : 0);
})();
