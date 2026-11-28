// 内置行业表（离线，不出网）
import { NextResponse } from "next/server";
import { BUILTIN_INDUSTRIES } from "@/lib/industries";

export const dynamic = "force-static";

export function GET(): NextResponse {
  return NextResponse.json({
    ready: true,
    source: "builtin",
    items: BUILTIN_INDUSTRIES.map((item) => ({
      id: item.id,
      name: item.name,
      baselineTerm: item.categoryTerm,
    })),
  });
}
