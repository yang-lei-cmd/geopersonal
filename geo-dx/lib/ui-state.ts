// ============================================================
// 首页的状态机判断（纯函数）
//
// 为什么单独抽出来：轮询该不该停、按钮该不该可用，是两个最容易写错、
// 又最难用眼睛看出来的判断——写错了就表现为「一直转圈」和「按钮永远灰着」，
// 用户只会觉得页面卡死。抽成纯函数才能用断言把它钉住。
// ============================================================

/** 轮询的下一步动作 */
export type PollAction = "wait" | "stop" | "redirect";

/**
 * 根据 /api/status 的返回决定轮询怎么走。
 *
 * - 成功且拿到签名链接 → redirect（前端绝不自己拼 URL，拼出来的会 404）
 * - 失败 → stop（终态还继续打，只会让服务端陪跑，并且把提交按钮永久锁死）
 * - 其它一律 wait（未知状态宁可等，也不要误判失败打断用户）
 */
export function pollAction(data: { status?: unknown; resultUrl?: unknown }): PollAction {
  if (data.status === "failed") return "stop";
  if (data.status === "succeeded" && typeof data.resultUrl === "string" && data.resultUrl.length > 0) {
    return "redirect";
  }
  return "wait";
}

/**
 * 提交按钮是否可用。
 *
 * 关键一条：作业失败后必须能重新提交。失败是终态，不是「进行中」——
 * 把 jobId 非空当成进行中，用户就再也点不动了。
 */
export function canSubmit(input: {
  busy: boolean;
  brandName: string;
  readyEngines: number;
  jobId: string | null;
  jobStatus: string | null;
}): boolean {
  if (input.busy) return false;
  if (input.brandName.trim().length === 0) return false;
  if (input.readyEngines === 0) return false;
  if (input.jobId !== null && input.jobStatus !== "failed") return false;
  return true;
}
