'use strict';
/**
 * api-job —— geo-app 诊断任务落库（服务端调用）
 * 调用方：geo-app lib/persist.ts（提交时与每次状态变更时推送）
 * 鉴权：请求头 x-ingest-secret === 环境变量 JOB_INGEST_SECRET
 * 落库：CloudBase PG 的 geo_app_jobs（run_id 主键，幂等 upsert）
 *
 * 加固要点：
 * - 请求体上限 3 MiB（payload 本身可能上百 KB）：超限直接 413 PAYLOAD_TOO_LARGE
 * - body / body.job 必须是 JSON 对象（数组、null、标量一律 400）
 * - job.id（及 runId / run_id 别名）必须是字符串，不再接受数字等其他类型
 * - 错误响应不回显堆栈与 SQL detail，服务端日志对手机号、邮箱脱敏
 */
const crypto = require('crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const tcb = require('@cloudbase/node-sdk');

const ENV_ID = process.env.TCB_ENV || process.env.SCF_NAMESPACE || 'basic-cod-d4gklc8kg1f3cc079';
const app = tcb.init({ env: ENV_ID });
const db = app.rdb();

/** 请求体上限：3 MiB（原始字节；base64 体按解码后长度计） */
const MAX_BODY_BYTES = 3 * 1024 * 1024;

/** 字段长度上限 */
const RUN_ID_MAX = 128;
const BRAND_NAME_MAX = 255;
const STATUS_MAX = 32;

// 本接口是服务端到服务端调用，默认不下发 Access-Control-Allow-Origin；
// 需要浏览器直调时再配 ADMIN_ALLOWED_ORIGINS（逗号分隔白名单）
// 用 AsyncLocalStorage 存本次请求命中的 origin，避免并发时串请求
const corsStorage = new AsyncLocalStorage();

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

const ALLOWED_ORIGINS = String(process.env.ADMIN_ALLOWED_ORIGINS || '')
  .split(',').map(normalizeOrigin).filter(Boolean);

console.log('[cors] allowed origins:', ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS.join(',') : 'none(server-to-server)');

function pickOrigin(event) {
  if (!ALLOWED_ORIGINS.length) return '';
  const h = (event && event.headers) || {};
  let origin = '';
  for (const k of Object.keys(h)) {
    if (String(k).toLowerCase() === 'origin') { origin = String(h[k] || ''); break; }
  }
  const norm = normalizeOrigin(origin);
  return norm && ALLOWED_ORIGINS.indexOf(norm) >= 0 ? origin.trim() : '';
}

const CORS_BASE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Headers': 'Content-Type, x-ingest-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Vary': 'Origin'
};

function resp(statusCode, obj) {
  const headers = Object.assign({}, CORS_BASE);
  const origin = corsStorage.getStore();
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return { statusCode, headers, body: JSON.stringify(obj), isBase64Encoded: false };
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 估算请求体字节数：无法估算时返回 0，交给后面按非法 JSON 处理 */
function bodyBytes(raw, isBase64Encoded) {
  if (typeof raw === 'string') {
    return isBase64Encoded ? Buffer.from(raw, 'base64').length : Buffer.byteLength(raw, 'utf8');
  }
  if (isPlainObject(raw) || Array.isArray(raw)) {
    try { return Buffer.byteLength(JSON.stringify(raw), 'utf8'); } catch (e) { return 0; }
  }
  return 0;
}

/**
 * 解析请求体。
 * 返回 { ok: true, value } 或 { ok: false, code }：
 * - 空 body → 空对象（job 形状校验随后给出 400）
 * - 非法 JSON → INVALID_JSON；JSON 非对象（数组 / null / 标量）→ INVALID_BODY
 * - 事件里没有 body 字段且没有 httpMethod：视为直连调用，event 本身即负载
 */
function parseBody(event) {
  if (!isPlainObject(event)) return { ok: true, value: {} };
  const raw = event.body;
  if (raw == null || raw === '') {
    const directCall = !('body' in event) && !event.httpMethod;
    return { ok: true, value: directCall ? event : {} };
  }
  let text;
  if (typeof raw === 'string') {
    text = event.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw;
  } else if (isPlainObject(raw)) {
    return { ok: true, value: raw };
  } else {
    return { ok: false, code: 'INVALID_JSON' };
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { return { ok: false, code: 'INVALID_JSON' }; }
  if (!isPlainObject(parsed)) return { ok: false, code: 'INVALID_BODY' };
  return { ok: true, value: parsed };
}

function headerOf(event, name) {
  const h = (event && event.headers) || {};
  const target = String(name).toLowerCase();
  for (const k of Object.keys(h)) {
    if (String(k).toLowerCase() === target) return h[k];
  }
  return undefined;
}

/** 只处理字符串（调用前已做类型校验），trim 后截断；空串视为缺失 */
function str(v, max) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s) return null;
  return s.slice(0, max);
}

/** 日志脱敏：手机号、邮箱不以明文落到日志 */
function maskPII(input) {
  let s = typeof input === 'string' ? input : String(input == null ? '' : input);
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '***@***');
  s = s.replace(/\b1[3-9]\d{9}\b/g, '1**********');
  s = s.replace(/\b\d{15,}\b/g, '***');
  return s.slice(0, 300);
}

/** 服务端错误日志：只记类型 / 错误码 / 脱敏简述，绝不打印请求体（含 PII） */
function logWriteFailure(err) {
  const name = (err && err.name) || 'Error';
  const code = (err && err.code) || '';
  const msg = maskPII((err && err.message) || err);
  console.error('[api-job] 写入 geo_app_jobs 失败:', name, code ? 'code=' + code : '', msg);
}

async function handleEvent(event) {
  const method = String((event && (event.httpMethod || (event.requestContext && event.requestContext.httpMethod))) || 'POST').toUpperCase();
  if (method === 'OPTIONS') return resp(200, { ok: true });
  if (method !== 'POST') return resp(405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' });

  const expected = process.env.JOB_INGEST_SECRET;
  if (!expected) return resp(500, { ok: false, code: 'SERVER_MISCONFIG', message: 'JOB_INGEST_SECRET 未配置' });

  const given = String(headerOf(event, 'x-ingest-secret') || '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return resp(401, { ok: false, code: 'UNAUTHORIZED', message: 'ingest secret 不匹配' });
  }

  // 1) 体积闸门：先量字节再解析，避免超大 payload 进入解析与内存
  const rawBody = event && event.body;
  if (bodyBytes(rawBody, event && event.isBase64Encoded) > MAX_BODY_BYTES) {
    return resp(413, { ok: false, code: 'PAYLOAD_TOO_LARGE' });
  }

  // 2) 结构闸门：body 必须是 JSON 对象（不是数组 / null / 标量）
  const parsed = parseBody(event);
  if (!parsed.ok) {
    return resp(400, {
      ok: false,
      code: parsed.code,
      message: parsed.code === 'INVALID_JSON' ? '请求体不是合法 JSON' : '请求体必须是 JSON 对象'
    });
  }
  const body = parsed.value;

  // 2.5) 运维通道：容器重建后认领「仍未终态且已静默」的任务。
  //      走 PG 函数 claim_pending_jobs（UPDATE ... FOR UPDATE SKIP LOCKED），
  //      两个实例并发调用不会拿到同一条，认领即把 saved_at 推到 now() 当租约。
  if (body.op === 'list_pending') {
    try {
      const limit = Math.min(20, Math.max(1, parseInt(body.limit, 10) || 5));
      const res = await db.rpc('claim_pending_jobs', { p_limit: limit, p_cutoff_seconds: 300 });
      if (res.error) {
        logWriteFailure(res.error);
        return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '认领失败' });
      }
      const rows = Array.isArray(res.data) ? res.data : [];
      return resp(200, {
        ok: true,
        claimed: rows.length,
        jobs: rows.map(function (r) { return r.payload; }).filter(Boolean)
      });
    } catch (err) {
      logWriteFailure(err);
      return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '认领失败' });
    }
  }

  // 2.6) 运维通道：按 runId 回读任务（容器换实例/冷启动后本地 jobs.json 没有时兜底）
  if (body.op === 'get') {
    try {
      const runId = String(body.runId || body.id || '').slice(0, 128);
      if (!runId) return resp(400, { ok: false, code: 'INVALID_PARAM', message: '缺少 runId' });
      const r = await db.from('geo_app_jobs').select('payload').eq('run_id', runId).limit(1);
      if (r.error) {
        logWriteFailure(r.error);
        return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '查询失败' });
      }
      const row = (r.data || [])[0];
      if (!row || !row.payload) return resp(404, { ok: false, code: 'NOT_FOUND', message: '任务不存在' });
      return resp(200, { ok: true, job: row.payload });
    } catch (err) {
      logWriteFailure(err);
      return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '查询失败' });
    }
  }

  // 2.7) 限流计数：容器多实例/冷启动共享同一窗口（原来只在进程内 Map 里）
  if (body.op === 'rate') {
    try {
      const bucket = String(body.bucket || '').slice(0, 200);
      const windowSeconds = Math.min(86400, Math.max(60, parseInt(body.windowSeconds, 10) || 3600));
      const limit = Math.min(10000, Math.max(1, parseInt(body.limit, 10) || 5));
      if (!bucket) return resp(400, { ok: false, code: 'INVALID_PARAM', message: '缺少 bucket' });
      const r = await db.rpc('bump_rate', { p_bucket: bucket, p_window_seconds: windowSeconds, p_limit: limit });
      if (r.error) {
        logWriteFailure(r.error);
        return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '限流计数失败' });
      }
      const row = (Array.isArray(r.data) ? r.data[0] : r.data) || {};
      return resp(200, {
        ok: true,
        allowed: row.allowed !== false,
        count: row.current_count == null ? null : Number(row.current_count),
        resetAt: row.reset_at || null
      });
    } catch (err) {
      logWriteFailure(err);
      return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '限流计数失败' });
    }
  }

  // 3) job 形状：body.job 存在时必须是对象；缺省时把 body 本身当作 job（兼容直连调用）
  let job;
  if (body.job === undefined || body.job === null) {
    job = body;
  } else if (isPlainObject(body.job)) {
    job = body.job;
  } else {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: 'job 必须是 JSON 对象' });
  }

  // 4) 任务 id：三个别名都必须为字符串（数字等类型不再被静默接受）
  const ID_KEYS = ['id', 'runId', 'run_id'];
  const badIdTypes = ID_KEYS.filter(function (k) {
    const v = job[k];
    return v !== undefined && v !== null && typeof v !== 'string';
  });
  if (badIdTypes.length) {
    return resp(400, {
      ok: false,
      code: 'INVALID_PARAM',
      message: '任务 id 必须为字符串: ' + badIdTypes.map(function (k) { return 'job.' + k; }).join(', ')
    });
  }
  let runId = null;
  for (const k of ID_KEYS) {
    const v = job[k];
    if (typeof v === 'string' && v.trim()) { runId = v.trim(); break; }
  }
  if (!runId) {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: '缺少任务 id' });
  }
  if (runId.length > RUN_ID_MAX) {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: '任务 id 超长（上限 ' + RUN_ID_MAX + ' 字符）' });
  }

  // 5) request / status / 时间戳类型校验
  if (job.request !== undefined && job.request !== null && !isPlainObject(job.request)) {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: 'job.request 必须是 JSON 对象' });
  }
  const rawBrand = isPlainObject(job.request) ? job.request.brandName : undefined;
  if (rawBrand !== undefined && rawBrand !== null && typeof rawBrand !== 'string') {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: 'job.request.brandName 必须是字符串' });
  }
  if (job.status !== undefined && job.status !== null && typeof job.status !== 'string') {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: 'job.status 必须是字符串' });
  }
  const badTime = ['createdAt', 'updatedAt'].filter(function (k) {
    const v = job[k];
    return v !== undefined && v !== null && typeof v !== 'string' && typeof v !== 'number';
  });
  if (badTime.length) {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: '时间字段必须是字符串: job.' + badTime[0] });
  }

  const brand = str(rawBrand, BRAND_NAME_MAX);
  const row = {
    run_id: runId,
    payload: job,
    status: str(job.status, STATUS_MAX),
    brand_name: brand,
    created_at: job.createdAt || null,
    updated_at: job.updatedAt || new Date().toISOString(),
    saved_at: new Date().toISOString()
  };

  try {
    const exists = await db.from('geo_app_jobs').select('run_id').eq('run_id', runId).limit(1);
    if (exists.error) throw exists.error;
    if ((exists.data || []).length) {
      // 单调保护：库里已是终态且 updated_at 比这次推送新 → 说明是迟到/回放的旧快照，丢弃不覆盖
      const curRes = await db.from('geo_app_jobs').select('updated_at,status').eq('run_id', runId).limit(1);
      if (curRes.error) throw curRes.error;
      const cur = (curRes.data || [])[0];
      const incoming = Date.parse(row.updated_at) || 0;
      const stored = cur && cur.updated_at ? Date.parse(cur.updated_at) : 0;
      const terminal = cur && (cur.status === 'completed' || cur.status === 'failed');
      if (cur && terminal && incoming < stored) {
        return resp(200, { ok: true, runId: runId, updated: false, stale: true, status: cur.status });
      }
      // 注意：update 分支不写 created_at，避免推送方不带 createdAt 时把原值清空
      const up = await db.from('geo_app_jobs').update({
        payload: row.payload,
        status: row.status,
        brand_name: row.brand_name,
        updated_at: row.updated_at,
        saved_at: row.saved_at
      }).eq('run_id', runId);
      if (up.error) throw up.error;
      return resp(200, { ok: true, runId: runId, updated: true, status: row.status });
    }
    const ins = await db.from('geo_app_jobs').insert(row);
    if (ins.error) throw ins.error;
    return resp(200, { ok: true, runId: runId, created: true, status: row.status });
  } catch (err) {
    // 不回显 err.message / err.detail / 堆栈给调用方，细节只进服务端日志（已脱敏）
    logWriteFailure(err);
    return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '数据写入失败' });
  }
}

// 每次调用在 ALS 上下文里处理，resp() 从上下文取 origin
exports.main = async function main(event) {
  return corsStorage.run(pickOrigin(event), function () {
    return handleEvent(event);
  });
};
