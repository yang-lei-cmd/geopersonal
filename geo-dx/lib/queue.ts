// ============================================================
// 进程内串行队列
//
// 一次诊断是几十次串行的 AI 调用，本来就慢（1–3 分钟）。允许并发提交的唯一后果是
// 两条诊断互相抢上游配额、一起撞 429，最后两份报告都不完整。
// 所以这里就是一条队列：**一次只跑一个作业**，其余排队，排队时 status=queued 且前端能看到位次。
//
// 代价（写进文档）：进程重启丢队列。作业本身已落盘为 queued，重启后不会自动续跑，
// 但状态是诚实的——不会出现「显示 running 其实早没了」。
// ============================================================
type Task = () => Promise<void>;

const waiting: { id: string; task: Task }[] = [];
let running: string | null = null;
let draining = false;

function dequeuePosition(id: string): number {
  const index = waiting.findIndex((item) => item.id === id);
  return index < 0 ? 0 : index + 1;
}

async function drain(): Promise<void> {
  // 并发调用会直接返回；但「收尾瞬间又入队」必须补一次，否则任务会永远躺在队列里
  if (draining) return;
  draining = true;
  try {
    for (;;) {
      const next = waiting.shift();
      if (!next) break;
      running = next.id;
      try {
        await next.task();
      } catch (error) {
        console.error(`[queue] 作业 ${next.id} 执行失败：`, error);
      } finally {
        running = null;
      }
    }
  } finally {
    draining = false;
    // 临界区检查：draining 置 false 之前入队的任务，上面的 for 可能已经退出了
    if (waiting.length > 0) void drain();
  }
}

/** 入队；返回入队时的排队位次（1 = 下一个跑） */
export function enqueue(id: string, task: Task): number {
  waiting.push({ id, task });
  const position = dequeuePosition(id);
  void drain();
  return position;
}

export function queueState(): { running: string | null; waiting: string[] } {
  return { running, waiting: waiting.map((item) => item.id) };
}
