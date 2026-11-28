'use strict';
/**
 * api-admin —— 管理后台统一入口（action 分发）
 * 全部 action 先验 HMAC token（uid/role/exp），再校验角色：
 *   - 仅 admin：user_*、log_list
 *   - admin+editor：content_*、import_csv、export_csv
 * 访问 PG 走 @cloudbase/node-sdk 的 app.rdb()（PG 运行时）
 */
const crypto = require('crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tcb = require('@cloudbase/node-sdk');
const bcrypt = require('bcryptjs');
const COS = require('cos-nodejs-sdk-v5');

const ENV_ID = process.env.TCB_ENV || process.env.SCF_NAMESPACE || 'basic-cod-d4gklc8kg1f3cc079';
const app = tcb.init({ env: ENV_ID });
const db = app.rdb();

// 云函数运行时自带临时密钥；直连 COS 做流式上传（PG 存储的 SDK 通道对大文件不可用）
const COS_BUCKET = process.env.COS_BUCKET || '6261-basic-cod-d4gklc8kg1f3cc079-1459328899';
const COS_REGION = process.env.COS_REGION || 'ap-shanghai';
const cos = new COS({
  SecretId: process.env.TENCENTCLOUD_SECRETID || '',
  SecretKey: process.env.TENCENTCLOUD_SECRETKEY || '',
  SecurityToken: process.env.TENCENTCLOUD_SESSIONTOKEN || ''
});

function cosPut(key, filePath) {
  return new Promise(function (resolve, reject) {
    cos.putObject(
      {
        Bucket: COS_BUCKET,
        Region: COS_REGION,
        Key: key,
        Body: fs.createReadStream(filePath),
        ContentType: 'text/csv; charset=utf-8'
      },
      function (err, data) {
        if (err) reject(err);
        else resolve(data);
      }
    );
  });
}

function cosSignedUrl(bucket, region, key, expires) {
  return new Promise(function (resolve, reject) {
    cos.getObjectUrl(
      { Bucket: bucket, Region: region, Key: key, Sign: true, Expires: expires },
      function (err, data) {
        if (err) reject(err);
        else resolve(data && data.Url);
      }
    );
  });
}

const ROLES = ['admin', 'editor', 'viewer'];
const USER_STATUS = ['active', 'disabled'];
const CONTENT_STATUS = ['draft', 'published', 'archived'];
const JOB_STATUS = ['queued', 'scanning', 'completed', 'failed'];

// 跨域来源白名单：ADMIN_ALLOWED_ORIGINS（逗号分隔）优先，其次兼容旧 ALLOWED_ORIGIN；
// 都没配时退回 '*'（保持旧行为，便于本地调试）。
// 用 AsyncLocalStorage 存本次请求命中的 origin，避免模块级变量在并发/复用进程时串请求。
const corsStorage = new AsyncLocalStorage();

/** 归一化 origin：小写、去尾斜杠、http(s)://host[:port] */
function normalizeOrigin(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  try {
    const u = new URL(s);
    return u.protocol + '//' + u.host;
  } catch (e) {
    return s.replace(/\/+$/, '');
  }
}

const ALLOWED_ORIGINS = String(process.env.ADMIN_ALLOWED_ORIGINS || process.env.ALLOWED_ORIGIN || '')
  .split(',').map(normalizeOrigin).filter(Boolean);

console.log('[cors] allowed origins:', ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS.join(',') : 'wildcard(*)');

function pickOrigin(event) {
  if (!ALLOWED_ORIGINS.length) return '*';
  const h = (event && event.headers) || {};
  let origin = '';
  for (const k of Object.keys(h)) {
    if (String(k).toLowerCase() === 'origin') { origin = String(h[k] || ''); break; }
  }
  const norm = normalizeOrigin(origin);
  // 命中白名单才回显（回显浏览器原始值，避免大小写导致的比对失败）；未命中不给 ACAO
  return norm && ALLOWED_ORIGINS.indexOf(norm) >= 0 ? origin.trim() : '';
}

const CORS_BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Vary': 'Origin'
};

function resp(statusCode, obj) {
  const headers = Object.assign({}, CORS_BASE);
  const origin = corsStorage.getStore();
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return { statusCode, headers, body: JSON.stringify(obj), isBase64Encoded: false };
}

function parseBody(event) {
  if (!event) return {};
  const raw = event.body;
  if (raw == null || raw === '') return typeof event === 'object' ? event : {};
  let s = raw;
  if (event.isBase64Encoded) s = Buffer.from(raw, 'base64').toString('utf8');
  try { return JSON.parse(s); } catch (e) { return {}; }
}

function verifyToken(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const body = parts[0];
  const sig = parts[1];
  const expect = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length) return null;
  if (!crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (e) { return null; }
  if (!payload || !payload.uid || !payload.exp) return null;
  if (Date.now() > payload.exp) return null;
  return payload;
}

function pwdFingerprint(hash) {
  return crypto.createHash('sha256').update(String(hash || '')).digest('hex').slice(0, 16);
}

function pager(body) {
  // page 加上界，避免 page=1e8 触发深 offset 顺序扫描
  const page = Math.min(10000, Math.max(1, parseInt(body.page, 10) || 1));
  const pageSize = Math.min(100, Math.max(1, parseInt(body.pageSize, 10) || 10));
  return { page, pageSize, from: (page - 1) * pageSize, to: (page - 1) * pageSize + pageSize - 1 };
}

/** 分页上限内做安全 range：offset 超出总行数时 PostgREST 回 416(PGRST103)，
 *  这在「翻到空页」时是正常结果，不能当 500 抛出去。 */
async function safeRange(builder, from, to) {
  const res = await builder.range(from, to);
  if (!res.error) return res;
  const msg = String((res.error && (res.error.message || res.error.details || res.error.code)) || '');
  if (/PGRST103|range not satisfiable|416|Requested range/i.test(msg)) {
    return { data: [], count: 0, rangeEmpty: true };
  }
  throw res.error;
}

/** 导出文件名时间戳：显式按 +08 生成，避免 UTC 与页面展示差 8 小时 */
function stamp() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace(/[:T]/g, '');
}

function escapeLike(v) {
  return String(v || '').replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function normalizeTags(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.map(String).slice(0, 20);
  if (typeof v === 'string') {
    const s = v.trim();
    if (s.startsWith('[')) {
      try { const a = JSON.parse(s); return Array.isArray(a) ? a.map(String).slice(0, 20) : []; } catch (e) { return []; }
    }
    return s.split(/[,，|;；]/).map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 20);
  }
  return [];
}

function csvEscape(v) {
  let s = v == null ? '' : String(v);
  // CSV/Excel 公式注入：= + - @ 开头的值前置单引号，避免品牌名等外部输入变成公式
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/**
 * PG 错误脱敏：绝不把原始 message 直接回给前端（可能含字段值、约束名）。
 * - 默认返回「脱敏后的 message + 错误码前 20 字符」，供 job_list 这类只做粗略提示的场景；
 * - codeOnly=true 时只返回错误码（逐行导入失败用它，避免约束名/字段值出网）。
 */
function maskDbMessage(e, codeOnly) {
  const code = String((e && e.code) || '').slice(0, 20);
  if (codeOnly) return code || 'DB_ERROR';
  let msg = String((e && (e.message || e.details)) || e || '');
  msg = msg
    .replace(/\(([^()]*)\)=/g, '(***)=')   // Key (phone)=(138...)
    .replace(/=\(([^()]*)\)/g, '=(***)')   // ... =(138...)
    .replace(/\d{6,}/g, '***')             // 手机号/长编号
    .slice(0, 120);
  return code ? (msg + ' [' + code + ']') : msg;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { inQuotes = false; }
      } else { field += c; }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(function (r) { return r.some(function (x) { return String(x).trim() !== ''; }); });
}

async function writeLog(actor, action, targetType, targetId, detail) {
  try {
    await db.from('operation_logs').insert({
      actor_id: actor ? actor.id : null,
      action: action,
      target_type: targetType || null,
      target_id: targetId == null ? null : String(targetId),
      detail: detail || null
    });
  } catch (e) {
    // 审计写失败不再静默：至少进服务端日志，便于事后核对「留痕丢失」
    console.error('[audit] writeLog failed:', action, 'target=' + String(targetId || '').slice(0, 60),
      String((e && (e.message || e)) || '').slice(0, 200));
  }
}

async function attachUsers(rows, keyName, alias) {
  const ids = Array.from(new Set(rows.map(function (r) { return r[keyName]; }).filter(Boolean)));
  if (!ids.length) return rows;
  let map = {};
  try {
    const res = await db.from('users').select('id,username,display_name').in('id', ids);
    (res.data || []).forEach(function (u) { map[u.id] = u.display_name || u.username; });
  } catch (e) { /* ignore */ }
  return rows.map(function (r) {
    const o = Object.assign({}, r);
    o[alias] = map[r[keyName]] || null;
    return o;
  });
}

/* ---------------- user_* ---------------- */
async function user_list(actor, body) {
  const p = pager(body);
  let q = db.from('users').select('id,username,display_name,role,status,email,phone,last_login_at,created_at', { count: 'exact' });
  if (body.keyword) q = q.ilike('username', '%' + escapeLike(String(body.keyword).trim()) + '%');
  if (body.role && ROLES.indexOf(body.role) >= 0) q = q.eq('role', body.role);
  const res = await safeRange(q.order('created_at', { ascending: false }), p.from, p.to);
  if (res.error) throw res.error;
  return { list: res.data || [], total: typeof res.count === 'number' ? res.count : (res.data || []).length, page: p.page, pageSize: p.pageSize };
}

async function user_create(actor, body) {
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const role = String(body.role || 'viewer');
  if (!/^[A-Za-z0-9_]{3,64}$/.test(username)) return { error: '用户名需为 3-64 位字母/数字/下划线' };
  if (password.length < 6) return { error: '密码至少 6 位' };
  if (ROLES.indexOf(role) < 0) return { error: '角色不合法' };
  const dup = await db.from('users').select('id').eq('username', username).limit(1);
  if (dup.error) throw dup.error;
  if ((dup.data || []).length) return { error: '用户名已存在' };
  const hash = bcrypt.hashSync(password, 10);
  const ins = await db.from('users').insert({
    id: crypto.randomUUID(),
    username: username,
    password_hash: hash,
    display_name: body.display_name ? String(body.display_name).slice(0, 128) : username,
    role: role,
    email: body.email ? String(body.email).slice(0, 255) : null,
    phone: body.phone ? String(body.phone).slice(0, 32) : null,
    status: USER_STATUS.indexOf(body.status) >= 0 ? body.status : 'active'
  });
  if (ins.error) throw ins.error;
  await writeLog(actor, 'user_create', 'user', username, { role: role });
  return { username: username, role: role };
}

async function user_update(actor, body) {
  const id = String(body.id || '');
  if (!id) return { error: '缺少 id' };
  const patch = {};
  if (body.display_name !== undefined) patch.display_name = String(body.display_name).slice(0, 128);
  if (body.email !== undefined) patch.email = body.email ? String(body.email).slice(0, 255) : null;
  if (body.phone !== undefined) patch.phone = body.phone ? String(body.phone).slice(0, 32) : null;
  if (body.role !== undefined) {
    if (ROLES.indexOf(body.role) < 0) return { error: '角色不合法' };
    if (id === actor.id && body.role !== 'admin') return { error: '不能降低自己的角色' };
    patch.role = body.role;
  }
  if (!Object.keys(patch).length) return { error: '没有需要更新的字段' };
  const up = await db.from('users').update(patch).eq('id', id);
  if (up.error) throw up.error;
  await writeLog(actor, 'user_update', 'user', id, patch);
  return { id: id, updated: Object.keys(patch) };
}

async function user_reset_password(actor, body) {
  const id = String(body.id || '');
  const pwd = String(body.newPassword || body.password || '');
  if (!id) return { error: '缺少 id' };
  if (pwd.length < 6) return { error: '密码至少 6 位' };
  const up = await db.from('users').update({ password_hash: bcrypt.hashSync(pwd, 10) }).eq('id', id);
  if (up.error) throw up.error;
  await writeLog(actor, 'user_reset_password', 'user', id, {});
  return { id: id };
}

async function user_set_status(actor, body) {
  const id = String(body.id || '');
  const status = String(body.status || '');
  if (!id) return { error: '缺少 id' };
  if (USER_STATUS.indexOf(status) < 0) return { error: '状态不合法' };
  if (id === actor.id && status === 'disabled') return { error: '不能停用自己' };
  const up = await db.from('users').update({ status: status }).eq('id', id);
  if (up.error) throw up.error;
  await writeLog(actor, 'user_set_status', 'user', id, { status: status });
  return { id: id, status: status };
}

/* ---------------- 会话吊销（token_epoch +1 即让该用户所有旧 token 失效） ---------------- */
async function revoke_sessions(actor, body) {
  const targetId = body.userId ? String(body.userId) : String(actor.id);
  // 普通用户可以吊销自己；只有 admin 能吊销别人
  if (targetId !== String(actor.id) && actor.role !== 'admin') return { error: '需要 admin 权限' };
  const cur = await db.from('users').select('id,token_epoch').eq('id', targetId).limit(1);
  if (cur.error) throw cur.error;
  const row = (cur.data || [])[0];
  if (!row) return { error: '用户不存在' };
  const next = Number(row.token_epoch || 0) + 1;
  const up = await db.from('users').update({ token_epoch: next }).eq('id', targetId);
  if (up.error) throw up.error;
  await writeLog(actor, 'revoke_sessions', 'user', targetId, { token_epoch: next });
  return { userId: targetId, token_epoch: next };
}

/* ---------------- content_* ---------------- */
async function loadContentRow(id) {
  const res = await db.from('contents').select('id,author_id,title,status').eq('id', id).limit(1);
  if (res.error) throw res.error;
  return (res.data || [])[0] || null;
}

// editor 只能操作自己创建的内容；admin 不受限
function editDenied(actor, row) {
  if (!row) return '内容不存在';
  if (actor.role === 'admin') return null;
  if (String(row.author_id) !== String(actor.id)) return '无权操作他人内容（editor 只能修改自己创建的内容）';
  return null;
}

async function content_list(actor, body) {
  const p = pager(body);
  let q = db.from('contents').select('*', { count: 'exact' });
  if (body.status && CONTENT_STATUS.indexOf(body.status) >= 0) q = q.eq('status', body.status);
  if (body.category) q = q.eq('category', String(body.category));
  if (body.keyword) q = q.ilike('title', '%' + escapeLike(String(body.keyword).trim()) + '%');
  const tagList = normalizeTags(body.tags);
  // jsonb 包含（多标签为 AND）：必须传 JSON 字符串，数组会被序列化成 PG 数组字面量导致 22P02
  if (tagList.length) q = q.contains('tags', JSON.stringify(tagList));
  const res = await safeRange(q.order('created_at', { ascending: false }), p.from, p.to);
  if (res.error) throw res.error;
  const rows = await attachUsers(res.data || [], 'author_id', 'author_name');
  const withPerm = rows.map(function (r) {
    const canEdit = actor.role === 'admin' || String(r.author_id) === String(actor.id);
    return Object.assign({}, r, { can_edit: canEdit });
  });
  return { list: withPerm, total: typeof res.count === 'number' ? res.count : rows.length, page: p.page, pageSize: p.pageSize };
}

async function content_create(actor, body) {
  const title = String(body.title || '').trim();
  if (!title) return { error: '标题不能为空' };
  if (title.length > 255) return { error: '标题过长' };
  const status = CONTENT_STATUS.indexOf(body.status) >= 0 ? body.status : 'draft';
  const id = crypto.randomUUID();
  const row = {
    id: id,
    title: title,
    body: body.body ? String(body.body) : null,
    category: body.category ? String(body.category).slice(0, 64) : null,
    tags: normalizeTags(body.tags),
    status: status,
    author_id: actor.id,
    published_at: status === 'published' ? new Date().toISOString() : null
  };
  const ins = await db.from('contents').insert(row);
  if (ins.error) throw ins.error;
  await writeLog(actor, 'content_create', 'content', id, { title: title, status: status });
  return { id: id, title: title, status: status };
}

async function content_update(actor, body) {
  const id = String(body.id || '');
  if (!id) return { error: '缺少 id' };
  const denied = editDenied(actor, await loadContentRow(id));
  if (denied) return { error: denied };
  const patch = {};
  if (body.title !== undefined) {
    const t = String(body.title).trim();
    if (!t) return { error: '标题不能为空' };
    patch.title = t.slice(0, 255);
  }
  if (body.body !== undefined) patch.body = body.body ? String(body.body) : null;
  if (body.category !== undefined) patch.category = body.category ? String(body.category).slice(0, 64) : null;
  if (body.tags !== undefined) patch.tags = normalizeTags(body.tags);
  if (body.status !== undefined) {
    if (CONTENT_STATUS.indexOf(body.status) < 0) return { error: '状态不合法' };
    patch.status = body.status;
    if (body.status === 'published' && !body.published_at) patch.published_at = new Date().toISOString();
  }
  if (!Object.keys(patch).length) return { error: '没有需要更新的字段' };
  const up = await db.from('contents').update(patch).eq('id', id);
  if (up.error) throw up.error;
  await writeLog(actor, 'content_update', 'content', id, { fields: Object.keys(patch) });
  return { id: id, updated: Object.keys(patch) };
}

async function content_delete(actor, body) {
  const id = String(body.id || '');
  if (!id) return { error: '缺少 id' };
  const denied = editDenied(actor, await loadContentRow(id));
  if (denied) return { error: denied };
  const del = await db.from('contents').delete().eq('id', id);
  if (del.error) throw del.error;
  await writeLog(actor, 'content_delete', 'content', id, {});
  return { id: id };
}

async function content_set_status(actor, body) {
  const id = String(body.id || '');
  const status = String(body.status || '');
  if (!id) return { error: '缺少 id' };
  if (CONTENT_STATUS.indexOf(status) < 0) return { error: '状态不合法' };
  const denied = editDenied(actor, await loadContentRow(id));
  if (denied) return { error: denied };
  const patch = { status: status };
  if (status === 'published') patch.published_at = new Date().toISOString();
  const up = await db.from('contents').update(patch).eq('id', id);
  if (up.error) throw up.error;
  await writeLog(actor, 'content_set_status', 'content', id, { status: status });
  return { id: id, status: status };
}

/* ---------------- import / export ---------------- */
async function import_csv(actor, body) {
  const text = String(body.csv || '');
  if (!text.trim()) return { error: 'CSV 内容为空' };
  const rows = parseCsv(text);
  if (!rows.length) return { error: 'CSV 没有数据行' };

  let header = null;
  const first = rows[0].map(function (c) { return String(c).trim().toLowerCase(); });
  if (first.indexOf('title') >= 0) header = first;

  const dataRows = header ? rows.slice(1) : rows;
  if (dataRows.length > 500) return { error: '单次最多导入 500 行，本次 ' + dataRows.length + ' 行' };

  const col = function (row, name, fallbackIdx) {
    if (header) {
      const i = header.indexOf(name);
      return i >= 0 ? row[i] : undefined;
    }
    return row[fallbackIdx];
  };

  const valid = [];
  const validLines = [];
  const errors = [];
  const seenTitles = {};

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const line = (header ? 2 : 1) + i;
    const title = String(col(row, 'title', 0) || '').trim();
    if (!title) { errors.push({ line: line, reason: 'title 为空' }); continue; }
    if (title.length > 255) { errors.push({ line: line, reason: 'title 超长(>255)' }); continue; }
    if (seenTitles[title]) { errors.push({ line: line, reason: '文件内 title 重复' }); continue; }
    const statusRaw = String(col(row, 'status', 3) || 'draft').trim();
    const status = CONTENT_STATUS.indexOf(statusRaw) >= 0 ? statusRaw : 'draft';
    const categoryRaw = col(row, 'category', 1);
    const category = categoryRaw == null ? null : String(categoryRaw).trim().slice(0, 64) || null;
    const bodyText = col(row, 'body', 4);
    seenTitles[title] = true;
    valid.push({
      id: crypto.randomUUID(),
      title: title,
      body: bodyText == null ? null : String(bodyText),
      category: category,
      tags: normalizeTags(col(row, 'tags', 2)),
      status: status,
      author_id: actor.id,
      published_at: status === 'published' ? new Date().toISOString() : null
    });
    validLines.push(line);
  }

  let inserted = 0;
  if (valid.length) {
    try {
      const ins = await db.from('contents').insert(valid);
      if (ins.error) throw ins.error;
      inserted = valid.length;
    } catch (batchErr) {
      // 批量失败时逐行插入，精确报告失败行
      for (let j = 0; j < valid.length; j++) {
        try {
          const one = await db.from('contents').insert(valid[j]);
          if (one.error) throw one.error;
          inserted++;
        } catch (e) {
          // 只回通用文案 + 错误码：原始 message（可能带字段值/约束名）仅进服务端日志
          const line = validLines[j] == null ? -1 : validLines[j];
          console.error('[import_csv] row insert failed:', 'line=' + line, maskDbMessage(e));
          errors.push({ line: line, reason: '第 ' + line + ' 行：数据不合法（' + maskDbMessage(e, true) + '）', title: valid[j].title });
        }
      }
    }
  }

  await writeLog(actor, 'import_csv', 'content', null, { inserted: inserted, failed: errors.length });
  return { inserted: inserted, failed: errors.length, total: dataRows.length, errors: errors.slice(0, 50) };
}

async function export_csv(actor, body) {
  let q = db.from('contents').select('id,title,category,tags,status,author_id,published_at,created_at,updated_at,body');
  if (body.status && CONTENT_STATUS.indexOf(body.status) >= 0) q = q.eq('status', body.status);
  if (body.category) q = q.eq('category', String(body.category));
  if (body.keyword) q = q.ilike('title', '%' + escapeLike(String(body.keyword).trim()) + '%');
  const tagListSync = normalizeTags(body.tags);
  if (tagListSync.length) q = q.contains('tags', JSON.stringify(tagListSync));
  const res = await q.order('created_at', { ascending: false }).limit(2000);
  if (res.error) throw res.error;
  const rows = res.data || [];
  const heads = ['id', 'title', 'category', 'tags', 'status', 'author_id', 'published_at', 'created_at', 'updated_at', 'body'];
  const lines = [heads.join(',')];
  rows.forEach(function (r) {
    lines.push(heads.map(function (h) {
      let v = r[h];
      if (h === 'tags') v = JSON.stringify(v || []);
      return csvEscape(v);
    }).join(','));
  });
  const csv = '\uFEFF' + lines.join('\r\n');
  await writeLog(actor, 'export_csv', 'content', null, { count: rows.length });
  return { filename: 'contents_' + stamp() + '.csv', csv: csv, count: rows.length };
}

/* ---------------- 异步大文件导出（任务 + 分块，规避单次超时/超大响应） ---------------- */
function jobFilters(body) {
  return {
    status: CONTENT_STATUS.indexOf(body.status) >= 0 ? body.status : null,
    category: body.category ? String(body.category).slice(0, 64) : null,
    keyword: body.keyword ? String(body.keyword).trim().slice(0, 100) : null,
    tags: normalizeTags(body.tags)
  };
}

function applyContentFilters(q, f) {
  let out = q;
  if (f && f.status && CONTENT_STATUS.indexOf(f.status) >= 0) out = out.eq('status', f.status);
  if (f && f.category) out = out.eq('category', f.category);
  if (f && f.keyword) out = out.ilike('title', '%' + escapeLike(f.keyword) + '%');
  if (f && Array.isArray(f.tags) && f.tags.length) out = out.contains('tags', JSON.stringify(f.tags));
  return out;
}

async function loadJob(actor, jobId) {
  const jr = await db.from('export_jobs').select('*').eq('id', jobId).limit(1);
  if (jr.error) throw jr.error;
  const job = (jr.data || [])[0];
  if (!job) return { error: '导出任务不存在' };
  if (actor.role !== 'admin' && String(job.created_by) !== String(actor.id)) return { error: '无权访问该导出任务' };
  return { job: job };
}

async function export_job_create(actor, body) {
  const filters = jobFilters(body);
  const id = crypto.randomUUID();
  const fileName = 'contents_' + stamp() + '.csv';
  const ins = await db.from('export_jobs').insert({
    id: id,
    created_by: actor.id,
    status: 'pending',
    filters: filters,
    file_name: fileName,
    total: 0,
    processed: 0
  });
  if (ins.error) throw ins.error;
  await writeLog(actor, 'export_job_create', 'export_job', id, filters);
  return { jobId: id, fileName: fileName, status: 'pending', filters: filters };
}

async function export_job_status(actor, body) {
  const jobId = String(body.jobId || '');
  if (!jobId) return { error: '缺少 jobId' };
  const loaded = await loadJob(actor, jobId);
  if (loaded.error) return loaded;
  const job = loaded.job;
  return {
    jobId: jobId,
    status: job.status,
    processed: job.processed,
    total: job.total,
    done: job.status === 'done',
    fileName: job.file_name,
    error: job.error || null
  };
}

// 从各种返回形态里取出签名直链
function pickSignedUrl(r) {
  if (!r) return null;
  if (typeof r === 'string') return r;
  if (r.signedUrl) return r.signedUrl;
  if (r.fullSignedURL) return r.fullSignedURL;
  if (r.url) return r.url;
  if (r.data) {
    if (typeof r.data === 'string') return r.data;
    return r.data.signedUrl || r.data.fullSignedURL || r.data.url || null;
  }
  return null;
}

const EXPORT_BUCKET = 'exports';

// 进程内互斥表：同一个 jobId 只允许一个 finalize 在跑。
// timer 与前端可能同时触发 finalize，若两个流程交叉写同一份临时文件/同一次落库，
// 会产出截断或重复内容的 CSV 却都记成 file_key 完成 —— 后到者直接跳过。
const finalizeLocks = new Map();

// 把分块落成对象存储里的单个 CSV（流式写 /tmp，避免把百万行全读进内存）
async function finalizeJob(job) {
  const jobId = job.id;
  if (finalizeLocks.has(jobId)) {
    return { skipped: true, fileKey: job.file_key || null };
  }
  finalizeLocks.set(jobId, true);
  const fileName = job.file_name || ('contents_' + jobId + '.csv');
  // 临时文件名带 pid + 随机后缀：即使跨实例/跨进程并发，也不会互相覆盖同一路径
  const tmpPath = path.join(os.tmpdir(), 'export-' + jobId + '-' + process.pid + '-' + crypto.randomBytes(8).toString('hex') + '.csv');
  let ws = null;
  try {
    // 拿到锁后复核一次：上一轮（或其他实例）已经落盘就直接复用，不重复上传
    const cur = await db.from('export_jobs').select('file_key').eq('id', jobId).limit(1);
    if (!cur.error) {
      const existing = (cur.data || [])[0];
      if (existing && existing.file_key) return { skipped: true, fileKey: existing.file_key };
    }

    ws = fs.createWriteStream(tmpPath, { encoding: 'utf8' });
    let wsError = null;
    ws.on('error', function (e) { wsError = e; });
    let lastSeq = -1;
    let rows = 0;

    for (let guard = 0; guard < 500; guard++) {
      const res = await db.from('export_chunks')
        .select('seq,content,row_count')
        .eq('job_id', jobId)
        .gt('seq', lastSeq)
        .order('seq', { ascending: true })
        .limit(200);
      if (res.error) throw res.error;
      const list = res.data || [];
      if (!list.length) break;
      for (const c of list) {
        ws.write(String(c.content || ''));
        lastSeq = c.seq;
        rows += c.row_count || 0;
      }
    }

    await new Promise(function (resolve, reject) {
      // 写入阶段已经出错时 end() 的回调可能不再触发，先短路，避免 finally 永远等不到
      if (wsError) { reject(wsError); return; }
      ws.once('error', reject);
      ws.end(function () { resolve(); });
    });
    if (wsError) throw wsError;
    if (!fs.existsSync(tmpPath)) throw new Error('临时文件写入失败');

    const size = fs.statSync(tmpPath).size;
    const key = 'exports/' + jobId + '/' + fileName;
    await cosPut(key, tmpPath);

    const fileKey = 'cos://' + COS_BUCKET + '/' + key;
    const upd = await db.from('export_jobs').update({ file_key: fileKey, file_bytes: size, total: rows || job.total }).eq('id', jobId);
    if (upd.error) throw upd.error;
    return { fileKey: fileKey, bytes: size, rows: rows };
  } finally {
    // 无论成功、失败还是提前返回：一定释放锁并清掉临时文件，避免 /tmp 泄漏与 jobId 被永久锁死
    try { if (ws) ws.destroy(); } catch (e) { /* ignore */ }
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e) { /* ignore */ }
    finalizeLocks.delete(jobId);
  }
}

// timer 触发：把 pending/running 的导出任务往前推进
async function advanceJobs() {
  // 先回收「10 分钟无进展」的任务，避免卡死任务长期占住每轮 3 个推进名额
  const staleCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  try {
    const rec = await db.from('export_jobs')
      .update({ status: 'failed', error: '任务超过 10 分钟无进展，已自动回收' })
      .in('status', ['pending', 'running'])
      .lt('updated_at', staleCutoff)
      .select('id');
    if (rec.error) throw rec.error;
    if ((rec.data || []).length) console.warn('[export] reclaimed stale jobs:', (rec.data || []).length);
  } catch (e) {
    console.error('[export] reclaim failed:', String((e && e.message) || e).slice(0, 200));
  }

  const res = await db.from('export_jobs')
    .select('id,status,processed')
    .in('status', ['pending', 'running'])
    .order('updated_at', { ascending: true })
    .limit(3);
  if (res.error) throw res.error;
  const jobs = res.data || [];
  const systemActor = { id: null, role: 'admin', username: 'system' };
  const results = [];
  for (const row of jobs) {
    try {
      const r = await export_job_step(systemActor, { jobId: row.id, pageSize: 500 });
      results.push({ jobId: row.id, status: r.status, processed: r.processed, total: r.total, done: r.done, error: r.error || null });
    } catch (e) {
      results.push({ jobId: row.id, error: String((e && e.message) || e) });
      try {
        await db.from('export_jobs').update({ status: 'failed', error: String((e && e.message) || e).slice(0, 500) }).eq('id', row.id);
      } catch (e2) { /* ignore */ }
    }
  }
  return { ok: true, mode: 'timer_advance', candidates: jobs.length, results: results };
}

async function export_job_finalize(actor, body) {
  const jobId = String(body.jobId || '');
  if (!jobId) return { error: '缺少 jobId' };
  const loaded = await loadJob(actor, jobId);
  if (loaded.error) return loaded;
  const job = loaded.job;
  if (job.file_key) return { jobId: jobId, alreadyFinalized: true, fileKey: job.file_key };
  if (job.status !== 'done') return { error: '任务尚未完成（当前 ' + job.status + '）' };
  const r = await finalizeJob(job);
  // 并发时后到者被互斥挡住：如实返回 skipped（fileKey 可能为空，让前端稍后重试/查状态）
  if (r.skipped) return { jobId: jobId, skipped: true, fileKey: r.fileKey || null, alreadyFinalized: !!r.fileKey };
  return { jobId: jobId, fileKey: r.fileKey, bytes: r.bytes, rows: r.rows };
}

async function export_job_step(actor, body) {
  const jobId = String(body.jobId || '');
  if (!jobId) return { error: '缺少 jobId' };
  const loaded = await loadJob(actor, jobId);
  if (loaded.error) return loaded;
  const job = loaded.job;
  if (job.status === 'done' || job.status === 'failed') {
    return { jobId: jobId, status: job.status, processed: job.processed, total: job.total, done: job.status === 'done', fileName: job.file_name };
  }

  const chunkSize = Math.min(1000, Math.max(100, parseInt(body.pageSize, 10) || 500));
  // 以库里「最后一块」的 seq + row_count 推导下一次 offset：
  // insert 成功但 update processed 失败时能自愈，不会永远卡在同一块上重试
  const lastChunk = await db.from('export_chunks')
    .select('seq,row_count')
    .eq('job_id', jobId)
    .order('seq', { ascending: false })
    .limit(1);
  if (lastChunk.error) throw lastChunk.error;
  const lc = (lastChunk.data || [])[0];
  const from = lc ? Number(lc.seq) + Number(lc.row_count || 0) : 0;
  const to = from + chunkSize - 1;

  const res = await safeRange(
    applyContentFilters(
      db.from('contents').select('id,title,category,tags,status,author_id,published_at,created_at,updated_at,body', { count: 'exact' }),
      job.filters
    ).order('created_at', { ascending: false }),
    from,
    to
  );
  if (res.error) throw res.error;

  const rows = res.data || [];
  // 416（offset 超界）时 count 不可信，保留任务已知 total，避免「1000 行整数倍」写成 0
  const total = res.rangeEmpty ? Number(job.total || 0) : (typeof res.count === 'number' ? res.count : job.total);
  const heads = ['id', 'title', 'category', 'tags', 'status', 'author_id', 'published_at', 'created_at', 'updated_at', 'body'];

  const lines = [];
  if (from === 0) lines.push(heads.join(','));
  rows.forEach(function (r) {
    lines.push(heads.map(function (h) {
      let v = r[h];
      if (h === 'tags') v = JSON.stringify(v || []);
      return csvEscape(v);
    }).join(','));
  });

  if (lines.length) {
    const chunk = (from === 0 ? '\uFEFF' : '') + lines.join('\r\n') + '\r\n';
    const ins = await db.from('export_chunks').insert({
      job_id: jobId,
      seq: from,
      content: chunk,
      row_count: rows.length
    });
    if (ins.error) {
      // 并发保护：定时触发器与前端可能同时推进同一个 job，seq 唯一索引冲突说明别人先写了这一块
      const msg = String((ins.error && (ins.error.message || ins.error.details || ins.error.code)) || '');
      if (/23505|duplicate key|already exists/i.test(msg)) {
        const again = await db.from('export_jobs').select('*').eq('id', jobId).limit(1);
        const cur = (again.data || [])[0] || job;
        // 冲突说明别人先写了这一块：按库里最后一块把 processed 推进，避免下轮重复插同一 seq
        const lcRes = await db.from('export_chunks').select('seq,row_count').eq('job_id', jobId).order('seq', { ascending: false }).limit(1);
        const lcRow = (lcRes.data || [])[0];
        const advanced = lcRow ? Number(lcRow.seq) + Number(lcRow.row_count || 0) : Number(cur.processed || 0);
        if (advanced > Number(cur.processed || 0)) {
          await db.from('export_jobs').update({ processed: advanced }).eq('id', jobId);
        }
        return {
          jobId: jobId,
          status: cur.status,
          processed: advanced,
          total: cur.total,
          done: cur.status === 'done',
          chunkRows: 0,
          concurrent: true,
          fileName: cur.file_name
        };
      }
      throw ins.error;
    }
  }

  const processed = from + rows.length;
  const done = rows.length < chunkSize || (total > 0 && processed >= total);
  const status = done ? 'done' : 'running';
  const up = await db.from('export_jobs').update({ processed: processed, total: total, status: status }).eq('id', jobId);
  if (up.error) throw up.error;

  if (done) {
    // 完成即落对象存储，后续下载走直链；落库失败不阻塞，download 会退回内联
    try {
      const fin = await finalizeJob(job);
      // 并发时后到者跳过：不改任务状态，落盘由先到者负责
      if (fin && fin.skipped) console.warn('[export] finalize skipped (concurrent):', jobId, fin.fileKey || 'pending');
    } catch (e) {
      // 落对象存储失败：下载会退回内联模式，但要把原因写进 error 方便排查
      const msg = String((e && e.message) || e).slice(0, 300);
      console.error('[export] finalize failed:', msg);
      try {
        await db.from('export_jobs').update({ error: '生成文件失败：' + msg }).eq('id', jobId);
      } catch (e2) { /* ignore */ }
    }
  }
  return { jobId: jobId, status: status, processed: processed, total: total, done: done, chunkRows: rows.length, fileName: job.file_name };
}

async function export_job_download(actor, body) {
  const jobId = String(body.jobId || '');
  if (!jobId) return { error: '缺少 jobId' };
  const loaded = await loadJob(actor, jobId);
  if (loaded.error) return loaded;
  const job = loaded.job;

  // 首选：对象存储临时直链（大数据量不经过函数内存）
  let urlError = null;
  if (job.file_key) {
    try {
      let url = null;
      const fk = String(job.file_key);
      if (fk.indexOf('cos://') === 0) {
        const rest = fk.slice(6);
        const idx = rest.indexOf('/');
        const bucket = rest.slice(0, idx);
        const key = rest.slice(idx + 1);
        url = await cosSignedUrl(bucket, COS_REGION, key, 3600);
      } else {
        const parts = fk.split('/');
        const bucket = parts.shift();
        const key = parts.join('/');
        const st = app.storage.from(bucket);
        let signed = null;
        try {
          signed = await st.createSignedUrl(key, 3600, { download: job.file_name });
        } catch (e3) {
          signed = await st.createSignedUrl(key, 3600);
        }
        url = pickSignedUrl(signed);
        if (!url) {
          urlError = (signed && signed.error && (signed.error.message || String(signed.error))) || 'signed url empty';
        }
      }
      if (url) {
        await writeLog(actor, 'export_job_download', 'export_job', jobId, { mode: 'url', rows: job.total });
        return {
          mode: 'url',
          url: url,
          filename: job.file_name,
          count: job.total,
          bytes: job.file_bytes || null,
          expiresIn: 3600
        };
      }
    } catch (e) {
      urlError = String((e && e.message) || e);
    }
  }

  if (job.status !== 'done') {
    return { error: '任务尚未完成（当前 ' + job.status + '，已处理 ' + job.processed + '/' + job.total + ' 行）' };
  }
  if (job.total > 5000) {
    return { error: '该导出较大且尚未落对象存储（可调用 export_job_finalize 重试落盘）' };
  }

  const res = await db.from('export_chunks')
    .select('seq,content')
    .eq('job_id', jobId)
    .order('seq', { ascending: true })
    .limit(1000);
  if (res.error) throw res.error;
  const csv = (res.data || []).map(function (c) { return c.content; }).join('');
  await writeLog(actor, 'export_job_download', 'export_job', jobId, { mode: 'inline', rows: job.total });
  return { mode: 'inline', filename: job.file_name, csv: csv, count: job.total, urlError: urlError };
}

/* ---------------- leads（geo-app / geo-dx 线索） ---------------- */
function maskPhoneValue(p) {
  const s = p == null ? '' : String(p);
  if (!s) return '';
  if (s.length === 11) return s.slice(0, 3) + '****' + s.slice(7);
  if (s.length <= 4) return '****';
  return s.slice(0, 2) + '****' + s.slice(-2);
}

function maskEmailValue(e) {
  const s = e == null ? '' : String(e);
  if (!s) return '';
  const at = s.indexOf('@');
  if (at <= 0) return '***';
  const name = s.slice(0, at);
  const domain = s.slice(at);
  const keep = name.slice(0, 1);
  return keep + '***' + domain;
}

function leadFilters(q, body) {
  let out = q;
  if (body.source && ['geo-app', 'geo-dx'].indexOf(body.source) >= 0) out = out.eq('source', body.source);
  // from/to 先解析再传给 PG：非法日期直接忽略，避免 22007 变成 500
  const fromTs = body.from ? Date.parse(String(body.from)) : NaN;
  if (Number.isFinite(fromTs)) out = out.gte('created_at', new Date(fromTs).toISOString());
  const toTs = body.to ? Date.parse(String(body.to)) : NaN;
  if (Number.isFinite(toTs)) out = out.lte('created_at', new Date(toTs).toISOString());
  const kw = body.keyword ? escapeLike(String(body.keyword).replace(/[(),]/g, ' ').trim()) : '';
  if (kw) {
    const like = '%' + kw + '%';
    // 只匹配非 PII 列：若把 phone/email 下推到 SQL，editor 可用 keyword + total
    // 做子串 oracle 逐位还原明文（打码就失去意义），且这条路径不写审计
    out = out.or([
      'brand_name.ilike.' + like,
      'industry.ilike.' + like,
      'question.ilike.' + like
    ].join(','));
  }
  return out;
}

// ── GEO 诊断（geo-dx 容器写入的 PG 表：geo_dx_jobs / geo_dx_leads / geo_dx_verified_emails）
// 为什么放在这里：客户投诉「最近提交后台看不到」——因为管理后台只读 geo-app 的
// leads / geo_app_jobs，而 geo-dx 的诊断作业与留资写的是另一套表。补齐只读入口。

function jsonbValue(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

async function geodx_job_list(actor, body) {
  const p = pager(body);
  const res = await safeRange(
    db.from('geo_dx_jobs').select('run_id,payload,saved_at', { count: 'exact' }).order('saved_at', { ascending: false }),
    p.from,
    p.to
  );
  if (res.error) throw res.error;
  const rows = (res.data || []).map(function (r) {
    const job = jsonbValue(r.payload);
    const report = job.report && typeof job.report === 'object' ? job.report : {};
    const rate = report.mentionRate && typeof report.mentionRate.p === 'number' ? report.mentionRate.p : null;
    return {
      run_id: r.run_id,
      brand_name: report.brandName || job.brandName || '',
      industry: job.industry || '',
      status: job.status || '',
      mention_rate: rate,
      valid: report.sample && typeof report.sample.valid === 'number' ? report.sample.valid : null,
      has_report: rate !== null,
      saved_at: r.saved_at
    };
  });
  return { list: rows, total: typeof res.count === 'number' ? res.count : rows.length, page: p.page, pageSize: p.pageSize };
}

async function geodx_lead_list(actor, body) {
  const p = pager(body);
  const res = await safeRange(
    db.from('geo_dx_leads').select('id,job_id,payload,created_at', { count: 'exact' }).order('created_at', { ascending: false }),
    p.from,
    p.to
  );
  if (res.error) throw res.error;
  const canReveal = actor.role === 'admin';
  const rows = (res.data || []).map(function (r) {
    const lead = jsonbValue(r.payload);
    const phone = typeof lead.phone === 'string' ? lead.phone : '';
    const email = typeof lead.email === 'string' ? lead.email : '';
    return {
      id: r.id,
      job_id: r.job_id,
      name: lead.name || '',
      email: canReveal ? email : maskEmailValue(email),
      phone: canReveal ? phone : maskPhoneValue(phone),
      question: lead.question || '',
      created_at: r.created_at
    };
  });
  return { list: rows, total: typeof res.count === 'number' ? res.count : rows.length, page: p.page, pageSize: p.pageSize, can_reveal: canReveal };
}

async function geodx_verified_list(actor, body) {
  const p = pager(body);
  const res = await safeRange(
    db.from('geo_dx_verified_emails').select('id,email,ip,job_id,created_at', { count: 'exact' }).order('created_at', { ascending: false }),
    p.from,
    p.to
  );
  if (res.error) throw res.error;
  const canReveal = actor.role === 'admin';
  const rows = (res.data || []).map(function (r) {
    return {
      id: r.id,
      email: canReveal ? r.email : maskEmailValue(r.email),
      job_id: r.job_id || '',
      status: r.job_id ? '已提交体检' : '仅校验',
      created_at: r.created_at
    };
  });
  return { list: rows, total: typeof res.count === 'number' ? res.count : rows.length, page: p.page, pageSize: p.pageSize, can_reveal: canReveal };
}

async function lead_list(actor, body) {
  const p = pager(body);
  const res = await safeRange(
    leadFilters(db.from('leads').select('*', { count: 'exact' }), body).order('created_at', { ascending: false }),
    p.from,
    p.to
  );
  if (res.error) throw res.error;
  const canReveal = actor.role === 'admin';
  const rows = (res.data || []).map(function (r) {
    return {
      id: r.id,
      source: r.source,
      external_id: r.external_id,
      brand_name: r.brand_name,
      contact_name: r.contact_name,
      industry: r.industry,
      question: r.question,
      phone_masked: maskPhoneValue(r.phone),
      email_masked: maskEmailValue(r.email),
      has_phone: !!r.phone,
      created_at: r.created_at
    };
  });
  return { list: rows, total: typeof res.count === 'number' ? res.count : rows.length, page: p.page, pageSize: p.pageSize, can_reveal: canReveal };
}

async function lead_reveal(actor, body) {
  const id = String(body.id || '');
  if (!id) return { error: '缺少 id' };
  const res = await db.from('leads').select('id,source,brand_name,contact_name,phone,email').eq('id', id).limit(1);
  if (res.error) throw res.error;
  const row = (res.data || [])[0];
  if (!row) return { error: '线索不存在' };
  await writeLog(actor, 'lead_reveal', 'lead', id, { source: row.source, brand_name: row.brand_name });
  return { id: row.id, source: row.source, brand_name: row.brand_name, contact_name: row.contact_name, phone: row.phone, email: row.email };
}

async function lead_export(actor, body) {
  const res = await leadFilters(db.from('leads').select('*'), body)
    .order('created_at', { ascending: false })
    .limit(5000);
  if (res.error) throw res.error;
  const rows = res.data || [];
  const canReveal = actor.role === 'admin';
  const reveal = canReveal && (body.reveal === true || body.reveal === 'true');
  const heads = ['id', 'source', 'brand_name', 'contact_name', 'phone', 'email', 'industry', 'question', 'created_at'];
  const lines = [heads.join(',')];
  rows.forEach(function (r) {
    const phone = reveal ? (r.phone || '') : maskPhoneValue(r.phone);
    const email = reveal ? (r.email || '') : maskEmailValue(r.email);
    lines.push([
      csvEscape(r.id),
      csvEscape(r.source),
      csvEscape(r.brand_name),
      csvEscape(r.contact_name),
      csvEscape(phone),
      csvEscape(email),
      csvEscape(r.industry),
      csvEscape(r.question),
      csvEscape(r.created_at)
    ].join(','));
  });
  const csv = '\uFEFF' + lines.join('\r\n');
  await writeLog(actor, 'lead_export', 'lead', null, { count: rows.length, reveal: reveal });
  return {
    filename: 'leads_' + stamp() + '.csv',
    csv: csv,
    count: rows.length,
    revealed: reveal
  };
}

/* ---------------- 诊断记录（geo-app jobs，由 api-job 落库） ---------------- */
async function job_list(actor, body) {
  const p = pager(body);
  // 走摘要视图：列表不拉整包 payload（每个 job 含各引擎长答，几十~上百 KB）
  let q = db.from('geo_app_job_summary').select('*', { count: 'exact' });
  if (body.status && JOB_STATUS.indexOf(body.status) >= 0) q = q.eq('status', body.status);
  const kw = body.keyword ? escapeLike(String(body.keyword).trim()) : '';
  if (kw) q = q.ilike('brand_name', '%' + kw + '%');
  const res = await safeRange(q.order('updated_at', { ascending: false }), p.from, p.to);
  if (res.error) throw res.error;
  const rows = (res.data || []).map(function (r) {
    const rate = r.mention_rate == null ? null : Number(r.mention_rate);
    // 原始错误只进服务端日志；回给页面的必须脱敏（PG message 可能带字段值）
    if (r.error) console.error('[job_list] raw job error (run_id=' + r.run_id + '):', String(r.error).slice(0, 300));
    return {
      run_id: r.run_id,
      brand_name: r.brand_name,
      status: r.status,
      created_at: r.created_at,
      updated_at: r.updated_at,
      phone_masked: maskPhoneValue(r.phone),
      remark: r.industry || null,
      mention_rate: Number.isFinite(rate) ? rate : null,
      sample: r.sample || null,
      has_error: !!r.error,
      error: r.error ? maskDbMessage(r.error).slice(0, 200) : null
    };
  });
  return { list: rows, total: typeof res.count === 'number' ? res.count : rows.length, page: p.page, pageSize: p.pageSize };
}

async function job_detail(actor, body) {
  const runId = String(body.runId || body.id || '');
  if (!runId) return { error: '缺少 runId' };
  const res = await db.from('geo_app_jobs').select('run_id,payload,saved_at').eq('run_id', runId).limit(1);
  if (res.error) throw res.error;
  const row = (res.data || [])[0];
  if (!row) return { error: '诊断记录不存在' };

  const job = JSON.parse(JSON.stringify(row.payload || {}));
  const req = job.request || {};
  const hasPii = !!(req.phone || req.email);
  const isAdmin = actor.role === 'admin';

  // 与线索页一致的隐私口径：editor 只能看到打码；admin 看明文需留痕
  if (hasPii && isAdmin) {
    await writeLog(actor, 'job_reveal', 'job', runId, { brand: req.brandName || null });
  }
  if (!isAdmin) {
    if (req.phone) req.phone = maskPhoneValue(req.phone);
    if (req.email) req.email = maskEmailValue(req.email);
    job.request = req;
  }

  return { run_id: row.run_id, saved_at: row.saved_at, masked: !isAdmin, job: job };
}

/* ---------------- logs ---------------- */
async function log_list(actor, body) {
  const p = pager(body);
  let q = db.from('operation_logs').select('*', { count: 'exact' });
  // 注意：body.action 是分发用的动作名，日志过滤必须用 log_action，否则会误过滤成 action='log_list'
  if (body.log_action) q = q.eq('action', String(body.log_action));
  if (body.actor_id) q = q.eq('actor_id', String(body.actor_id));
  const res = await safeRange(q.order('created_at', { ascending: false }), p.from, p.to);
  if (res.error) throw res.error;
  const rows = await attachUsers(res.data || [], 'actor_id', 'actor_name');
  return { list: rows, total: typeof res.count === 'number' ? res.count : rows.length, page: p.page, pageSize: p.pageSize };
}

const ADMIN_ONLY = ['user_list', 'user_create', 'user_update', 'user_reset_password', 'user_set_status', 'log_list', 'lead_reveal'];

// 读动作：viewer 起可用（打码/脱敏在各自的 handler 内完成）
const READ_ACTIONS = ['content_list', 'lead_list', 'lead_export', 'job_list', 'job_detail', 'geodx_job_list', 'geodx_lead_list', 'geodx_verified_list'];
// 写动作：editor 起
const WRITE_ACTIONS = [
  'content_create',
  'content_update',
  'content_delete',
  'content_set_status',
  'import_csv',
  'export_csv',
  'export_job_create',
  'export_job_step',
  'export_job_status',
  'export_job_download',
  'export_job_finalize'
];
// 自助动作：任意已登录用户（内部自带「只能操作自己」的守卫）
const SELF_ACTIONS = ['revoke_sessions'];

const HANDLERS = Object.assign(Object.create(null), {
  user_list: user_list,
  user_create: user_create,
  user_update: user_update,
  user_reset_password: user_reset_password,
  user_set_status: user_set_status,
  revoke_sessions: revoke_sessions,
  content_list: content_list,
  content_create: content_create,
  content_update: content_update,
  content_delete: content_delete,
  content_set_status: content_set_status,
  import_csv: import_csv,
  export_csv: export_csv,
  export_job_create: export_job_create,
  export_job_step: export_job_step,
  export_job_status: export_job_status,
  export_job_download: export_job_download,
  export_job_finalize: export_job_finalize,
  lead_list: lead_list,
  geodx_job_list: geodx_job_list,
  geodx_lead_list: geodx_lead_list,
  geodx_verified_list: geodx_verified_list,
  lead_reveal: lead_reveal,
  lead_export: lead_export,
  job_list: job_list,
  job_detail: job_detail,
  log_list: log_list
});

async function handleEvent(event) {
  // 定时触发器：无 token，自推进所有 pending/running 的导出任务。
  // 只认平台注入的 event.Type === 'Timer'，且必须是「非 HTTP 调用」形态：
  // TriggerName / event.timer 都是请求体里可伪造的字段，单独命中即免鉴权会被绕过，不能作为判据。
  // 只认平台注入的 Type=Timer，且要求没有 HTTP 请求特征（网关转发一定带 httpMethod/requestContext）。
  // 注意：不要额外要求 event.timer —— 实测 CloudBase 定时器事件里没有该字段，加了会让导出推进整条链路失效。
  const isTimer = !!(event && event.Type === 'Timer') && !event.httpMethod && !event.requestContext;
  if (isTimer) {
    try {
      return await advanceJobs();
    } catch (err) {
      return { ok: false, mode: 'timer_advance', error: String((err && err.message) || err) };
    }
  }

  const method = String((event && (event.httpMethod || (event.requestContext && event.requestContext.httpMethod))) || 'POST').toUpperCase();
  if (method === 'OPTIONS') return resp(200, { ok: true });
  if (method !== 'POST') return resp(405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' });

  const secret = process.env.TOKEN_SECRET;
  if (!secret) return resp(500, { ok: false, code: 'SERVER_MISCONFIG', message: '环境变量 TOKEN_SECRET 未配置' });

  // 体积闸门必须在 parseBody 之前：否则超大 body 会先被 JSON.parse 完整读进内存
  const rawLen = event && event.body == null ? 0
    : (event.isBase64Encoded ? Math.floor(String(event.body).length * 0.75) : Buffer.byteLength(String(event.body), 'utf8'));
  if (rawLen > 2 * 1024 * 1024) {
    return resp(413, { ok: false, code: 'PAYLOAD_TOO_LARGE', message: '请求体过大（上限 2MB）' });
  }
  const body = parseBody(event);
  const payload = verifyToken(body.token, secret);
  if (!payload) return resp(401, { ok: false, code: 'UNAUTHORIZED', message: '登录已过期，请重新登录' });

  try {
    const uRes = await db.from('users').select('id,username,display_name,role,status,password_hash,token_epoch').eq('id', payload.uid).limit(1);
    if (uRes.error) throw uRes.error;
    const actor = (uRes.data || [])[0];
    if (!actor || actor.status !== 'active') {
      return resp(401, { ok: false, code: 'UNAUTHORIZED', message: '账号不存在或已停用' });
    }
    const storedHash = actor.password_hash;
    delete actor.password_hash; // actor 后续会交给 handler，绝不让摘要留在对象里
    // 口令指纹校验：改密码后旧 token 立即失效
    if (!payload.pv || payload.pv !== pwdFingerprint(storedHash)) {
      return resp(401, { ok: false, code: 'UNAUTHORIZED', message: '登录已过期，请重新登录' });
    }

    // 会话版本校验：主动登出/管理员强制下线会把 token_epoch +1，旧 token 立即失效
    const epoch = payload.ep == null ? 0 : Number(payload.ep);
    if (epoch !== Number(actor.token_epoch || 0)) {
      return resp(401, { ok: false, code: 'UNAUTHORIZED', message: '登录已失效，请重新登录' });
    }

    const action = String(body.action || '');
    // 只认自有属性：HANDLERS 已改成无原型对象，双保险防止 constructor/toString 之类穿透
    const handler = Object.prototype.hasOwnProperty.call(HANDLERS, action) ? HANDLERS[action] : null;
    if (!handler) return resp(400, { ok: false, code: 'UNKNOWN_ACTION', message: '未知 action: ' + action });

    if (ADMIN_ONLY.indexOf(action) >= 0 && actor.role !== 'admin') {
      return resp(403, { ok: false, code: 'FORBIDDEN', message: '需要 admin 权限' });
    }
    if (WRITE_ACTIONS.indexOf(action) >= 0 && actor.role !== 'admin' && actor.role !== 'editor') {
      return resp(403, { ok: false, code: 'FORBIDDEN', message: '需要 admin/editor 权限' });
    }
    if (READ_ACTIONS.indexOf(action) < 0 && WRITE_ACTIONS.indexOf(action) < 0 &&
        ADMIN_ONLY.indexOf(action) < 0 && SELF_ACTIONS.indexOf(action) < 0) {
      // 默认拒绝：新增 handler 必须显式登记角色，漏登记不会再"默默放行"
      return resp(403, { ok: false, code: 'FORBIDDEN', message: '该操作未授权' });
    }

    const data = await handler(actor, body);
    if (data && data.error) return resp(400, { ok: false, code: 'INVALID_PARAM', message: data.error });
    return resp(200, { ok: true, action: action, data: data });
  } catch (err) {
    // 不把 PG 的 message/detail 回给前端（可能带字段值与约束名），只留服务端日志
    console.error('[api-admin] internal error:', String((err && (err.message || err)) || '').slice(0, 300));
    return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '服务内部错误，请稍后重试' });
  }
}

// 每次调用在 ALS 上下文里处理，resp() 从上下文取 origin，天然隔离并发请求
exports.main = async function main(event) {
  return corsStorage.run(pickOrigin(event), function () {
    return handleEvent(event);
  });
};
