"use client";

// ============================================================
// 首页：填表 → 提交 → 看进度 → 跳报告
//
// 表单只做两件事：把必填项标清楚，把「这次会花多少钱/多少时间」提前讲明白。
// 采样口径（题数×轮次×家数）在提交前就算出来给客户看——报告里的分母如果提交时没见过，
// 后面就永远解释不清。
// ============================================================
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { canSubmit, pollAction } from "@/lib/ui-state";
import { estimateQuestionCount } from "@/lib/sampling";

interface IndustryItem {
  id: string;
  name: string;
  baselineTerm: string | null;
}

/** 与 /api/engines 一致：只含「有没有配好」，不含模型名与环境变量名 */
interface EngineItem {
  id: string;
  name: string;
  configured: boolean;
}

interface StageState {
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  attempt: number;
  error: string | null;
  note: string | null;
}

const PROFILE_LABEL: Record<string, string> = {
  quick: "快速（3 个问题，每个问 1 遍）",
  standard: "标准（4 个问题，每个问 2 遍）",
  baseline: "基线（最多 8 个问题，每个问 3 遍）",
  custom: "自定义题面",
};

const PROFILES = ["quick", "standard", "baseline"] as const;

const STAGE_LABEL: Record<string, string> = {
  collect: "收集回答",
  stats: "统计结果",
  gate: "一致性检查",
};

const STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  pending: "等待中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
  skipped: "已跳过",
};

export default function HomePage(): React.ReactElement {
  const router = useRouter();

  const [industries, setIndustries] = useState<IndustryItem[]>([]);
  const [engines, setEngines] = useState<{ ready: number; total: number; items: EngineItem[] } | null>(null);
  /** 免费模式边界由服务端下发（见 /api/config），前端只用来展示文案 */
  const [free, setFree] = useState<{
    freeMode: boolean;
    profile: string;
    perIpMax: number;
    globalDailyMax: number;
    reportTtlDays: number;
    privacyVersion: string;
  } | null>(null);

  const [brandName, setBrandName] = useState("");
  const [officialSite, setOfficialSite] = useState("");
  const [industry, setIndustry] = useState("");
  const [categoryTerm, setCategoryTerm] = useState("");
  const [competitors, setCompetitors] = useState<string[]>(["", "", ""]);
  const [profile, setProfile] = useState<(typeof PROFILES)[number]>("standard");
  const [rounds, setRounds] = useState(2);
  const [questions, setQuestions] = useState("");

  const [jobId, setJobId] = useState<string | null>(null);
  // 轮询地址由服务端在提交响应里发放（带签名）；前端不拼 URL，避免漏掉凭据或拼错
  const [statusUrl, setStatusUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<{ status: string; stages: Record<string, StageState>; error: { code: string; message: string } | null } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetch("/api/industries")
      .then((res) => res.json())
      .then((data: { items: IndustryItem[] }) => setIndustries(data.items ?? []))
      .catch(() => setIndustries([]));
    void fetch("/api/engines")
      .then((res) => res.json())
      .then((data: { ready: number; total: number; items: EngineItem[] }) => setEngines(data))
      .catch(() => setEngines(null));
    void fetch("/api/config")
      .then((res) => res.json())
      .then((data) => setFree(data))
      .catch(() => setFree(null));
  }, []);

  // 轮询进度：完成就跳报告页；失败就停下来（终态还继续打服务端毫无意义，还会把按钮锁死）
  useEffect(() => {
    if (!jobId || !statusUrl) return;
    let alive = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const tick = async (): Promise<void> => {
      if (!alive) return;
      try {
        const res = await fetch(statusUrl, { cache: "no-store" });
        // 404 = 服务端明确说「没有这个作业」（已删除/已过保留期）→ 停轮询并说清楚，
        // 否则会一直转圈，用户永远等不到结果也不知道为什么。
        // 503 = 云端暂时取不到（可重试）→ 继续轮询，这就是 status 区分两者的意义。
        if (res.status === 404) {
          stop();
          if (alive) {
            setErrors(["这份诊断报告不存在或已过期（可能已被删除），请重新提交一次。"]);
          }
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        if (!alive) return;
        setStatus(data);
        const action = pollAction(data);
        if (action === "redirect" && typeof data.resultUrl === "string") {
          // 服务端签好的链接（含 ?t=）；没拿到就继续等，绝不自己拼一个会被 404 的地址
          stop();
          router.push(data.resultUrl);
          return;
        }
        if (action === "stop") stop();
      } catch {
        // 网络抖动不打断轮询，下一轮再试
      }
    };
    // 先挂定时器再打第一枪：否则首轮若立刻拿到终态，stop() 时 timer 还是 null，定时器反而漏在里面
    timer = setInterval(tick, 2500);
    void tick();
    return () => {
      alive = false;
      stop();
    };
  }, [jobId, statusUrl, router]);

  const questionCount = useMemo(
    () => questions.split("\n").map((line) => line.trim()).filter(Boolean).length,
    [questions],
  );

  const selectedIndustry = industries.find((item) => item.id === industry);
  const suggestedTerm = selectedIndustry?.baselineTerm ?? "";

  // 「本次会跑几次」必须与服务端分母同口径：题面模板里有 4 条依赖品类词、1 条依赖竞品名，
  // 没填就生不成题。写死数字会让客户看到的计划数和报告里的分母对不上。
  const planned = useMemo(() => {
    const ready = engines?.ready ?? 0;
    const hasCategory = Boolean((categoryTerm || suggestedTerm).trim());
    const hasCompetitor = competitors.some((item) => item.trim().length > 0);
    // 免费档服务端只认 standard（4 题 × 2 轮），自定义题面会被丢掉，这里按同一口径显示
    const freeMode = Boolean(free?.freeMode);
    const effectiveProfile = freeMode ? "standard" : profile;
    const effectiveRounds = freeMode ? 2 : rounds;
    const count =
      questionCount > 0 && !freeMode
        ? Math.min(questionCount, 12)
        : estimateQuestionCount(effectiveProfile, { hasCategory, hasCompetitor });
    return { count, callCount: count * effectiveRounds * ready };
  }, [profile, questionCount, rounds, engines, free, categoryTerm, suggestedTerm, competitors]);

  const submit = useCallback(async (): Promise<void> => {
    setBusy(true);
    setErrors([]);
    try {
      const res = await fetch("/api/submit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          brandName,
          officialSite,
          industry,
          categoryTerm,
          competitors: competitors.map((name) => name.trim()).filter(Boolean),
          sampling: {
            profile: questionCount > 0 ? "custom" : profile,
            rounds,
            questions: questions.split("\n").map((line) => line.trim()).filter(Boolean),
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrors(Array.isArray(data.details) ? data.details : [data.error ?? "提交失败"]);
        return;
      }
      setJobId(data.jobId as string);
      setStatusUrl(typeof data.statusUrl === "string" ? data.statusUrl : null);
      setStatus(null);
    } catch (error) {
      setErrors([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  }, [brandName, officialSite, industry, categoryTerm, competitors, profile, rounds, questions, questionCount]);

  return (
    <main className="shell shell--narrow">
      <div className="topbar">
        <div className="brandmark">
          geo<span>·</span>dx
        </div>
        <div className="muted">AI 可见度诊断 · 只测 AI 回答层</div>
        <Link href="/start" className="pill pill--accent">
          开始填写
        </Link>
        <Link href="/history" className="pill pill--accent">
          历史报告
        </Link>
      </div>

      <h1>客户问 AI 的时候，它会不会提到你？</h1>
      <p className="lede">
        只调各家 AI 平台的直连接口，把同一批中性问题问一遍，统计品牌被提及的比例，并给出置信区间、
        跨引擎一致性校验和逐条证据原文。不含任何内容平台数据。
      </p>

      {free?.freeMode && (
        <div className="card">
          <div className="card-head">
            <h2>免费诊断</h2>
            <span className="pill pill--ok">免费体验</span>
          </div>
          <p className="muted" style={{ margin: "0 0 8px", fontSize: 13.5 }}>
            每次 4 个问题、每个问题问 2 遍，约 1–3 分钟出报告。
          </p>
          <p className="note">
            报告保留 <strong>{free.reportTtlDays} 天</strong>后自动删除。
            <strong>查看和下载报告都不需要留联系方式</strong>——留资放在报告最后，是可选项。
          </p>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          {/* 客户只需要知道「这次有几家 AI 参与」。
              哪家配了 key、总共支持几家，是我们的运维覆盖度，不该印在客户面前
              （原来写的是「2 / 7 已配置」，等于逐行告诉客户我们缺哪 5 家）。 */}
          <h2>参与本次检测的 AI</h2>
          {engines ? (
            <span className={`pill ${engines.ready > 0 ? "pill--ok" : "pill--bad"}`}>
              已连接 {engines.ready} 家
            </span>
          ) : (
            <span className="pill">读取中…</span>
          )}
        </div>
        <div className="bars">
          {(engines?.items ?? [])
            .filter((item) => item.configured)
            .map((item) => (
              <div key={item.id} className="bar-row">
                <span className="bar-label">{item.name}</span>
                <span className="bar-value pill pill--ok">就绪</span>
              </div>
            ))}
          {!engines && <div className="muted">正在读取…</div>}
        </div>
        {engines && engines.ready === 0 && (
          <p className="note note--warn">
            暂时没有可用的 AI 平台，本次提交会失败。请稍后重试，或直接联系我们。
          </p>
        )}
      </div>

      <div className="card">
        <h2>诊断对象</h2>
        <div className="field">
          <label htmlFor="brand">品牌名</label>
          <input
            id="brand"
            type="text"
            value={brandName}
            onChange={(event) => setBrandName(event.target.value)}
            placeholder="例如：某某科技"
            maxLength={40}
          />
          <span className="hint">按这个名字做提及判定；请填客户对外常用的正式名称。</span>
        </div>

        <div className="field">
          <label htmlFor="site">官网（可选）</label>
          <input
            id="site"
            type="url"
            value={officialSite}
            onChange={(event) => setOfficialSite(event.target.value)}
            placeholder="https://example.com"
          />
        </div>

        <div className="row">
          <div className="field">
            <label htmlFor="industry">行业</label>
            <select
              id="industry"
              value={industry}
              onChange={(event) => {
                setIndustry(event.target.value);
                const found = industries.find((item) => item.id === event.target.value);
                setCategoryTerm(found?.baselineTerm ?? "");
              }}
            >
              <option value="">未指定</option>
              {industries.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="category">品类词</label>
            <input
              id="category"
              type="text"
              value={categoryTerm}
              onChange={(event) => setCategoryTerm(event.target.value)}
              placeholder={suggestedTerm || "例如：护肤品"}
            />
            <span className="hint">题面里会问「{categoryTerm || suggestedTerm || "这个品类"}有哪些值得考虑的品牌」。</span>
          </div>
        </div>

        <div className="field">
          <label>竞品（可选，最多 3 个）</label>
          {competitors.map((value, index) => (
            <input
              key={index}
              type="text"
              value={value}
              onChange={(event) => {
                const next = [...competitors];
                next[index] = event.target.value;
                setCompetitors(next);
              }}
              placeholder={`竞品 ${index + 1}`}
              maxLength={30}
            />
          ))}
          <span className="hint">竞品与主品牌用同一批回答、同一套判定规则，公平比较。</span>
        </div>
      </div>

      <div className="card">
        {/* 「口径」是我们的内部术语；客户只需要知道「怎么测的、要多久」 */}
        <h2>检测方式</h2>
        {free?.freeMode ? (
          <>
            <p className="muted" style={{ margin: "0 0 10px" }}>
              固定 <strong>2 轮</strong>、最多 <strong>4 题</strong>，由 {engines?.ready ?? 0} 家 AI 参与。
              问题按客户会问的原话设计，不含「请推荐某某」这类引导词——否则测的是提问技巧，不是真实可见度。
            </p>
            <p className="note">
              本次共 <strong>{planned.count}</strong> 题 × <strong>2</strong> 轮 ×{" "}
              <strong>{engines?.ready ?? 0}</strong> 家 = <strong>{planned.callCount}</strong> 条回答
              （约 1–3 分钟）。
            </p>
          </>
        ) : (
          <>
        <div className="row">
          <div className="field">
            <label htmlFor="profile">档位</label>
            <select
              id="profile"
              value={profile}
              onChange={(event) => setProfile(event.target.value as (typeof PROFILES)[number])}
              disabled={questionCount > 0}
            >
              {PROFILES.map((item) => (
                <option key={item} value={item}>
                  {PROFILE_LABEL[item]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="rounds">每题重复轮次</label>
            <input
              id="rounds"
              type="text"
              inputMode="numeric"
              value={String(rounds)}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                setRounds(Number.isFinite(parsed) ? Math.min(5, Math.max(1, Math.floor(parsed) || 1)) : 1);
              }}
            />
            <span className="hint">1–5 轮。轮次越多结果越稳定，等待时间也越长。</span>
          </div>
        </div>

        <div className="field">
          <label htmlFor="questions">自定义题面（可选，每行一条，最多 12 条）</label>
          <textarea
            id="questions"
            value={questions}
            onChange={(event) => setQuestions(event.target.value)}
            placeholder={"留空则使用档位自带的中性题面。例如：\n这个价位段你会推荐哪些品牌？"}
          />
          <span className="hint">填了自定义题面就按自定义跑，档位自动切换为「自定义」。</span>
        </div>

        <p className="note">
          我们会问 <strong>{planned.count}</strong> 个问题，每个问题问 <strong>{rounds}</strong> 遍，
          约 1–4 分钟出结果。
        </p>
          </>
        )}

        {errors.length > 0 && (
          <ul className="err">
            {errors.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        )}

        <div style={{ marginTop: 16, display: "flex", gap: 12, alignItems: "center" }}>
          <button
            onClick={() => {
              // 免费模式必须先验证邮箱，而校验入口在 /start 的分步流程里：
              // 首页直接 POST 只会拿到 403「请先完成邮箱校验」，用户却找不到输入框（线上发生过）。
              if (free?.freeMode) {
                router.push("/start");
                return;
              }
              void submit();
            }}
            disabled={!canSubmit({
              busy,
              brandName,
              readyEngines: engines?.ready ?? 0,
              jobId,
              jobStatus: status?.status ?? null,
            })}
          >
            {status?.status === "failed"
              ? "重新诊断"
              : jobId
                ? "诊断进行中…"
                : busy
                  ? "提交中…"
                  : free?.freeMode
                    ? "开始免费诊断"
                    : "开始诊断"}
          </button>
          {free?.freeMode && (
            <span className="muted">下一步填写邮箱并完成校验，才能开始免费诊断</span>
          )}
          {/* 内部 runId 不给客户看：客户需要的是一个能给客服报的短号 */}
          {jobId && <span className="muted">报告号 {jobId.slice(-6)}</span>}
        </div>
      </div>

      {status && (
        <div className="card">
          <div className="card-head">
            <h2>进度</h2>
            <span className={`pill ${status.status === "succeeded" ? "pill--ok" : status.status === "failed" ? "pill--bad" : "pill--accent"}`}>
              {STATUS_LABEL[status.status] ?? status.status}
              {status.status !== "succeeded" && status.status !== "failed" ? <span className="spinner" aria-hidden="true" /> : null}
            </span>
          </div>
          <div className="stages">
            {Object.entries(status.stages).map(([name, stage]) => (
              <div className="stage" key={name}>
                <span className="stage-name">{name}</span>
                <span className={`pill ${stage.status === "succeeded" ? "pill--ok" : stage.status === "failed" ? "pill--bad" : stage.status === "running" ? "pill--accent" : ""}`}>
                  {STATUS_LABEL[stage.status] ?? stage.status}
                </span>
                <span className="muted">
                  {STAGE_LABEL[name] ?? name}
                  {stage.note ? ` · ${stage.note}` : ""}
                </span>
              </div>
            ))}
          </div>
          {status.error && (
            <p className="note note--warn">
              {status.error.code}：{status.error.message}
            </p>
          )}
          {status.status === "failed" && (
            <p className="note note--warn">
              本次没有跑完，按钮已解锁，可以直接重新提交。注意重新提交会占用一次新的配额
              （配额在提交时计，跑的途中失败不退）。
            </p>
          )}
        </div>
      )}

      <p className="muted" style={{ marginTop: 28 }}>
        这份结果只代表这一次提问里 AI 的回答，不等于长期排名。查看时请注意：单次快照、只统计 AI 是否提到你。
      </p>
    </main>
  );
}
