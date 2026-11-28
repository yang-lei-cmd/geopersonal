// 接口基地址（可用 window.__API_BASE__ 覆盖，便于换环境）
const BASE =
  (typeof window !== 'undefined' && window.__API_BASE__) ||
  'https://basic-cod-d4gklc8kg1f3cc079-1459328899.ap-shanghai.app.tcloudbase.com';

const LOGIN_PATH = '/api-login';
const ADMIN_PATH = '/api-admin';

// 登录态失效时需要跨 reload 存活的标记，只能放 sessionStorage
const RELOAD_GUARD_KEY = 'auth_reload_at';
const NOTICE_KEY = 'auth_notice';
// 同一会话内两次 reload 的最小间隔：兜底防止 401 → reload → 又 401 的死循环
const RELOAD_GUARD_MS = 5000;

// 本页生命周期内已处理过 401（并发请求同时 401 时只处理一次）
let handlingUnauthorized = false;

function isUnauthorized(status, code) {
  return status === 401 || code === 'UNAUTHORIZED';
}

// 登录态存放：优先 sessionStorage（关标签页即失效），兼容迁移旧的 localStorage 数据。
// 这样即使同源下出现 XSS，长期驻留的 token 也能少一份。
function readSession(key) {
  try {
    const v = sessionStorage.getItem(key);
    if (v) return v;
    const legacy = localStorage.getItem(key);
    if (legacy) {
      sessionStorage.setItem(key, legacy);
      localStorage.removeItem(key);
    }
    return legacy;
  } catch (e) {
    return null;
  }
}

function writeSession(key, value) {
  try {
    sessionStorage.setItem(key, value);
    localStorage.removeItem(key);
  } catch (e) {
    // 隐私模式等场景忽略
  }
}

function clearAuth() {
  try {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    sessionStorage.removeItem('token');
    sessionStorage.removeItem('user');
  } catch (e) {
    // localStorage 不可用（隐私模式等）时忽略
  }
}

// 轻量指纹（djb2）：只用于「这条广播是不是在说我这个会话」，不可逆、不泄露 token
function tokenStamp() {
  try {
    const tk = sessionStorage.getItem('token') || localStorage.getItem('token') || '';
    if (!tk) return ''; // 无 token 时不能返回 djb2 种子值（会被当成"有会话"）
    let h = 5381;
    for (let i = 0; i < tk.length; i += 1) h = ((h * 33) ^ tk.charCodeAt(i)) >>> 0;
    return h.toString(16);
  } catch (e) {
    return '';
  }
}

// ---- 同源多标签登出广播 ----------------------------------------------------
// 登录态只存在 sessionStorage（标签页级），服务端不吊销 token：A 标签页退出后，
// 其它已打开的标签页还会显示已登录界面。这里在同浏览器内广播 logout / expired。
// 优先 BroadcastChannel；浏览器不支持时退回 storage 事件 + 一个「写入即删」的标记键。
const AUTH_CHANNEL_NAME = 'ds-auth';
const AUTH_FALLBACK_KEY = 'ds_auth_event';
// 每个页面实例一个随机 id：每条消息带 from，广播方收到自己发的消息时直接忽略，
// 避免「收到信号 → 清会话 → 再广播」的自触发循环（BroadcastChannel 本身也不回环，
// 这里再做一层保险，storage 方案同样受益）。
const AUTH_INSTANCE_ID =
  Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

let authChannel = null;
let authChannelTried = false;
let authSignalBound = false;
const authSignalHandlers = [];

function getAuthChannel() {
  if (authChannelTried) return authChannel;
  authChannelTried = true;
  if (typeof window === 'undefined' || typeof window.BroadcastChannel !== 'function') return null;
  try {
    authChannel = new window.BroadcastChannel(AUTH_CHANNEL_NAME);
  } catch (e) {
    authChannel = null;
  }
  return authChannel;
}

// 收到别的标签页的信号：本页没有登录态就什么都不做，否则清会话并通知订阅方
function dispatchAuthSignal(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.from && msg.from === AUTH_INSTANCE_ID) return; // 自己发的，忽略
  const type = msg.type;
  if (type !== 'logout' && type !== 'expired') return;
  const me = currentUser();
  if (!me) return; // 本页已是未登录状态，无需清也无需切界面
  // 吊销是按「用户」生效的（token_epoch+1），同账号不同标签页 token 不同但 uid 相同：
  // 按 uid 匹配才不会漏清；别的账号的标签页则忽略
  if (msg.uid && String(msg.uid) !== String(me.id)) return;
  clearAuth();
  if (type === 'expired') {
    // 与 401 所在页一致：把提示带到登录页（Login 挂载时 consumeAuthNotice 取走）
    try {
      sessionStorage.setItem(NOTICE_KEY, '登录已过期，请重新登录');
    } catch (e) {
      // 忽略
    }
  }
  const handlers = authSignalHandlers.slice();
  for (let i = 0; i < handlers.length; i += 1) {
    try {
      handlers[i](type);
    } catch (e) {
      // 单个订阅方异常不影响其它订阅方与广播链路
    }
  }
}

function bindAuthSignalReceivers() {
  if (authSignalBound) return;
  authSignalBound = true;
  const ch = getAuthChannel();
  if (ch) {
    try {
      ch.addEventListener('message', (e) => dispatchAuthSignal(e && e.data));
    } catch (e) {
      // addEventListener 不可用时只走下面的 storage 兜底
    }
  }
  // storage 兜底始终绑定：BC 在 bfcache 恢复等场景可能收不到消息，from 判重已够
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e) => {
      if (!e || e.key !== AUTH_FALLBACK_KEY || !e.newValue) return;
      let msg = null;
      try {
        msg = JSON.parse(e.newValue);
      } catch (err) {
        msg = null;
      }
      dispatchAuthSignal(msg);
    });
  }
}

// 广播登出信号。两条通道都走：BroadcastChannel 为主，localStorage 标记键为兜底，
// 接收方按 currentUser() 判空去重，重复收到同一条信号是幂等的。
function broadcastAuthSignal(type, stamp) {
  if (type !== 'logout' && type !== 'expired') return;
  const me = currentUser();
  const msg = { type: type, from: AUTH_INSTANCE_ID, at: Date.now(), uid: me ? me.id : null };
  const ch = getAuthChannel();
  if (ch) {
    try {
      ch.postMessage(msg);
    } catch (e) {
      // 忽略，继续走 storage 兜底
    }
  }
  try {
    localStorage.setItem(AUTH_FALLBACK_KEY, JSON.stringify(msg));
    localStorage.removeItem(AUTH_FALLBACK_KEY);
  } catch (e) {
    // 隐私模式等 localStorage 不可用时只依赖 BroadcastChannel
  }
}

/**
 * 订阅跨标签页登出信号，回调参数为 'logout' | 'expired'。
 * 返回取消订阅函数，组件卸载时必须调用。
 */
export function onAuthSignal(handler) {
  if (typeof handler !== 'function') return function noop() {};
  bindAuthSignalReceivers();
  authSignalHandlers.push(handler);
  return function unsubscribe() {
    const i = authSignalHandlers.indexOf(handler);
    if (i >= 0) authSignalHandlers.splice(i, 1);
  };
}

// 登录态失效：清 token/user 后整页 reload 回登录态；只 reload 一次，避免循环
function handleUnauthorized() {
  if (handlingUnauthorized) return;
  // 本页已经没有会话（可能刚被别的标签页清掉）：不重复清、不重复广播、不重复写提示
  const stamp = tokenStamp();
  if (!stamp) return;
  handlingUnauthorized = true;
  clearAuth();
  // 通知其它标签页一起回登录态（带清理前的会话指纹，别的会话的标签页会忽略）
  broadcastAuthSignal('expired', stamp);
  let recentlyReloaded = false;
  try {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || 0);
    recentlyReloaded = last > 0 && Date.now() - last < RELOAD_GUARD_MS;
    if (!recentlyReloaded) {
      sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
      // reload 会把 antd 的 message 一起冲掉，把提示带到登录页展示
      sessionStorage.setItem(NOTICE_KEY, '登录已过期，请重新登录');
    }
  } catch (e) {
    // sessionStorage 不可用时仍然尝试 reload 一次
  }
  if (!recentlyReloaded && typeof window !== 'undefined') {
    window.location.reload();
  } else {
    // 被 RELOAD_GUARD 抑制时复位，否则本页后续 401 会被永久吞掉
    handlingUnauthorized = false;
  }
}

async function post(path, body, options) {
  const opts = options || {};
  let res;
  try {
    res = await fetch(BASE + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch (e) {
    throw new Error('网络异常，请确认接口域名可访问：' + e.message);
  }
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }
  if (!res.ok || !data || data.ok === false) {
    const msg = (data && data.message) || '请求失败（HTTP ' + res.status + '）';
    const err = new Error(msg);
    err.code = data && data.code;
    err.status = res.status;
    // 仅业务接口自动登出；登录接口的 401 是「用户名或密码错误」，必须交给调用方提示
    if (opts.handleUnauthorized && isUnauthorized(err.status, err.code)) handleUnauthorized();
    throw err;
  }
  return data;
}

export async function login(username, password) {
  const res = await post(LOGIN_PATH, { username, password }, { handleUnauthorized: false });
  // 登录成功即为新会话，重置 reload 去重标记与过期提示
  try {
    sessionStorage.removeItem(RELOAD_GUARD_KEY);
    sessionStorage.removeItem(NOTICE_KEY);
  } catch (e) {
    // 忽略
  }
  return res;
}

// options.handleUnauthorized === false 时，401 只抛错、不自动登出（留给调用方处理）
export async function admin(action, payload, options) {
  const token = readSession('token') || '';
  const autoLogout = !(options && options.handleUnauthorized === false);
  const data = await post(
    ADMIN_PATH,
    Object.assign({ action, token }, payload || {}),
    { handleUnauthorized: autoLogout }
  );
  return data.data;
}

export function logout() {
  // 先取指纹再清，其它标签页据此判断「退的是不是同一个会话」
  const stamp = tokenStamp();
  // 让服务端把本用户 token_epoch +1：所有旧 token（含其它标签页）立即失效。
  // 显式关闭自动登出：这里的 401 是"已经失效"，不该再触发整页 reload 与过期提示。
  try {
    void admin('revoke_sessions', {}, { handleUnauthorized: false }).catch(() => {});
  } catch (e) { /* 忽略 */ }
  clearAuth();
  // 主动退出：通知其它已打开的标签页一起回登录态
  broadcastAuthSignal('logout', stamp);
}

// 读取并清除「登录已过期」提示，供登录页展示（读一次即清，避免反复弹）
export function consumeAuthNotice() {
  try {
    const msg = sessionStorage.getItem(NOTICE_KEY) || '';
    if (msg) sessionStorage.removeItem(NOTICE_KEY);
    return msg;
  } catch (e) {
    return '';
  }
}

export function currentUser() {
  try {
    return JSON.parse(readSession('user') || 'null');
  } catch (e) {
    return null;
  }
}

/** 供登录页写入会话（sessionStorage 优先，清掉旧 localStorage 残留） */
export function saveSession(token, user) {
  writeSession('token', token);
  writeSession('user', JSON.stringify(user));
}
