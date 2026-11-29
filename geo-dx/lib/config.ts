// ============================================================
// 免费诊断的产品边界（只在这个文件里改）
//
// 一旦对公网开放，最大的风险不是算错，是**被人当免费 AI 代理刷**：
// 一次 standard 诊断 = 4 题 × 2 轮 × N 家引擎，两家就是 16 次模型调用。
// 公开且不限流，几小时就能把这几个 key 的额度烧光，然后真正的客户拿到的是 429。
//
// 所以「谁来跑、跑多大、留多久」收成常量：
//   - 免费档固定 standard（4 题 × 2 轮 = A/B 各 4 条，正好能跑闸口；quick 凑不出 B 组）
//   - 每 IP 每小时 2 次：一个正常访客不会连做三次，刷子会
//   - 全局每天 30 次：兜底，防止换 IP 绕过
//   - 报告 30 天、留资 90 天：和 free-audit 的既有口径保持一致
//
// 关掉免费模式（GEO_FREE_MODE=0）后回到内部工具形态：不限流、允许任意档位。
// ============================================================

/** 是否处于对外免费模式（默认开；设 GEO_FREE_MODE=0 关闭） */
export const FREE_MODE = process.env.GEO_FREE_MODE !== "0";

/** 读一个正整数环境变量，非法值回退默认 */
function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** 免费档固定用 standard：4 题 × 2 轮，A/B 各 4 条，是闸口能工作的最小样本 */
export const FREE_PROFILE = "standard" as const;

/** 单 IP 限流窗口（额度可用 GEO_FREE_PER_IP_MAX 覆盖，部署时按实际流量调） */
export const PER_IP = { windowMs: 60 * 60 * 1000, max: intEnv("GEO_FREE_PER_IP_MAX", 2) } as const;

/** 全局每日上限（兜底，防止换 IP 绕过） */
export const GLOBAL_DAILY = { windowMs: 24 * 60 * 60 * 1000, max: intEnv("GEO_FREE_GLOBAL_DAILY_MAX", 30) } as const;

/** 留资限流：每 IP 每小时 5 次（比诊断宽松，它不花模型钱） */
export const LEAD_PER_IP = { windowMs: 60 * 60 * 1000, max: 5 } as const;

/**
 * 后台登录的**全站**限额（与单 IP 那层并存）。
 *
 * 为什么必须有一条不含 IP 的额度：单 IP 桶依赖 clientIp，而 clientIp 在平台不注入
 * x-real-ip 时可被 X-Forwarded-For 伪造 —— 换个头就换一个桶，等于没有限流。
 * 口令爆破是对**整个后台**的尝试，所以额度也该按全站算。
 * 60 次/15 分钟：真人输错几次绰绰有余，暴力尝试会被直接掐断。
 */
export const ADMIN_LOGIN_GLOBAL = {
  windowMs: 15 * 60 * 1000,
  max: intEnv("GEO_ADMIN_LOGIN_GLOBAL_MAX", 60),
} as const;

/** 报告保留天数 */
export const REPORT_TTL_DAYS = intEnv("GEO_REPORT_TTL_DAYS", 30);

/** 留资保留天数 */
export const LEAD_TTL_DAYS = 90;

/**
 * 隐私说明版本：改了隐私措辞必须改这个号，报告页与隐私政策页会显示。
 * 2026-11-29.v1：首次落地隐私政策正文（收集项/用途/共享/保留期与删除方式/权利）。
 */
export const PRIVACY_VERSION = "2026-11-29.v1";

/**
 * 对外合规信息（个人信息保护法第 17 条 / 网络安全法第 21、48 条）。
 *
 * 为什么要做成环境变量而不是写死：运营主体全称、ICP 备案号会随主体变更，
 * 写死在代码里就会"换主体忘了改页面"。这里集中一处，部署时用环境变量覆盖；
 * **没配置时页面会明确显示"待公示"，而不是静默留空或写假信息**——
 * 静默留空等于对外页面上没有主体信息，那正是要避免的合规缺口。
 */
export const OPERATOR_NAME = (process.env.GEO_OPERATOR_NAME ?? "").trim();
export const OPERATOR_ICP = (process.env.GEO_OPERATOR_ICP ?? "").trim();
export const OPERATOR_CONTACT_EMAIL = (process.env.GEO_OPERATOR_CONTACT_EMAIL ?? "").trim();
export const OPERATOR_CONTACT_PHONE = (process.env.GEO_OPERATOR_CONTACT_PHONE ?? "").trim();
/** 对外品牌名（页脚与隐私政策里显示的服务名） */
export const PUBLIC_BRAND_NAME = (process.env.GEO_PUBLIC_BRAND_NAME ?? "geo·dx AI 可见度诊断").trim();
