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

const out = {};
function brief(x) {
  return { status: x.status, ok: x.json && x.json.ok, code: x.json && x.json.code, message: x.json && x.json.message, data: x.json && x.json.data };
}

(async () => {
  // ---------- admin ----------
  const adminLogin = await post('/api-login', { username: ADMIN_USER, password: ADMIN_PASS });
  if (!adminLogin.json || !adminLogin.json.token) {
    console.log('ADMIN LOGIN FAILED', JSON.stringify(adminLogin));
    process.exit(1);
  }
  const aTok = adminLogin.json.token;

  // 1) 标签筛选：AND 语义
  const t1 = await post('/api-admin', { action: 'content_list', token: aTok, tags: '验收' });
  const t2 = await post('/api-admin', { action: 'content_list', token: aTok, tags: '验收,自动化' });
  const t3 = await post('/api-admin', { action: 'content_list', token: aTok, tags: '不存在的标签' });
  out.tagFilter = {
    tags_验收_total: t1.json.data.total,
    tags_验收_自动化_total: t2.json.data.total,
    tags_不存在_total: t3.json.data.total,
    sample: (t1.json.data.list[0] || {}).tags
  };

  // 2) 建两个 editor（幂等：已存在则忽略）
  for (const u of [EDITOR_USER, 'editor02']) {
    const c = await post('/api-admin', { action: 'user_create', token: aTok, username: u, password: EDITOR_PASS, role: 'editor', display_name: u === EDITOR_USER ? '编辑一号' : '编辑二号' });
    out['create_' + u] = { status: c.status, ok: c.json.ok, message: c.json.message || '已创建' };
  }

  // admin 名下一条内容（用于越权测试）
  const adminList = await post('/api-admin', { action: 'content_list', token: aTok, keyword: 'S3-', pageSize: 1 });
  let adminContentId = adminList.json.data.list[0] && adminList.json.data.list[0].id;
  if (!adminContentId) {
    const anyList = await post('/api-admin', { action: 'content_list', token: aTok, pageSize: 1 });
    adminContentId = anyList.json.data.list[0] && anyList.json.data.list[0].id;
  }
  if (!adminContentId) adminContentId = '00000000-0000-0000-0000-000000000000';

  // ---------- editor01 ----------
  const eLogin = await post('/api-login', { username: EDITOR_USER, password: EDITOR_PASS });
  if (!eLogin.json || !eLogin.json.token) {
    console.log('EDITOR LOGIN FAILED', JSON.stringify(eLogin));
    process.exit(1);
  }
  const eTok = eLogin.json.token;
  out.editorLogin = { status: eLogin.status, role: eLogin.json.user && eLogin.json.user.role };

  const forbiddenUpdate = await post('/api-admin', { action: 'content_update', token: eTok, id: adminContentId, title: '越权改名' });
  const forbiddenDelete = await post('/api-admin', { action: 'content_delete', token: eTok, id: adminContentId });
  const forbiddenStatus = await post('/api-admin', { action: 'content_set_status', token: eTok, id: adminContentId, status: 'archived' });
  const forbiddenUserList = await post('/api-admin', { action: 'user_list', token: eTok });

  out.editorPermission = {
    update_admin_content: brief(forbiddenUpdate),
    delete_admin_content: brief(forbiddenDelete),
    set_status_admin_content: brief(forbiddenStatus),
    user_list_admin_only: brief(forbiddenUserList)
  };

  // editor 自己的内容：可改
  const ownCreate = await post('/api-admin', { action: 'content_create', token: eTok, title: '编辑器01的内容-' + Date.now(), category: '编辑器', tags: 'editor,rbac', status: 'draft' });
  const ownId = ownCreate.json.data.id;
  const ownUpdate = await post('/api-admin', { action: 'content_update', token: eTok, id: ownId, body: '编辑器可改自己的正文' });
  const ownPublish = await post('/api-admin', { action: 'content_set_status', token: eTok, id: ownId, status: 'published' });

  out.editorOwnContent = {
    create: { status: ownCreate.status, id: ownId },
    update: brief(ownUpdate),
    publish: brief(ownPublish)
  };

  // can_edit 标记：editor 视角下，admin 的内容 false，自己的 true
  const eList = await post('/api-admin', { action: 'content_list', token: eTok, pageSize: 20 });
  const ownRow = (eList.json.data.list || []).find((r) => r.id === ownId);
  const adminRow = (eList.json.data.list || []).find((r) => r.id === adminContentId);
  out.canEditFlags = {
    total: eList.json.data.total,
    own_can_edit: ownRow ? ownRow.can_edit : null,
    admin_row_can_edit: adminRow ? adminRow.can_edit : null
  };

  // ---------- 异步大文件导出 ----------
  const jc = await post('/api-admin', { action: 'export_job_create', token: aTok, status: 'published' });
  const jobId = jc.json.data.jobId;
  let step = null;
  const trail = [];
  for (let i = 0; i < 10; i++) {
    step = await post('/api-admin', { action: 'export_job_step', token: aTok, jobId, pageSize: 500 });
    trail.push({ i, status: step.json.data.status, processed: step.json.data.processed, total: step.json.data.total, chunkRows: step.json.data.chunkRows });
    if (step.json.data.done) break;
  }
  const dl = await post('/api-admin', { action: 'export_job_download', token: aTok, jobId });
  const csv = (dl.json.data && dl.json.data.csv) || '';
  out.asyncExport = {
    jobId,
    create: { status: jc.status, fileName: jc.json.data.fileName },
    steps: trail,
    download: {
      status: dl.status,
      ok: dl.json.ok,
      count: dl.json.data && dl.json.data.count,
      bytes: csv.length,
      header: csv.split(/\r?\n/)[0],
      lines: csv.split(/\r?\n/).filter(Boolean).length,
      containsAdminTitle: csv.indexOf('S3-') >= 0
    }
  };

  // editor 不能读别人创建的导出任务
  const crossJob = await post('/api-admin', { action: 'export_job_status', token: eTok, jobId });
  out.crossJobAccess = brief(crossJob);

  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
})();
