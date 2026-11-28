// ============================================================
// geo-persist：报告持久化中转（云函数）
//
// 背景：geo-dx 跑在云托管容器里，/app/data 是临时盘，一发版就清库。
// 该体验版环境挂不上 CFS、COS 挂载也失败；且环境是 **PostgreSQL 模式**，
// 旧 storage.uploadFile 直接报 SDK_UPGRADE_REQUIRED（实测），所以持久化落到 PG。
//
// 接口（网关 HTTP 触发，共享口令保护）：
//   POST /            body { runId, job }        header x-persist-token
//                     → upsert 到 geo_dx_jobs(run_id, payload)
//   GET  /?runId=xxx  header x-persist-token
//                     → { runId, job, answersOmitted }；job.report.evidence[].answer 一律为空串
//                       （避免客户回答原文被 SCF 的 Response 日志整包记进 CLS）
//   GET  /?runId=xxx&answers=from,size  header x-persist-token
//                     → { runId, total, from, size, answers: [{index, answer}] }（size 上限 5）
//   GET  /?ping=1[&debug=1|2]  → 健康探针（不需要口令，不碰业务表）
//
// 口令来源：环境变量 PERSIST_TOKEN；未配置时拒绝一切读写（默认关闭不是默认放行）。
// ============================================================
const cloudbase = require("@cloudbase/node-sdk");

const TOKEN = (process.env.PERSIST_TOKEN || "").trim();
const TABLE = (process.env.PERSIST_TABLE || "geo_dx_jobs").trim();
const LEAD_TABLE = (process.env.PERSIST_LEAD_TABLE || "geo_dx_leads").trim();
const LEAD_ID_RE = /^lead_[0-9]{14}_[a-z0-9]{2,8}$/;

let appCache = null;
function app() {
  if (!appCache) appCache = cloudbase.init({ env: cloudbase.SYMBOL_CURRENT_ENV });
  return appCache;
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    body: JSON.stringify(body),
  };
}

function normalize(event) {
  const httpMethod = (event.httpMethod || event.requestContext?.httpMethod || "GET").toUpperCase();
  const headers = {};
  for (const [k, v] of Object.entries(event.headers || {})) headers[String(k).toLowerCase()] = v;
  let query = event.queryStringParameters || {};
  if (!event.queryStringParameters && event.queryString) {
    try {
      query = Object.fromEntries(new URL(`http://x/?${event.queryString}`).searchParams.entries());
    } catch {
      query = {};
    }
  }
  let body = event.body;
  if (typeof body === "string" && event.isBase64Encoded) body = Buffer.from(body, "base64").toString("utf8");
  let parsed = null;
  if (typeof body === "string" && body.trim()) {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
  }
  return { httpMethod, headers, query, parsed };
}

/** 定长比较，避免时序侧信道；未配置口令时一律 false */
function authed(headers) {
  if (!TOKEN) return false;
  const given = String(headers["x-persist-token"] || "").trim();
  if (!given || given.length !== TOKEN.length) return false;
  let diff = 0;
  for (let i = 0; i < TOKEN.length; i += 1) diff |= given.charCodeAt(i) ^ TOKEN.charCodeAt(i);
  return diff === 0;
}

const RUN_ID_RE = /^dx_[0-9]{14}_[a-z0-9]{6}$/;

/** 把 SDK 返回值（可能是 {data}、数组、或 throw）统一成行数组 */
function rowsOf(out) {
  if (!out) return [];
  if (Array.isArray(out)) return out;
  if (Array.isArray(out.data)) return out.data;
  if (out.data && typeof out.data === "object") return [out.data];
  return [];
}

/** jsonb 有时会以字符串返回，解析失败就当没有 */
function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 把 rpc 的返回稳定地折成 boolean。
 *
 * 踩过的坑：`Boolean(parsedOut)` 在 rpc 返回单行对象 `{ geo_dx_email_used: false }` 时
 * 恒为 true（对象永远 truthy），结果「所有邮箱都显示已用过」。必须按 key 取，取不到再看值。
 */
function boolOf(raw, keys) {
  let value = raw;
  if (typeof value === "string") value = safeJson(value);
  if (Array.isArray(value)) value = value[0];
  if (typeof value === "boolean") return value;
  if (value && typeof value === "object") {
    for (const key of keys) {
      if (typeof value[key] === "boolean") return value[key];
    }
    const firstBoolean = Object.keys(value)
      .map((key) => value[key])
      .find((item) => typeof item === "boolean");
    if (typeof firstBoolean === "boolean") return firstBoolean;
  }
  return false;
}

exports.main = async (event) => {
  try {
    return await handle(event);
  } catch (err) {
    // 本环境未开通日志服务，只能靠响应体自证错误
    const msg = String((err && err.message) || err);
    return json(500, {
      ok: false,
      error: msg.slice(0, 500),
      stack: String((err && err.stack) || "").split("\n").slice(0, 4).join(" | ").slice(0, 500),
    });
  }
};

async function handle(event) {
  const { httpMethod, headers, query, parsed } = normalize(event);

  // 探针：不碰业务表、不需要口令
  if (query.ping === "1" || query.ping === 1) {
    const base = { ok: true, configured: Boolean(TOKEN), table: TABLE };
    if (query.debug === "1") {
      const inst = app();
      const proto = Object.getPrototypeOf(inst) || {};
      return json(200, {
        ...base,
        debug: {
          sdkVersion: cloudbase.version,
          pkgVersion: require("@cloudbase/node-sdk/package.json").version,
          protoKeys: Object.getOwnPropertyNames(proto).slice(0, 24),
          hasRdb: typeof inst.rdb,
          hasUploadFile: typeof inst.uploadFile,
          hasStorage: typeof inst.storage,
        },
      });
    }
    if (query.debug === "2") {
      const cli = app().rdb();
      const proto = Object.getPrototypeOf(cli) || {};
      let fromProtoKeys = [];
      try {
        fromProtoKeys = Object.getOwnPropertyNames(Object.getPrototypeOf(cli.from(TABLE)) || {}).slice(0, 30);
      } catch (e) {
        fromProtoKeys = ["fromError:" + String((e && e.message) || e).slice(0, 120)];
      }
      return json(200, {
        ...base,
        debug: {
          cliProtoKeys: Object.getOwnPropertyNames(proto).slice(0, 24),
          fromProtoKeys,
        },
      });
    }
    return json(200, base);
  }

  if (!TOKEN) return json(503, { ok: false, error: "PERSIST_TOKEN 未配置，持久化已关闭" });
  if (!authed(headers)) return json(401, { ok: false, error: "unauthorized" });

  // ── 写入 ────────────────────────────────────────────────
  if (httpMethod === "POST") {
    // 删除云端归档：隐私承诺要求"删了就是删了"，本地删掉后云端还能被读回，等于没删。
    if (parsed && parsed.kind === "delete") {
      const runId = String(parsed.runId || "").trim();
      if (!RUN_ID_RE.test(runId)) return json(400, { ok: false, error: "invalid runId" });
      const out = await app().rdb().from(TABLE).delete().eq("run_id", runId).select("run_id");
      const err = out && out.error;
      if (err) return json(500, { ok: false, error: String(err.message || err).slice(0, 300) });
      const deleted = rowsOf(out).length;
      return json(200, { ok: true, runId, deleted });
    }

    // 云端保留期清理：报告 30 天 / 留资 90 天。逻辑在 PG 函数里，这里只转发。
    if (parsed && parsed.kind === "purge") {
      const jobDays = Math.max(1, Number(parsed.jobDays) || 30);
      const leadDays = Math.max(1, Number(parsed.leadDays) || 90);
      const out = await app().rdb().rpc("geo_dx_purge", { job_days: jobDays, lead_days: leadDays });
      if (out && out.error) {
        return json(500, { ok: false, error: String(out.error.message || out.error).slice(0, 300) });
      }
      const raw = out && out.data !== undefined ? out.data : out;
      const parsedOut = typeof raw === "string" ? safeJson(raw) : raw;
      const row = Array.isArray(parsedOut) ? parsedOut[0] : parsedOut;
      return json(200, {
        ok: true,
        jobs: Number(row && row.jobs) || 0,
        leads: Number(row && row.leads) || 0,
      });
    }

    // 留资：比报告更要紧，独立通道
    if (parsed && parsed.kind === "lead") {
      const lead = parsed.lead;
      const leadId = lead && typeof lead.id === "string" ? lead.id.trim() : "";
      const jobId = lead && typeof lead.jobId === "string" ? lead.jobId.trim() : "";
      if (!LEAD_ID_RE.test(leadId)) return json(400, { ok: false, error: "invalid lead id" });
      if (!RUN_ID_RE.test(jobId)) return json(400, { ok: false, error: "invalid jobId" });
      if (typeof lead.email !== "string" && typeof lead.phone !== "string") {
        return json(400, { ok: false, error: "lead.email / lead.phone 至少一项" });
      }
      if (typeof lead.email === "string" && lead.email.length > 254) {
        return json(400, { ok: false, error: "email too long" });
      }
      if (typeof lead.phone === "string" && lead.phone.length > 20) {
        return json(400, { ok: false, error: "phone too long" });
      }
      const out = await app()
        .rdb()
        .from(LEAD_TABLE)
        .upsert([{ id: leadId, job_id: jobId, payload: lead, created_at: lead.createdAt || new Date().toISOString() }]);
      const err = out && out.error;
      if (err) return json(500, { ok: false, error: String(err.message || err).slice(0, 300) });
      return json(200, { ok: true, leadId });
    }

    // 邮箱校验记录：后台要看到「谁校验了邮箱」，即使他没留资
    if (parsed && parsed.kind === "verify") {
      const v = parsed.verify;
      const id = v && typeof v.id === "string" ? v.id.trim() : "";
      const email = v && typeof v.email === "string" ? v.email.trim() : "";
      if (!/^vmail_[0-9]{14}_[a-z0-9]{2,8}$/.test(id)) return json(400, { ok: false, error: "invalid verify id" });
      if (!email || email.length > 254 || email.indexOf("@") < 0) {
        return json(400, { ok: false, error: "invalid email" });
      }
      const out = await app()
        .rdb()
        .from("geo_dx_verified_emails")
        .upsert([
          {
            id: id,
            email: email,
            ip: typeof v.ip === "string" ? v.ip.slice(0, 64) : null,
            job_id: typeof v.jobId === "string" && v.jobId ? v.jobId.slice(0, 128) : null,
            created_at: v.createdAt || new Date().toISOString(),
            payload: v,
          },
        ]);
      const err = out && out.error;
      if (err) return json(500, { ok: false, error: String(err.message || err).slice(0, 300) });
      return json(200, { ok: true, verifyId: id });
    }

    // 邮箱验证码：写 / 取 / 删（云端副本，防容器发版丢码）
    if (parsed && parsed.kind === "code_put") {
      const code = parsed.code;
      const email = code && typeof code.email === "string" ? code.email.trim().toLowerCase() : "";
      const codeHash = code && typeof code.codeHash === "string" ? code.codeHash.trim() : "";
      const expiresAt = code && typeof code.expiresAt === "string" ? code.expiresAt : "";
      if (!email || email.indexOf("@") < 0 || email.length > 254) return json(400, { ok: false, error: "invalid email" });
      if (!/^[0-9a-f]{64}$/.test(codeHash)) return json(400, { ok: false, error: "invalid codeHash" });
      if (!expiresAt) return json(400, { ok: false, error: "invalid expiresAt" });
      const out = await app().rdb().rpc("geo_dx_code_put", { p_email: email, p_hash: codeHash, p_expires: expiresAt });
      if (out && out.error) return json(500, { ok: false, error: String(out.error.message || out.error).slice(0, 300) });
      return json(200, { ok: true });
    }

    if (parsed && parsed.kind === "code_take") {
      const email = parsed && typeof parsed.email === "string" ? parsed.email.trim().toLowerCase() : "";
      const codeHash = parsed && typeof parsed.codeHash === "string" ? parsed.codeHash.trim() : "";
      if (!email || email.indexOf("@") < 0 || !/^[0-9a-f]{64}$/.test(codeHash)) {
        return json(400, { ok: false, error: "invalid code_take payload" });
      }
      const out = await app().rdb().rpc("geo_dx_code_take", { p_email: email, p_hash: codeHash });
      if (out && out.error) return json(500, { ok: false, error: String(out.error.message || out.error).slice(0, 300) });
      const raw = out && out.data !== undefined ? out.data : out;
      // 函数返回 jsonb（{result:"ok"}）；也兼容 SDK 直接给字符串/数组的旧形态
      let value = raw;
      if (Array.isArray(value)) value = value[0];
      if (value && typeof value === "object") {
        value = value.result !== undefined ? value.result : value.geo_dx_code_take !== undefined ? value.geo_dx_code_take : Object.values(value)[0];
      }
      const text = typeof value === "string" ? value.trim().toLowerCase() : "";
      const allowed = ["ok", "wrong", "expired", "missing", "too_many"];
      return json(200, { ok: true, result: allowed.includes(text) ? text : "missing" });
    }

    if (parsed && parsed.kind === "code_del") {
      const email = parsed && typeof parsed.email === "string" ? parsed.email.trim().toLowerCase() : "";
      if (!email || email.indexOf("@") < 0) return json(400, { ok: false, error: "invalid email" });
      const out = await app().rdb().rpc("geo_dx_code_del", { p_email: email });
      if (out && out.error) return json(500, { ok: false, error: String(out.error.message || out.error).slice(0, 300) });
      return json(200, { ok: true });
    }

    const runId = parsed && typeof parsed.runId === "string" ? parsed.runId.trim() : "";
    if (!RUN_ID_RE.test(runId)) return json(400, { ok: false, error: "invalid runId" });
    if (!parsed || typeof parsed.job !== "object" || parsed.job === null) {
      return json(400, { ok: false, error: "job 必填且必须是对象" });
    }
    const out = await app()
      .rdb()
      .from(TABLE)
      .upsert([{ run_id: runId, payload: parsed.job, saved_at: new Date().toISOString() }]);
    const err = out && out.error;
    if (err) return json(500, { ok: false, error: String(err.message || err).slice(0, 300) });
    return json(200, { ok: true, runId, bytes: Buffer.byteLength(JSON.stringify(parsed.job), "utf8") });
  }

  // ── 读取 ────────────────────────────────────────────────
  if (httpMethod === "GET") {
    // 历史列表：云端作业摘要（不带回答原文，与 JobSummary 同口径）
    if (String(query.kind || "") === "list") {
      const limit = Math.min(500, Math.max(1, Number(query.limit) || 100));
      const out = await app().rdb().rpc("geo_dx_list_jobs", { limit_n: limit });
      if (out && out.error) {
        return json(500, { ok: false, error: String(out.error.message || out.error).slice(0, 300) });
      }
      const raw = out && out.data !== undefined ? out.data : out;
      const parsedOut = typeof raw === "string" ? safeJson(raw) : raw;
      const rows = Array.isArray(parsedOut) ? parsedOut : parsedOut ? [parsedOut] : [];
      return json(200, { ok: true, jobs: rows });
    }

    // 全量留资（后台用）：容器重建后本地 leads.json 为空，后台仍要能看到云端留资
    if (String(query.kind || "") === "leads") {
      const limit = Math.min(500, Math.max(1, Number(query.limit) || 200));
      const out = await app().rdb().from(LEAD_TABLE).select("payload").limit(limit);
      const err = out && out.error;
      if (err) return json(500, { ok: false, error: String(err.message || err).slice(0, 300) });
      const leads = rowsOf(out)
        .map((row) => (typeof row.payload === "string" ? safeJson(row.payload) : row.payload))
        .filter((row) => row && typeof row === "object");
      return json(200, { ok: true, leads });
    }

    // 邮箱校验记录（后台用）：容器重建后本地为空，仍要能看到云端记录
    if (String(query.kind || "") === "verified") {
      const limit = Math.min(500, Math.max(1, Number(query.limit) || 200));
      const out = await app().rdb().rpc("geo_dx_list_verified", { limit_n: limit });
      if (out && out.error) {
        return json(500, { ok: false, error: String(out.error.message || out.error).slice(0, 300) });
      }
      const raw = out && out.data !== undefined ? out.data : out;
      const parsedOut = typeof raw === "string" ? safeJson(raw) : raw;
      const rows = Array.isArray(parsedOut) ? parsedOut : parsedOut ? [parsedOut] : [];
      return json(200, {
        ok: true,
        verified: rows.map(function (r) {
          return {
            id: r.id,
            email: r.email,
            jobId: r.job_id || "",
            createdAt: r.created_at,
          };
        }),
      });
    }

    // 同一邮箱是否已经绑定过作业（= 真的用掉了一次免费体检；提交侧用）
    if (String(query.kind || "") === "email_bound") {
      const email = String(query.email || "").trim().toLowerCase();
      if (!email || email.length > 254 || email.indexOf("@") < 0) {
        return json(400, { ok: false, error: "invalid email" });
      }
      const out = await app().rdb().rpc("geo_dx_email_bound", { p_email: email });
      if (out && out.error) {
        return json(500, { ok: false, error: String(out.error.message || out.error).slice(0, 300) });
      }
      const raw = out && out.data !== undefined ? out.data : out;
      const parsedOut = typeof raw === "string" ? safeJson(raw) : raw;
      const bound = boolOf(parsedOut, ["geo_dx_email_bound", "bound"]);
      return json(200, { ok: true, email, bound });
    }

    // 同一邮箱是否已经用掉免费体检（job_id 已绑定 = 真的提交过）
    if (String(query.kind || "") === "email_used") {
      const email = String(query.email || "").trim().toLowerCase();
      if (!email || email.length > 254 || email.indexOf("@") < 0) {
        return json(400, { ok: false, error: "invalid email" });
      }
      const out = await app().rdb().rpc("geo_dx_email_used", { p_email: email });
      if (out && out.error) {
        return json(500, { ok: false, error: String(out.error.message || out.error).slice(0, 300) });
      }
      const raw = out && out.data !== undefined ? out.data : out;
      const parsedOut = typeof raw === "string" ? safeJson(raw) : raw;
      const used = boolOf(parsedOut, ["geo_dx_email_used", "used"]);
      return json(200, { ok: true, email, used });
    }

    // 留资查询：按 jobId 列出
    if (String(query.kind || "") === "lead") {
      const jobId = String(query.jobId || "").trim();
      if (!RUN_ID_RE.test(jobId)) return json(400, { ok: false, error: "invalid jobId" });
      const out = await app().rdb().from(LEAD_TABLE).select("payload").eq("job_id", jobId).limit(50);
      const err = out && out.error;
      if (err) return json(500, { ok: false, error: String(err.message || err).slice(0, 300) });
      const leads = rowsOf(out)
        .map((row) => (typeof row.payload === "string" ? safeJson(row.payload) : row.payload))
        .filter((row) => row && typeof row === "object");
      return json(200, { ok: true, jobId, leads });
    }

    const runId = String(query.runId || "").trim();
    if (!RUN_ID_RE.test(runId)) return json(400, { ok: false, error: "invalid runId" });
    const out = await app().rdb().from(TABLE).select("payload").eq("run_id", runId).limit(1);
    const err = out && out.error;
    if (err) return json(500, { ok: false, error: String(err.message || err).slice(0, 300) });
    const rows = rowsOf(out);
    if (rows.length === 0) return json(404, { ok: false, error: "not found" });
    const raw = rows[0].payload;
    const job = typeof raw === "string" ? safeJson(raw) : raw;

    // ── 回答原文按需下发（隐私）────────────────────────────────
    // 为什么：SCF 会把**完整响应体**记进 CLS 日志。而整包 job 里含客户品牌的
    // 全部 AI 回答原文——等于日志里存了一份客户报告副本，且不受 30 天 TTL 约束。
    //
    // 所以默认只下发骨架：evidence[].answer 一律置空字符串（保持 string 类型，
    // 上层 isUsableJob 的形状校验不受影响）。页面点开某条证据时再按页拉原文，
    // 这样日志里最多出现"用户主动点开的那几条"，而不是每次渲染整包。
    //
    // 仍然不是 0 暴露：导出/点开时的分页响应依旧会被记录，所以 CLS 保留期必须短
    // （见 docs/CLOUDRUN.md §4.1.1）。
    const evidenceList = Array.isArray(job && job.report && job.report.evidence)
      ? job.report.evidence
      : null;

    const answersParam = String(query.answers || "").trim();
    if (answersParam) {
      if (!evidenceList) return json(200, { ok: true, runId, total: 0, from: 0, size: 0, answers: [] });
      const parts = answersParam.split(",").map((value) => Number(value));
      const fromRaw = parts[0];
      const sizeRaw = parts[1];
      const from = Number.isFinite(fromRaw) && fromRaw >= 0 ? Math.floor(fromRaw) : 0;
      // 单页上限 5：一页太多就又把"整包"搬回日志里了
      const size = Number.isFinite(sizeRaw) && sizeRaw > 0 ? Math.min(Math.floor(sizeRaw), 5) : 5;
      const slice = evidenceList.slice(from, from + size).map((cell, offset) => ({
        index: from + offset,
        answer: cell && typeof cell.answer === "string" ? cell.answer : "",
      }));
      return json(200, { ok: true, runId, total: evidenceList.length, from, size, answers: slice });
    }

    const slim = evidenceList
      ? {
          ...job,
          report: {
            ...job.report,
            evidence: evidenceList.map((cell) => ({ ...cell, answer: "" })),
          },
        }
      : job;
    return json(200, {
      ok: true,
      runId,
      job: slim,
      answersOmitted: Boolean(evidenceList),
      evidenceCount: evidenceList ? evidenceList.length : 0,
    });
  }

  return json(405, { ok: false, error: "method not allowed" });
}
