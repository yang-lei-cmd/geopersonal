import { BASE, APP, ADMIN_USER, ADMIN_PASS } from './_env.mjs';
// 会话吊销 + chunked 体积上限 回归

const checks = [];
function check(name, pass, extra) {
  checks.push({ name, pass: !!pass, extra: extra === undefined ? null : extra });
}

async function post(path, body, base) {
  const r = await fetch((base || BASE) + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* ignore */ }
  return { status: r.status, json, text };
}

function decodePayload(token) {
  try {
    const body = String(token).split('.')[0];
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch (e) {
    return null;
  }
}

(async () => {
  const login = await post('/api-login', { username: ADMIN_USER, password: ADMIN_PASS });
  const token = login.json && login.json.token;
  check('登录成功', !!token);
  const payload = decodePayload(token);
  check('token 带 ep 字段', payload && typeof payload.ep === 'number', payload && payload.ep);

  const ok = await post('/api-admin', { action: 'content_list', token, pageSize: 1 });
  check('吊销前 token 可用', ok.status === 200, ok.status);

  const revoked = await post('/api-admin', { action: 'revoke_sessions', token });
  check('revoke_sessions 成功', revoked.status === 200 && revoked.json && revoked.json.ok, revoked.status);

  const after = await post('/api-admin', { action: 'content_list', token, pageSize: 1 });
  check('吊销后旧 token 401', after.status === 401, after.status);

  const relogin = await post('/api-login', { username: ADMIN_USER, password: ADMIN_PASS });
  const newToken = relogin.json && relogin.json.token;
  check('重新登录拿到新 token', !!newToken && newToken !== token);
  const ok2 = await post('/api-admin', { action: 'content_list', token: newToken, pageSize: 1 });
  check('新 token 可用', ok2.status === 200, ok2.status);

  // chunked：不带 content-length，用流式 body 发 >16KB
  const big = 'x'.repeat(20 * 1024);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"brandName":"'));
      controller.enqueue(new TextEncoder().encode(big));
      controller.enqueue(new TextEncoder().encode('"}'));
      controller.close();
    }
  });
  let chunkedStatus = null;
  try {
    const r = await fetch(APP + '/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half'
    });
    chunkedStatus = r.status;
  } catch (e) {
    chunkedStatus = 'ERR:' + (e && e.message);
  }
  check('chunked 超大 body → 413', chunkedStatus === 413, chunkedStatus);

  console.log(JSON.stringify({ checks, passed: checks.filter((c) => c.pass).length, failed: checks.filter((c) => !c.pass).length }, null, 2));
  process.exit(checks.some((c) => !c.pass) ? 1 : 0);
})();
