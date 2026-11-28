'use strict';
/**
 * api-lead —— 线索落库入口（服务端调用）
 * 调用方：geo-app 提交接口（Next.js server side）
 * 鉴权：请求头 x-ingest-secret 必须等于环境变量 LEAD_INGEST_SECRET
 * 落库：CloudBase PG 的 leads 表（source=geo-app，external_id=jobId，唯一索引幂等）
 *
 * 加固要点：
 * - 请求体上限 2 MiB：超限直接 413 PAYLOAD_TOO_LARGE（先量字节再 JSON.parse）
 * - body 必须是 JSON 对象（数组 / null / 标量一律 400）
 * - 标量字段只接受 string（或缺失 / 显式 null），不再用 String() 静默转换数字
 * - 错误响应不回显堆栈与 SQL detail，服务端日志对手机号、邮箱脱敏
 */
const crypto = require('crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const tcb = require('@cloudbase/node-sdk');

const ENV_ID = process.env.TCB_ENV || process.env.SCF_NAMESPACE || 'basic-cod-d4gklc8kg1f3cc079';
const app = tcb.init({ env: ENV_ID });
const db = app.rdb();

/** 请求体上限：2 MiB（原始字节；base64 体按解码后长度计） */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** 字符串字段白名单 + 长度上限：类型不符直接 400，超长截断 */
const STRING_FIELDS = {
  brandName: 255,
  contactName: 128,
  name: 128,
  phone: 32,
  email: 255,
  industry: 128,
  question: 2000,
  jobId: 128,
  job_id: 128,
  officialSite: 500
};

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
 * - 空 body → 空对象（必有字段由业务侧继续判定）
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
  console.error('[api-lead] 写入 leads 失败:', name, code ? 'code=' + code : '', msg);
}

async function handleEvent(event) {
  const method = String((event && (event.httpMethod || (event.requestContext && event.requestContext.httpMethod))) || 'POST').toUpperCase();
  if (method === 'OPTIONS') return resp(200, { ok: true });
  if (method !== 'POST') return resp(405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' });

  const expected = process.env.LEAD_INGEST_SECRET;
  if (!expected) return resp(500, { ok: false, code: 'SERVER_MISCONFIG', message: 'LEAD_INGEST_SECRET 未配置' });

  const given = String(headerOf(event, 'x-ingest-secret') || '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return resp(401, { ok: false, code: 'UNAUTHORIZED', message: 'ingest secret 不匹配' });
  }

  // 1) 体积闸门：先量字节再解析，避免超大 JSON 进入解析与内存
  const rawBody = event && event.body;
  if (bodyBytes(rawBody, event && event.isBase64Encoded) > MAX_BODY_BYTES) {
    return resp(413, { ok: false, code: 'PAYLOAD_TOO_LARGE' });
  }

  // 2) 结构闸门：body 必须是 JSON 对象
  const parsed = parseBody(event);
  if (!parsed.ok) {
    return resp(400, {
      ok: false,
      code: parsed.code,
      message: parsed.code === 'INVALID_JSON' ? '请求体不是合法 JSON' : '请求体必须是 JSON 对象'
    });
  }
  const body = parsed.value;

  // 3) 类型闸门：标量字段只接受 string（缺失或显式 null 视为未提供）
  const badTypes = [];
  for (const key of Object.keys(STRING_FIELDS)) {
    const v = body[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') badTypes.push(key);
  }
  if (badTypes.length) {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: '字段类型非法（需为字符串）: ' + badTypes.join(', ') });
  }
  if (body.detail !== undefined && body.detail !== null && !isPlainObject(body.detail)) {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: 'detail 必须是 JSON 对象' });
  }

  const brandName = str(body.brandName, STRING_FIELDS.brandName);
  const contactName = str(body.contactName || body.name, STRING_FIELDS.contactName);
  const phone = str(body.phone, STRING_FIELDS.phone);
  const email = str(body.email, STRING_FIELDS.email);
  const industry = str(body.industry, STRING_FIELDS.industry);
  const question = str(body.question, STRING_FIELDS.question);
  const jobId = str(body.jobId || body.job_id, STRING_FIELDS.jobId);

  if (!brandName && !phone && !email && !question) {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: '至少提供品牌名 / 手机号 / 邮箱 / 问题之一' });
  }

  const row = {
    source: 'geo-app',
    external_id: jobId || null,
    brand_name: brandName,
    contact_name: contactName,
    phone: phone,
    email: email,
    industry: industry,
    question: question,
    detail: isPlainObject(body.detail) ? body.detail : {
      officialSite: str(body.officialSite, STRING_FIELDS.officialSite),
      competitors: body.competitors || null,
      userAgent: str(headerOf(event, 'user-agent'), 300)
    }
  };

  try {
    // 同一 jobId 重复回调时更新而不是插重复（唯一索引为部分索引，先查后写）
    if (jobId) {
      const exists = await db.from('leads').select('id').eq('source', 'geo-app').eq('external_id', jobId).limit(1);
      if (exists.error) throw exists.error;
      const found = (exists.data || [])[0];
      if (found) {
        const up = await db.from('leads').update(row).eq('id', found.id);
        if (up.error) throw up.error;
        return resp(200, { ok: true, id: found.id, updated: true });
      }
    }

    const id = crypto.randomUUID();
    const ins = await db.from('leads').insert(Object.assign({ id: id }, row));
    if (ins.error) throw ins.error;
    return resp(200, { ok: true, id: id, created: true });
  } catch (err) {
    // 并发回调撞唯一索引（source, external_id）：视为幂等成功，返回已存在的 id
    const msg = String((err && (err.message || err.detail || err.code)) || '');
    if (jobId && /23505|duplicate key|already exists/i.test(msg)) {
      try {
        const again = await db.from('leads').select('id').eq('source', 'geo-app').eq('external_id', jobId).limit(1);
        const found = (again.data || [])[0];
        if (found) return resp(200, { ok: true, id: found.id, updated: true, deduped: true });
      } catch (e2) { /* 落到下面的 500 */ }
    }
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
