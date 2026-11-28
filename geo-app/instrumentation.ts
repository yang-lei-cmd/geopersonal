// Next.js instrumentation：服务启动时（而不是首次 submit）执行一次
//
// 为什么需要：队列的「补捞 PG 未终态任务」原来挂在 app/api/submit/route.ts 的
// 模块顶层，只有用户提交过才会执行。容器被回收/换实例后没人提交，遗留任务
// 就永远停在 queued。放到 register() 里由运行时在启动阶段调用。
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    // 触发 lib/queue 的模块级副作用：注册默认 handler + 远端补捞 + 本地遗留清理
    await import("./lib/queue");
  } catch (err) {
    console.error("[instrumentation] 初始化队列失败:", err);
  }
}
