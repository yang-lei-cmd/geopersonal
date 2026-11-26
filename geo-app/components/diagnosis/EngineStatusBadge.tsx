import { ENGINES, EngineRunStatus } from "@/lib/types";

export interface EngineStatusBadgeProps {
  engine: string;
  /** 与 job.progress / result.engineStatus 的真实状态一致，不再前端硬编码「完成」 */
  status: EngineRunStatus;
  /** 可选补充说明，如「未提及品牌」「调用超时」 */
  note?: string;
}

const DOT: Record<EngineRunStatus, string> = {
  pending: "#94A3B8",
  running: "#3B82F6",
  ok: "#10B981",
  skipped: "#CBD5E1",
  error: "#EF4444",
};

const STATUS_TEXT: Record<EngineRunStatus, string> = {
  pending: "排队中",
  running: "扫描中",
  ok: "已调用",
  skipped: "未启用",
  error: "调用失败",
};

export default function EngineStatusBadge({
  engine,
  status,
  note,
}: EngineStatusBadgeProps) {
  const name = ENGINES.find((e) => e.id === engine)?.name ?? engine;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span
        className={`h-2.5 w-2.5 rounded-full ${status === "running" ? "animate-pulse" : ""}`}
        style={{ backgroundColor: DOT[status] }}
      />
      <span className="text-sm text-[#0F172A]">{name}</span>
      <span className="text-xs text-[#94A3B8]">{STATUS_TEXT[status]}</span>
      {note && <span className="text-xs text-[#94A3B8]">· {note}</span>}
    </div>
  );
}
