#!/usr/bin/env node
/**
 * 上线自检：对着一台**已经起来**的服务，逐条验「能不能给客户用」。
 *
 * 用法：
 *   node scripts/check-deploy.mjs                          # 默认打本机 3220
 *   node scripts/check-deploy.mjs https://geo.example.com  # 打生产域名（推荐）
 *   ADMIN_TOKEN=xxx node scripts/check-deploy.mjs https://geo.example.com
 *
 * 只读探针：不改数据、不提交作业、不消耗 AI 配额。
 * 有一项 FAIL 就 exit 1——上线前这个脚本必须全绿。
 */

const BASE = (process.argv[2] || process.env.BASE_URL || "http://127.0.0.1:3220").replace(/\/+$/, "");
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || "").trim();

let failed = 0;
let passed = 0;

function ok(name, detail = "") {
  passed += 1;
  console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
}
function bad(name, detail = "") {
  failed += 1;
  console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}
function skip(name, why) {
  console.log(`  SKIP  ${name} — ${why}`);
}

async function req(path, init = {}) {
  // 必须带超时：任一端点 hang 住会让门禁永久卡住（而不是报 FAIL）。
  // 8s 比健康检查自带的 5s 宽一点，避免把「慢」误判成「挂」。
  const res = await fetch(BASE + path, {
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    ...init,
  });
  const text = await res.text();
  return { res, text };
}

async function main() {
  console.log(`\n上线自检 → ${BASE}\n`);

  // 1. 服务活着，且配置接口可用
  const cfg = await req("/api/config");
  if (cfg.res.status !== 200) {
    bad("GET /api/config", `HTTP ${cfg.res.status}`);
  } else {
    let json = null;
    try {
      json = JSON.parse(cfg.text);
    } catch {
      /* 下面报 */
    }
    if (!json) bad("GET /api/config", "返回的不是 JSON");
    else if (typeof json.freeMode !== "boolean") bad("GET /api/config", "缺 freeMode 字段");
    else if (!(json.reportTtlDays > 0)) bad("GET /api/config", "reportTtlDays 非法");
    else ok("GET /api/config", `freeMode=${json.freeMode} ttl=${json.reportTtlDays}d 每IP=${json.perIpMax}`);
  }

  // 1b. 业务级健康检查（进程活着 ≠ 能接单）
  const health = await req("/api/health");
  let healthJson = null;
  if (health.res.status !== 200) {
    bad("GET /api/health", `HTTP ${health.res.status}（503 表示 down，200 才可能健康）`);
  } else {
    let json = null;
    try {
      json = JSON.parse(health.text);
    } catch {
      /* 下面报 */
    }
    healthJson = json;
    if (!json || typeof json.ok !== "boolean") bad("GET /api/health", "返回格式不对");
    else if (json.status !== "ok") bad("GET /api/health", `status=${json.status}（degraded 也不行）`);
    else ok("GET /api/health", `ok / ${new Date(json.time).toISOString()}`);
    if (json && JSON.stringify(json).length > 240) {
      bad("GET /api/health 公开面", "匿名响应过长，可能把队列/作业 id 之类的明细吐给了公网");
    }
  }

  // 1b. 持久化：能写 ≠ 留得住。容器临时盘上服务一切正常，直到下一次发版把盘换掉，
  //     已发出的报告链接集体 404——这是客户能看见的损失，所以上线门禁必须拦住它。
  //
  //     判据要和 lib/health.ts 同口径：容器**没有持久卷**是本项目的既定形态，
  //     数据靠「云端兜底（PG）」留住。只看 storage.durable 会让这项永远 FAIL，
  //     门禁与实现打架的结果是所有人都学会忽略退出码。
  const persistEnabled = healthJson?.persist?.enabled === true;
  const survives = healthJson?.storage?.durable === true || persistEnabled;
  if (!healthJson) {
    skip("持久化", "拿不到 health JSON，无法判断");
  } else if (healthJson.storage?.durable === true) {
    ok("持久化", `第 ${healthJson.storage.boots} 次启动仍看到卷标记，数据跨发版留存`);
  } else if (persistEnabled) {
    ok(
      "持久化",
      `本地是临时盘（第 ${healthJson.storage?.boots ?? "?"} 次冷启动），但云端兜底已启用：发版后报告与留资可回源`,
    );
  } else {
    bad(
      "持久化",
      "既没有持久卷、也没启用云端兜底（GEO_PERSIST_URL/TOKEN）：每次重新部署都会清空报告与线索，旧链接全部 404",
    );
  }
  if (!survives && healthJson) bad("持久化判据", "既无持久卷也无云端兜底");

  // 1c. 签名密钥是否固定到环境变量。
  //     没固定时密钥落在临时盘：换实例即换密钥 → 所有已发出的 ?t= 链接失效，
  //     哪怕报告本身好好躺在云端。这是「报告集体 404」的另一半原因，必须拦住。
  if (!healthJson) {
    skip("签名密钥", "拿不到 health JSON");
  } else if (healthJson.secretConfigured === true) {
    ok("签名密钥", "GEO_RESULT_SECRET 已固定到环境变量，发版不会让旧链接失效");
  } else if (healthJson.secretConfigured === false) {
    bad(
      "签名密钥",
      "GEO_RESULT_SECRET 未设置：密钥落在临时盘，重新部署后所有已发出的报告链接都会 404。请把它固定到环境变量",
    );
  } else {
    skip("签名密钥", "线上版本还没上报 secretConfigured（旧版本），部署新版后再验");
  }

  // 1d. strict 健康：degraded 也要判失败。
  //     理由与 docs/UPTIME.md 一致——degraded 意味着「客户能提交但必然失败」，
  //     对客户来说和挂了没区别；默认的 /api/health 会把这种状态报成 200。
  const strictHealth = await req("/api/health?strict=1");
  if (strictHealth.res.status === 200) {
    ok("strict 健康", "status=ok（degraded 会在这里变成 503）");
  } else if (strictHealth.res.status === 503) {
    bad("strict 健康", "服务处于 degraded 或 down：能看旧报告但接新单会坏，客户提交必然失败");
  } else {
    bad("strict 健康", `HTTP ${strictHealth.res.status}（预期 200 或 503）`);
  }
  // 2. 有可用引擎（否则客户点了也跑不起来）
  const eng = await req("/api/engines");
  if (eng.res.status !== 200) {
    bad("GET /api/engines", `HTTP ${eng.res.status}`);
  } else {
    let json = null;
    try {
      json = JSON.parse(eng.text);
    } catch {
      /* */
    }
    if (!json || typeof json.ready !== "number") bad("GET /api/engines", "返回格式不对");
    else if (json.ready === 0) bad("GET /api/engines", "ready=0：没有配置任何 AI 平台，客户提交也无意义");
    else ok("GET /api/engines", `ready=${json.ready}/${json.total}`);

    // 2b. 面向客户的接口不该带出运维信息：密钥、key 字段、环境变量名、模型名
    const leaks = [
      [/sk-[A-Za-z0-9_-]{12,}/, "疑似 API 密钥"],
      [/"key"\s*:/, '"key" 字段'],
      [/_(API_KEY|API_BASE)/, "环境变量名"],
      [/"keyEnv"/, "keyEnv 字段"],
      [/"model"\s*:/, "模型名"],
    ].filter(([re]) => re.test(eng.text));
    if (leaks.length > 0) {
      bad("GET /api/engines 泄漏检查", `暴露了 ${leaks.map(([, w]) => w).join("、")}`);
    } else {
      ok("GET /api/engines 泄漏检查", "无密钥、无 keyEnv、无模型名");
    }
  }

  // 3. 客户填表页可用
  const start = await req("/start");
  if (start.res.status !== 200) bad("GET /start", `HTTP ${start.res.status}`);
  else if (!start.text.includes("诊断对象")) bad("GET /start", "页面里没有向导第一步");
  else ok("GET /start", `${start.text.length} 字节，含四步向导`);

  // 4. 报告不可裸访问（id 当凭据是漏洞）
  const raw = await req("/result/dx_20260101000000_zzzzzz");
  if (raw.res.status === 404) ok("GET /result/<id> 无签名", "404，正确");
  else bad("GET /result/<id> 无签名", `HTTP ${raw.res.status}，报告可能可被枚举`);

  // 5. 状态接口同样要签名
  const st = await req("/api/status/dx_20260101000000_zzzzzz");
  if (st.res.status === 404) ok("GET /api/status/<id> 无签名", "404，正确");
  else bad("GET /api/status/<id> 无签名", `HTTP ${st.res.status}`);

  // 6. 后台默认关闭或需要凭据
  const admin = await req("/admin");
  if (admin.res.status === 307 || admin.res.status === 308) {
    ok("GET /admin 未登录", "跳转登录页");
  } else if (admin.res.status === 200 && admin.text.includes("GEO_ADMIN_TOKEN")) {
    ok("GET /admin 未登录", "后台处于关闭状态（未配口令）");
  } else if (admin.res.status === 200) {
    bad("GET /admin 未登录", "200 且没有闸门提示——后台可能对公网裸奔");
  } else {
    bad("GET /admin 未登录", `HTTP ${admin.res.status}`);
  }

  // 7. 登录取证（给了口令才验）
  if (!ADMIN_TOKEN) {
    skip("POST /api/admin/login", "未提供 ADMIN_TOKEN，跳过（上线前请补验）");
  } else {
    const wrong = await req("/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: ADMIN_TOKEN + "_wrong" }),
    });
    if (wrong.res.status !== 401) bad("POST /api/admin/login 错口令", `HTTP ${wrong.res.status}，应为 401`);
    else ok("POST /api/admin/login 错口令", "401");

    const right = await req("/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: ADMIN_TOKEN }),
    });
    const cookie = right.res.headers.get("set-cookie") || "";
    if (right.res.status !== 200) bad("POST /api/admin/login 正确口令", `HTTP ${right.res.status}`);
    else if (!/geo_admin=/.test(cookie)) bad("POST /api/admin/login 正确口令", "没下发 geo_admin cookie");
    else if (!/HttpOnly/i.test(cookie)) bad("POST /api/admin/login 正确口令", "cookie 缺 HttpOnly");
    else ok("POST /api/admin/login 正确口令", "200 + HttpOnly cookie");

    const withCookie = await req("/admin", { headers: { cookie: cookie.split(";")[0] } });
    if (withCookie.res.status === 200 && withCookie.text.includes("作业")) ok("GET /admin 已登录", `${withCookie.text.length} 字节`);
    else bad("GET /admin 已登录", `HTTP ${withCookie.res.status}`);
  }

  // 8. 安全响应头（token 不能进 Referer、带凭据的页面不能进 CDN/代理缓存）
  const h = cfg.res.headers;
  const rp = h.get("referrer-policy") || "";
  const ct = h.get("x-content-type-options") || "";
  if (/no-referrer/i.test(rp)) ok("Referrer-Policy", rp);
  else bad("Referrer-Policy", rp || "缺失（签名会随 Referer 漏给第三方）");
  if (/nosniff/i.test(ct)) ok("X-Content-Type-Options", ct);
  else bad("X-Content-Type-Options", ct || "缺失");

  const resPage = await req("/start");
  const cc = (resPage.res.headers.get("cache-control") || "").toLowerCase();
  // 判据（2026-11-27 修订）：
  //   - 一年 s-maxage 是 Next 对预渲染页的默认值，换版后边缘/CDN 会继续返回旧页面 → 必须 FAIL；
  //   - no-store / private / must-revalidate 都是「不会被长期边缘缓存」的可接受形态 → PASS；
  //   - 其它（空值、只有 max-age=N 且无校验语义）无法判断 → SKIP。
  // 之前一律把非 no-store 记成 SKIP，导致「已修好」和「没修」在输出里长得一样。
  const sMaxMatch = /s-maxage\s*=\s*(\d+)/i.exec(cc);
  const sMax = sMaxMatch ? Number(sMaxMatch[1]) : 0;
  if (sMax > 300) {
    bad(
      "Cache-Control（填写页）",
      `s-maxage=${sMax}，换版后边缘缓存会继续返回旧页面`
    );
  } else if (/no-store|private|must-revalidate/i.test(cc)) {
    ok("Cache-Control（填写页）", cc);
  } else {
    skip(
      "Cache-Control（填写页）",
      `当前为 "${cc || "未设置"}"，无法判断是否会被长期边缘缓存`
    );
  }

  // 9. 跳转到 https（生产域名才验）
  if (BASE.startsWith("http://") && !/127\.0\.0\.1|localhost/.test(BASE)) {
    bad("TLS", "生产地址仍是 http://，证书没上或反代没生效");
  } else if (BASE.startsWith("https://")) {
    ok("TLS", "https 正常");
  } else {
    skip("TLS", "本机自检，不校验");
  }

  console.log(`\n结果：${passed} 通过 / ${failed} 失败\n`);
  if (failed > 0) {
    console.log("上线前必须把 FAIL 全部清掉；SKIP 项请在真域名上补验。\n");
    process.exit(1);
  }
  console.log("全部通过，可以放客户进来。\n");
}

main().catch((err) => {
  console.error("\n自检脚本自身出错：", err?.message || err);
  process.exit(2);
});
