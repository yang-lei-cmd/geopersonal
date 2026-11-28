// GET /api/engines —— 返回「当前实际启用了哪些引擎」
//
// 为什么需要它：首页原本硬编码「豆包 / Kimi / DeepSeek 三个引擎」，
// 但引擎是否真能跑取决于服务端有没有配对应 key（缺 key 的引擎在报告里会被标成
// 「未启用」）。宣传文案必须跟着实际配置走，否则等于向客户承诺了没跑的东西。
//
// 判定口径与 lib/geo-scanner.ts 的 resolveEngineCreds 保持一致：
//   1) GEO_ENGINE_CONFIG={"deepseek":{"key":"..."}, ...}
//   2) 单引擎扁平变量 <ID>_API_KEY
//   3) 旧格式 GEO_API_KEYS={"deepseek":"sk-..."}
// 这里只回报「是否配了 key」，不回报 key 本身。
import { NextResponse } from "next/server";
import { ENGINES, type EngineId } from "@/lib/types";

export const dynamic = "force-dynamic";

function parseJsonObject<T>(raw: string | undefined): Record<string, T> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed as Record<string, T>;
  } catch {
    // 配置畸形时按「没有该来源」处理，不影响其余引擎的判断
  }
  return {};
}

export async function GET() {
  const structured = parseJsonObject<{ key?: string }>(process.env.GEO_ENGINE_CONFIG);
  const legacy = parseJsonObject<string>(process.env.GEO_API_KEYS);

  const engines = ENGINES.map((e) => {
    const id = e.id as EngineId;
    const key =
      structured[id]?.key?.trim() ||
      process.env[`${id.toUpperCase()}_API_KEY`]?.trim() ||
      legacy[id]?.trim() ||
      "";
    return { id, name: e.name, enabled: key.length > 0 };
  });

  const enabled = engines.filter((e) => e.enabled);
  const disabled = engines.filter((e) => !e.enabled);

  return NextResponse.json({
    engines,
    totalCount: engines.length,
    enabledCount: enabled.length,
    enabledNames: enabled.map((e) => e.name),
    disabledNames: disabled.map((e) => e.name),
  });
}
