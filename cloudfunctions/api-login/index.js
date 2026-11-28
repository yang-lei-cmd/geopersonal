'use strict';
/**
 * api-login —— 管理员/编辑登录
 * 校验方式：云函数侧 bcryptjs 比对 users.password_hash（pgcrypto bcrypt，$2a$/$2b$）
 * 防爆破：同一 username 10 分钟内失败 >= 5 次则锁定；失败写 operation_logs
 * 成功：签发 HMAC-SHA256 token（uid/role/exp 12h），密钥来自环境变量 TOKEN_SECRET
 */
const crypto = require('crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const tcb = require('@cloudbase/node-sdk');
const bcrypt = require('bcryptjs');

const ENV_ID = process.env.TCB_ENV || process.env.SCF_NAMESPACE || 'basic-cod-d4gklc8kg1f3cc079';
const app = tcb.init({ env: ENV_ID });
const db = app.rdb();

const MAX_FAILS = 5;
const LOCK_WINDOW_MS = 10 * 60 * 1000;
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

// 跨域来源白名单：ADMIN_ALLOWED_ORIGINS（逗号分隔）优先；未配置时退回 '*'（本地调试可用）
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

function signToken(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + sig;
}

/** 取调用方 IP（网关会带 x-forwarded-for / x-real-ip） */
function clientIp(event) {
  const h = (event && event.headers) || {};
  let raw = '';
  for (const k of Object.keys(h)) {
    const lk = String(k).toLowerCase();
    if (lk === 'x-forwarded-for') raw = String(h[k] || '').split(',')[0];
    else if (!raw && lk === 'x-real-ip') raw = String(h[k] || '');
  }
  const ip = raw.trim().slice(0, 64);
  return ip || 'unknown';
}

/** 口令指纹：改密码后旧 token 立即失效（不落明文、不改 last_login 行为） */
function pwdFingerprint(hash) {
  return crypto.createHash('sha256').update(String(hash || '')).digest('hex').slice(0, 16);
}

async function handleEvent(event) {
  const method = String((event && (event.httpMethod || (event.requestContext && event.requestContext.httpMethod))) || 'POST').toUpperCase();
  if (method === 'OPTIONS') return resp(200, { ok: true });
  if (method !== 'POST') return resp(405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' });

  const secret = process.env.TOKEN_SECRET;
  if (!secret) return resp(500, { ok: false, code: 'SERVER_MISCONFIG', message: '环境变量 TOKEN_SECRET 未配置' });

  // 体积闸门：这是唯一免凭据入口，必须在 JSON.parse 之前拦住超大 body
  const rawLen = event && event.body == null ? 0
    : (event.isBase64Encoded ? Math.floor(String(event.body).length * 0.75) : Buffer.byteLength(String(event.body), 'utf8'));
  if (rawLen > 64 * 1024) {
    return resp(413, { ok: false, code: 'PAYLOAD_TOO_LARGE', message: '请求体过大' });
  }

  const body = parseBody(event);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!username || !password) {
    return resp(400, { ok: false, code: 'INVALID_PARAM', message: '用户名和密码不能为空' });
  }

  try {
    // 1) 锁定检查：同一 username + 同一 IP，最近 10 分钟失败次数
    //    （只按 username 计数会被人恶意刷失败「锁死」别人的账号，因此带上 IP）
    const ip = clientIp(event);
    const since = new Date(Date.now() - LOCK_WINDOW_MS).toISOString();
    const failRes = await db
      .from('operation_logs')
      .select('id,detail')
      .eq('action', 'login_failed')
      .eq('target_id', username)
      .gte('created_at', since)
      // 取最近的 200 条再按 IP 过滤：原来 limit(50) 无排序，多 IP 刷同一账号时
      // 目标 IP 的记录可能被挤出窗口，导致锁定失效
      .order('created_at', { ascending: false })
      .limit(200);
    if (failRes.error) throw failRes.error;
    const fails = (failRes.data || []).filter(function (r) {
      return r && r.detail && String(r.detail.ip || '') === ip;
    }).length;
    if (fails >= MAX_FAILS) {
      return resp(429, {
        ok: false,
        code: 'LOGIN_LOCKED',
        message: '同一 IP 连续登录失败 ' + MAX_FAILS + ' 次，已锁定 10 分钟，请稍后再试'
      });
    }

    // 1.5) 全站兜底桶：换用户名可绕过按账号的锁定，这里再按 IP 限总失败数
    const ipRes = await db
      .from('operation_logs')
      .select('id,detail')
      .eq('action', 'login_failed')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(500);
    if (ipRes.error) throw ipRes.error;
    const ipFails = (ipRes.data || []).filter(function (r) {
      return r && r.detail && String(r.detail.ip || '') === ip;
    }).length;
    if (ipFails >= 20) {
      return resp(429, {
        ok: false,
        code: 'LOGIN_LOCKED',
        message: '该 IP 失败次数过多，已锁定 10 分钟，请稍后再试'
      });
    }

    // 2) 取用户
    const uRes = await db.from('users').select('*').eq('username', username).limit(1);
    if (uRes.error) throw uRes.error;
    const user = Array.isArray(uRes.data) ? uRes.data[0] : null;

    let passOk = false;
    if (user && user.status === 'active' && user.password_hash) {
      try { passOk = await bcrypt.compare(password, user.password_hash); } catch (e) { passOk = false; }
    }

    if (!passOk) {
      try {
        await db.from('operation_logs').insert({
          actor_id: user ? user.id : null,
          action: 'login_failed',
          target_type: 'user',
          target_id: username,
          detail: {
            username,
            ip,
            reason: !user ? 'user_not_found' : (user.status !== 'active' ? 'user_disabled' : 'bad_password')
          }
        });
      } catch (e) { /* 日志失败不阻断主流程 */ }
      return resp(401, { ok: false, code: 'INVALID_CREDENTIALS', message: '用户名或密码错误' });
    }

    // 3) 成功
    const nowIso = new Date().toISOString();
    await db.from('users').update({ last_login_at: nowIso }).eq('id', user.id);
    try {
      await db.from('operation_logs').insert({
        actor_id: user.id,
        action: 'login_success',
        target_type: 'user',
        target_id: user.username,
        detail: { role: user.role, ip: ip }
      });
    } catch (e) { /* ignore */ }

    const exp = Date.now() + TOKEN_TTL_MS;
    const token = signToken({
      uid: user.id,
      role: user.role,
      uname: user.username,
      pv: pwdFingerprint(user.password_hash), // 改密码后旧 token 立即失效
      ep: user.token_epoch == null ? 0 : Number(user.token_epoch), // 递增即吊销该用户所有旧 token
      exp
    }, secret);
    return resp(200, {
      ok: true,
      token,
      user: {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        role: user.role,
        exp
      }
    });
  } catch (err) {
    // 不把 PG 的 message/detail 回给前端（可能带字段值与约束名）
    console.error('[api-login] internal error:', String((err && (err.message || err)) || '').slice(0, 300));
    return resp(500, { ok: false, code: 'INTERNAL_ERROR', message: '服务内部错误，请稍后重试' });
  }
}

// 每次调用在 ALS 上下文里处理，resp() 从上下文取 origin，天然隔离并发请求
exports.main = async function main(event) {
  return corsStorage.run(pickOrigin(event), function () {
    return handleEvent(event);
  });
};
