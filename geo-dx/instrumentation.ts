// ============================================================
// 进程启动钩子（Next 15 的 instrumentation）
//
// 启动时做三件事：
//   0. 探测数据目录是不是持久的（lib/storage-probe.ts 的卷标记）。容器临时盘上
//      「服务一切正常」，直到下一次发版把盘换掉、报告与线索全没——这个故障不会
//      报错，所以必须在启动时留下可被告警的证据。
//   1. 把上一次进程留下的 queued/running 作业如实标成 failed(PROCESS_RESTART)。
//      队列是纯内存的（lib/queue.ts），重启后没人会再推进那些作业；不调谐的话
//      前端会永远转圈，用户以为「还在跑」。
//   2. 起一个保留期清扫定时器（lib/ttl.ts）。隐私说明承诺「报告 30 天 / 线索 90 天」，
//      之前只有「有人提交新诊断」才会顺手清一次——没人提交就永远不清，承诺等于没兑现。
//      定时器 unref，不会拖着进程不退出；启动时立刻补扫一次。
//
// 这里**不做**工件目录对账：对账要删目录，而它在库异常（刚被隔离成空）时
// 会把所有交付物当成孤儿删掉。对账留在 createJob 首次调用时做，那里有记录可依。
// ============================================================

export async function register(): Promise<void> {
  // 只在 nodejs 运行时、且不在构建阶段跑
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  // -1) 配置自检：这四个 env 缺失时服务**照样能启动**，只是功能坏一半。
  //     云托管不会因此重启，所以必须留下一条一眼能看到的 [boot] 日志——
  //     否则运维只能等客户投诉才知道。
  try {
    const { persistEnabled, persistMisconfigured } = await import("./lib/persist");
    const { reportSecretConfigured } = await import("./lib/report-token");
    const { configuredEngines } = await import("./lib/engines");
    const { FREE_MODE } = await import("./lib/config");

    if (!reportSecretConfigured()) {
      // 这条最要命：密钥落临时盘 → 换实例即换密钥 → 所有已发出的 ?t= 链接全 404，
      // 哪怕报告本身好好躺在云端 PG 里。
      console.error(
        "[boot] 配置错误：GEO_RESULT_SECRET 未设置。签名密钥将落在 data/result-secret（临时盘），" +
          "重新部署后**所有已发出的报告链接都会失效**。请把它固定到环境变量。",
      );
    }
    if (persistMisconfigured()) {
      console.error(
        "[boot] 配置错误：GEO_PERSIST_URL 与 GEO_PERSIST_TOKEN 只配了一个 → 云端兜底整体失效，" +
          "发版清库后报告与留资无法回源。",
      );
    } else if (!persistEnabled()) {
      console.error(
        "[boot] 提示：未配置云端兜底（GEO_PERSIST_URL / GEO_PERSIST_TOKEN）。" +
          "容器无持久卷时，重新部署会清空报告与留资（报告页会如实提示「重启后失效」）。",
      );
    }
    if (!process.env.GEO_ADMIN_TOKEN?.trim()) {
      console.error("[boot] 提示：未设置 GEO_ADMIN_TOKEN → 后台与历史页整体关闭（fail-safe，不是放行）。");
    }
    if (FREE_MODE && configuredEngines().length === 0) {
      console.error("[boot] 配置错误：免费模式下没有任何可用引擎（七家 AI key 全缺）→ 提交必然 503 NO_ENGINE。");
    }
  } catch (error) {
    console.error("[boot] 配置自检失败（服务继续启动）：", error);
  }

  // -0.5) 单实例保障：写实例租约文件并立刻扫一次同目录。
  //       本系统的内存队列/限流/签名密钥都假设只有一个进程；两实例不会报错，
  //       而是静默丢作业、额度翻倍、旧链接随机 404。必须让它至少能被看见。
  try {
    const { startInstanceGuard } = await import("./lib/instance-guard");
    const guard = startInstanceGuard();
    if (!guard.solo) {
      console.error(
        `[boot] 严重：同一 data 目录上还有 ${guard.others.length} 个存活实例（${guard.others.join(", ")}）。` +
          "内存队列/限流/签名密钥各一份：并发写盘会互相覆盖作业记录、全站额度翻倍、旧链接随机 404。请把副本数改回 1。",
      );
    }
  } catch (error) {
    console.error("[boot] 实例租约未启动（服务继续启动）：", error);
  }

  // 0) 先确认数据目录是不是持久的：临时盘上「一切正常」，直到下次发版把盘换掉。
  //    探测只做一次，结果留在内存里给 /api/health 用（见 lib/storage-probe.ts）。
  try {
    const { probeVolume, setVolumeState, describeVolume } = await import("./lib/storage-probe");
    const volume = probeVolume();
    setVolumeState(volume);
    if (volume.durable) {
      console.error(`[boot] 存储：${describeVolume(volume)}`);
    } else {
      // 用 error 级别：这是「发版即清库」，比一条 info 值得被看见
      console.error(`[boot] 存储警告：${describeVolume(volume)}${volume.error ? `（${volume.error}）` : ""}`);
    }
  } catch (error) {
    console.error("[boot] 持久化探测失败（服务继续启动）：", error);
  }

  try {
    const { recoverInterruptedJobs } = await import("./lib/store");
    const { recovered, scanned } = recoverInterruptedJobs();
    if (recovered.length > 0) {
      console.error(`[boot] 启动调谐：扫描 ${scanned} 个作业，${recovered.length} 个标为 failed(PROCESS_RESTART)`);
    }
  } catch (error) {
    // 调谐失败不能拦住服务启动：坏库比转圈更糟，但不启动比两者都糟
    console.error("[boot] 启动调谐失败（服务继续启动）：", error);
  }

  try {
    const { startTtlSweeper } = await import("./lib/ttl");
    startTtlSweeper();
  } catch (error) {
    // 清扫起不来只是「数据多留一会儿」，不影响诊断主链路
    console.error("[boot] 保留期清扫未启动（服务继续启动）：", error);
  }
}
