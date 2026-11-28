// ============================================================
// 运维口的管理员闸门（历史列表 / 作业清单）
//
// 为什么需要它：报告本身已经有签名（lib/report-token.ts），但「签名」只保护
// 打开报告这一跳。下面这三个口子曾经能**签发**凭据或者直接倒出客户名单：
//   - GET /api/status/<id>   无鉴权，返回里面就带着 ?t= 签名链接；
//   - GET /api/jobs          无鉴权，返回全部作业的 id + 品牌名 + 提及率；
//   - GET /history           无鉴权，为所有作业（含没有报告的）签 token。
// 只要 id 泄漏过一次（日志、CSV、聊天记录），走一趟 /api/status 就能换到可用链接——
// 那套 token 就等于没设。所以「发凭据的地方」必须自己也要凭据。
//
// 模型：单机部署没有账号体系，用一枚运维口令：
//   GEO_ADMIN_TOKEN=<长随机串>
// 传法二选一：?token=<口令> 或请求头 x-admin-token。
// **未配置 = 默认关闭**（不是默认放行）：宁可历史页不可用，也不把客户名单公开。
// ============================================================
import crypto from "node:crypto";
import { hasAdminSessionCookie } from "./admin-session";

/** 配置了运维口令才说明这一版允许看运维视图 */
export function adminGateConfigured(): boolean {
  return (process.env.GEO_ADMIN_TOKEN ?? "").trim().length > 0;
}

function configuredToken(): string | null {
  const token = (process.env.GEO_ADMIN_TOKEN ?? "").trim();
  return token.length > 0 ? token : null;
}

/** 常量时间比较，避免用响应时间一位一位试 */
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** 口令是否匹配（页面用 searchParams、接口用 query/header，都汇到这里） */
export function adminTokenMatches(candidate: string | null | undefined): boolean {
  const expected = configuredToken();
  if (!expected) return false; // 未配置 → 一律不放行
  if (!candidate) return false;
  return safeEqual(expected, candidate.trim());
}

/** 从请求里取出运维口令：优先请求头（不落访问日志），其次 ?token= */
export function presentedAdminToken(request: Request): string | null {
  const header = request.headers.get("x-admin-token");
  if (header && header.trim()) return header.trim();
  try {
    return new URL(request.url).searchParams.get("token");
  } catch {
    return null;
  }
}

/**
 * 三种通过方式，优先级从高到低：
 *   1. 请求头 `x-admin-token`（不落访问日志，脚本用）；
 *   2. `?token=`（兼容旧的收藏链接，会进日志，逐步淘汰）；
 *   3. 后台登录后的签名 cookie（/admin 登录一次，其余页面复用）。
 */
export function isAdminAuthorized(request: Request): boolean {
  if (adminTokenMatches(presentedAdminToken(request))) return true;
  return hasAdminSessionCookie(request);
}

/**
 * 受众：同一道闸门，看页面的人和调接口的人不是同一批人，话术必须分开。
 *   customer —— 客户可能点到的页面（/history）。只说「需要授权」+ 一条真实的求助方式，
 *               **不得出现** /admin、GEO_ADMIN_TOKEN、?token=：那是把鉴权机制印在客户面前，
 *               等于告诉任何点进来的人「有这么几个口子」，其中 ?token= 还是可试的旁路。
 *   api      —— /api/jobs、/api/admin/* 的 JSON 错误体，读它的是脚本与运维，保留可直接照做的细节。
 *   admin    —— 管理侧自己的提示（/admin）。管理员本来就要登录，技术细节对他有用，不该删。
 * 旧的 "page" 档已删除：它把「页面」与「管理员页面」混成一个词，
 * 而 /history 恰恰是客户入口——受众必须由调用点显式声明，而不是按「是不是页面」猜。
 */
export type AdminGateAudience = "customer" | "api" | "admin";

/**
 * 统一话术。缺省 = customer：万一有人漏传受众，朝「不泄漏」的方向失败，
 * 而不是把管理员提示印到客户脸上。
 */
export function adminGateMessage(audience: AdminGateAudience = "customer"): string {
  if (audience === "customer") {
    // 客户版：不解释实现，也不编「维护中」这种假话——如实说「要授权」，并给一条真能走通的路。
    return adminGateConfigured()
      ? "历史报告需要授权访问：请用我们发给您的专属链接打开；如需开通查看权限，请联系我们。"
      : "历史报告需要授权访问：当前还没有为这个站点开通查看权限。如需查看，请联系我们。";
  }
  if (!adminGateConfigured()) {
    return audience === "admin"
      ? "历史列表默认关闭：在环境变量里设置 GEO_ADMIN_TOKEN=<长随机串> 后重启，再访问 /admin/login 登录。"
      : "运维接口默认关闭：未配置 GEO_ADMIN_TOKEN。";
  }
  return audience === "admin"
    ? "需要管理员凭据：先到 /admin 登录（口令 = GEO_ADMIN_TOKEN），或在地址后加 ?token=<该串>。"
    : "需要管理员凭据（x-admin-token / ?token= / 后台登录 cookie）。";
}
