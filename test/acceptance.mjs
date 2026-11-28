import { BASE } from './_env.mjs';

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

function short(s, n) {
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

(async () => {
  const mark = 'S3-' + Date.now();
  let token = '';
  const out = {};

  // 1) 登录
  const login = await post('/api-login', { username: process.env.QA_ADMIN_USER || 'admin', password: process.env.QA_ADMIN_PASSWORD || '' });
  out.login = { status: login.status, ok: login.json && login.json.ok, tokenPrefix: login.json && login.json.token ? login.json.token.slice(0, 24) + '…' : null, user: login.json && login.json.user };
  token = (login.json && login.json.token) || '';

  // 2) 创建内容
  const create = await post('/api-admin', { action: 'content_create', token, title: mark + ' 验收内容', category: '验收', tags: '验收,自动化', status: 'published', body: '这是阶段3自动化验收写入的正文内容。' });
  out.create = { status: create.status, ok: create.json && create.json.ok, data: create.json && create.json.data };
  const contentId = create.json && create.json.data && create.json.data.id;

  // 3) 列表查询
  const list = await post('/api-admin', { action: 'content_list', token, page: 1, pageSize: 5, keyword: mark });
  const found = (list.json && list.json.data && list.json.data.list) || [];
  out.list = {
    status: list.status,
    ok: list.json && list.json.ok,
    total: list.json && list.json.data && list.json.data.total,
    firstRow: found[0] ? { id: found[0].id, title: found[0].title, status: found[0].status, author_name: found[0].author_name, tags: found[0].tags } : null
  };

  // 4) 导出 CSV
  const exp = await post('/api-admin', { action: 'export_csv', token, keyword: mark });
  const csv = (exp.json && exp.json.data && exp.json.data.csv) || '';
  const csvLines = csv.split(/\r?\n/);
  out.export = {
    status: exp.status,
    ok: exp.json && exp.json.ok,
    filename: exp.json && exp.json.data && exp.json.data.filename,
    count: exp.json && exp.json.data && exp.json.data.count,
    header: short(csvLines[0], 120),
    row: short(csvLines[1], 160),
    containsMarker: csv.indexOf(mark) >= 0
  };

  // 5) 附加：用户列表 / 日志列表 / 错误密码（防爆破日志）
  const users = await post('/api-admin', { action: 'user_list', token, page: 1, pageSize: 5 });
  out.userList = { status: users.status, ok: users.json && users.json.ok, total: users.json && users.json.data && users.json.data.total, users: ((users.json && users.json.data && users.json.data.list) || []).map(u => u.username + ':' + u.role) };

  const logs = await post('/api-admin', { action: 'log_list', token, page: 1, pageSize: 3 });
  out.logList = { status: logs.status, ok: logs.json && logs.json.ok, total: logs.json && logs.json.data && logs.json.data.total, first: ((logs.json && logs.json.data && logs.json.data.list) || [])[0] };

  const badLogin = await post('/api-login', { username: 'admin', password: 'wrong-password' });
  out.badLogin = { status: badLogin.status, ok: badLogin.json && badLogin.json.ok, code: badLogin.json && badLogin.json.code, message: badLogin.json && badLogin.json.message };

  const noToken = await post('/api-admin', { action: 'content_list' });
  out.noToken = { status: noToken.status, code: noToken.json && noToken.json.code };

  out.contentId = contentId;
  out.mark = mark;
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
})();
