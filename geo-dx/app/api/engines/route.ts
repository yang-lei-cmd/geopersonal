// GET /api/engines —— 各家引擎「有没有配好」，供前端显示可用平台。
//
// 只回报 id/name/configured：模型名与环境变量名属于运维信息，
// 不该出现在面向客户的页面上（/admin 才是看这些的地方）。
import { NextResponse } from "next/server";
import { ENGINES, resolveEngine } from "@/lib/engines";

export const dynamic = "force-dynamic";

export function GET(): NextResponse {
  const items = ENGINES.map((meta) => {
    const resolved = resolveEngine(meta.id);
    return { id: resolved.id, name: resolved.name, configured: resolved.configured };
  });
  return NextResponse.json(
    {
      ready: items.filter((item) => item.configured).length,
      total: items.length,
      items,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}