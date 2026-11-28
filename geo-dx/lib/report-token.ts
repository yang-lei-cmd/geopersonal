// ============================================================
// 报告访问令牌（无状态签名）
//
// 问题：报告 URL 原来是 /result/dx_20261127103000_a1b2c3。
// 作业 id 带时间戳、随机部分只有 6 位 36 进制，且会出现在日志、CSV、聊天记录里——
// 等于「知道 id 就能读客户品牌与全部回答原文」，还能顺着时间戳枚举。
//
// 做法：不引入账号体系，只给 id 加一道 HMAC 签名：
//   /result/<id>?t=<token>     token = HMAC-SHA256(secret, id) 的前 22 位 base64url
// 无状态、无需存表，链接自带凭据；少了 t 或 t 不对，一律当「作业不存在」。
//
// secret 的三种来源（优先级从高到低）：
//   1) 环境变量 GEO_RESULT_SECRET（多实例部署必须用它，否则各实例签出的 token 不同）；
//   2) data/result-secret（首次运行时随机生成，权限 0600，跟着数据目录一起备份/删除）；
//   3) 数据目录不可写时退回进程内随机值——只记日志不静默，代价是重启后旧链接失效。
//
// 调试开关：GEO_RESULT_GUARD=0 关掉校验（仅本机排查用，部署环境不要开）。
// ============================================================
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** token 截取长度：22 位 base64url ≈ 132 bit，够挡住枚举，又不至于把 URL 拖长 */
const TOKEN_LENGTH = 22;

export function resultGuardEnabled(): boolean {
  return process.env.GEO_RESULT_GUARD !== "0";
}

/**
 * 签名密钥是否**来自环境变量**。
 *
 * 没配置时密钥会落在 data/result-secret（首次运行随机生成）——容器没有持久卷，
 * 重建后就是一把新密钥，所有旧 ?t= 链接立刻失效。
 * 所以「报告归档了、重启也能打开」这句承诺，需要同时满足：
 *   已归档（cloudArchived）+ 密钥固定（本函数为 true）。
 */
export function reportSecretConfigured(): boolean {
  return Boolean(process.env.GEO_RESULT_SECRET?.trim());
}

let cachedSecret: string | null = null;
let warnedEphemeral = false;

function dataDir(): string {
  return process.env.GEO_DATA_DIR?.trim() || path.join(process.cwd(), "data");
}

function loadSecret(): string {
  if (cachedSecret) return cachedSecret;

  const fromEnv = process.env.GEO_RESULT_SECRET?.trim();
  if (fromEnv) {
    cachedSecret = fromEnv;
    return cachedSecret;
  }

  const file = path.join(dataDir(), "result-secret");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing) {
      cachedSecret = existing;
      return cachedSecret;
    }
  } catch {
    // 首次运行还没有这个文件，下面生成
  }

  const fresh = crypto.randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(file, fresh, { encoding: "utf8", mode: 0o600 });
    cachedSecret = fresh;
    return cachedSecret;
  } catch (error) {
    if (!warnedEphemeral) {
      warnedEphemeral = true;
      console.error(
        `[report-token] 无法写入 ${file}（${(error as Error).message}）：本次进程改用临时 secret，` +
          "重启后旧链接会失效。部署环境请配置 GEO_RESULT_SECRET。",
      );
    }
    cachedSecret = crypto.randomBytes(32).toString("hex");
    return cachedSecret;
  }
}

/** 给一个作业 id 签 token（同一 secret 下结果稳定，可重复调用） */
export function signReportToken(runId: string): string {
  return crypto.createHmac("sha256", loadSecret()).update(runId).digest("base64url").slice(0, TOKEN_LENGTH);
}

/** 校验 token；GEO_RESULT_GUARD=0 时恒真（调试用） */
export function verifyReportToken(runId: string, token: string | null | undefined): boolean {
  if (!resultGuardEnabled()) return true;
  if (!token) return false;
  const expected = Buffer.from(signReportToken(runId), "utf8");
  const actual = Buffer.from(token, "utf8");
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

/** 页面/接口/历史列表统一的链接格式——只在这里拼，避免有人漏掉 ?t= */
export function reportHref(runId: string): string {
  return resultGuardEnabled() ? `/result/${runId}?t=${signReportToken(runId)}` : `/result/${runId}`;
}

/**
 * 轮询进度用的链接（同样带签名）。
 *
 * 为什么状态接口也要凭据：它返回的 resultUrl 本身就是一枚可用凭据。
 * 如果「知道 id 就能查状态」，那 id 泄漏 → 换到签名链接 → 读报告，
 * 整个 token 机制就被绕过去了（审计发现的 P1-8）。
 * 现在提交时只把这枚链接发给提交者本人，其他人拿 id 只会得到 404。
 */
export function statusHref(runId: string): string {
  return resultGuardEnabled() ? `/api/status/${runId}?t=${signReportToken(runId)}` : `/api/status/${runId}`;
}

/** 供测试使用：清掉进程内缓存的 secret（改了 env 之后必须调） */
export function resetReportTokenCache(): void {
  cachedSecret = null;
  warnedEphemeral = false;
}
