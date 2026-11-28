"use client";

import { useEffect, useRef, useState } from "react";
import Card from "@/components/ui/Card";
import Input from "@/components/ui/Input";
import Select from "@/components/ui/Select";
import Button from "@/components/ui/Button";
import EngineStatusBadge from "@/components/diagnosis/EngineStatusBadge";
import { ENGINES, EngineProgress } from "@/lib/types";

type Phase = "form" | "scanning" | "done" | "failed" | "stopped";

/** 轮询上限：超过这个时间就停止自助等待，避免用户盯着一个死页面 */
const POLL_MAX_MS = 3 * 60 * 1000;
/** 深度诊断默认抽样题数（与 GEO_DEEP_SAMPLE_MAX 默认值一致，仅用于提示文案） */
const DEEP_SAMPLE_HINT = 10;

interface IndustryOption {
  id: string;
  name: string;
  baselineTerm: string | null;
}

export default function Home() {
  const [brandName, setBrandName] = useState("");
  const [officialSite, setOfficialSite] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");

  // 行业：决定「平台内密度」用的基线词，默认 auto = 按品牌名关键词自动识别
  const [industry, setIndustry] = useState("auto");
  const [industries, setIndustries] = useState<IndustryOption[]>([
    { id: "auto", name: "自动识别（按品牌名）", baselineTerm: null },
  ]);
  const [industriesFromProxy, setIndustriesFromProxy] = useState(true);
  // 实际启用的引擎（由 /api/engines 按服务端是否配了 key 判定）；文案据此渲染
  const [engineInfo, setEngineInfo] = useState<{
    enabledNames: string[];
    disabledNames: string[];
    totalCount: number;
  } | null>(null);

  // 竞品：留空则不查竞品；深度诊断：默认关，开启后会多花时间与模型额度
  const [competitorsText, setCompetitorsText] = useState("");
  const [deepAnalysis, setDeepAnalysis] = useState(false);

  const [phase, setPhase] = useState<Phase>("form");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [jobId, setJobId] = useState("");
  const [progress, setProgress] = useState<EngineProgress[]>([]);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const startedAtRef = useRef<number>(0);

  const stopPolling = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  };

  useEffect(() => () => stopPolling(), []);

  // 行业表来自代理的 industries.json（经 /api/industries 转发）；失败就用兜底列表
  useEffect(() => {
    let cancelled = false;
    fetch("/api/industries", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data: { defaultIndustry?: string; industries?: IndustryOption[]; source?: string }) => {
        if (cancelled || !Array.isArray(data.industries) || data.industries.length === 0) return;
        setIndustries(data.industries);
        setIndustriesFromProxy(data.source === "proxy");
        if (data.defaultIndustry) setIndustry(data.defaultIndustry);
      })
      .catch(() => {
        if (!cancelled) setIndustriesFromProxy(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 哪些引擎真的能跑，取决于服务端配了哪些 key；拿不到就退回中性文案，不硬写引擎名
  useEffect(() => {
    let cancelled = false;
    fetch("/api/engines", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data: { enabledNames?: unknown; disabledNames?: unknown; totalCount?: unknown }) => {
        if (cancelled) return;
        const asNames = (v: unknown): string[] =>
          Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
        setEngineInfo({
          enabledNames: asNames(data.enabledNames),
          disabledNames: asNames(data.disabledNames),
          totalCount: typeof data.totalCount === "number" ? data.totalCount : 0,
        });
      })
      .catch(() => {
        // 静默失败：文案落到中性兜底，不影响提交
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /** 递归 setTimeout（不用 setInterval）：上一次请求结束后才排下一次，避免请求堆叠 */
  function poll(id: string) {
    stopPolling();
    startedAtRef.current = Date.now();

    const tick = async () => {
      if (Date.now() - startedAtRef.current > POLL_MAX_MS) {
        stopPolling();
        setPhase("stopped");
        return;
      }
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const res = await fetch(`/api/status/${id}`, {
          signal: ctrl.signal,
          cache: "no-store",
        });
        if (!res.ok) {
          // 404 等确定性失败：立即停，不要无限轮询
          stopPolling();
          setErrorMsg(
            res.status === 404
              ? "任务已失效，请重新提交。"
              : "状态查询失败，请稍后重试。"
          );
          setPhase("failed");
          return;
        }
        const data = (await res.json()) as {
          status: string;
          progress?: EngineProgress[];
          error?: string;
          done?: boolean;
          resultUrl?: string | null;
        };
        if (data.progress) setProgress(data.progress);
        if (data.done) {
          stopPolling();
          if (data.status === "failed") {
            setErrorMsg(data.error ?? "本次扫描失败，请重新提交。");
            setPhase("failed");
          } else {
            setPhase("done");
          }
          return;
        }
      } catch (err) {
        // 主动 abort 不算错误
        if (err instanceof DOMException && err.name === "AbortError") return;
        // 单次网络抖动继续轮询，不中断整轮
      }
      timerRef.current = setTimeout(tick, 1500);
    };

    tick();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg("");
    // 竞品：顿号/逗号/斜杠/空白都当分隔符，去重后最多 3 个
    const competitorList = competitorsText
      .split(/[、,，/;；\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const uniqueCompetitors = Array.from(new Set(competitorList));
    if (uniqueCompetitors.length > 3) {
      setErrorMsg("竞品最多只能填 3 个");
      return;
    }
    const bad = uniqueCompetitors.find((c) => c.length < 2 || c.length > 50);
    if (bad) {
      setErrorMsg(`竞品名「${bad}」长度需在 2–50 字符之间`);
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brandName,
          officialSite,
          phone,
          email: email || undefined,
          industry,
          competitors: uniqueCompetitors.length > 0 ? uniqueCompetitors : undefined,
          deepAnalysis: deepAnalysis || undefined,
        }),
      });
      const data = (await res.json()) as { jobId?: string; error?: string };
      if (!res.ok) {
        setErrorMsg(data.error ?? "提交失败，请稍后重试");
        return;
      }
      if (typeof data.jobId !== "string" || !/^[a-f0-9]{16}$/.test(data.jobId)) {
        setErrorMsg("服务未返回有效任务号，请稍后重试");
        return;
      }
      setJobId(data.jobId);
      setProgress(
        ENGINES.map((e) => ({ engine: e.id, status: "pending" as const }))
      );
      setPhase("scanning");
      if (data.jobId) poll(data.jobId);
    } catch {
      setErrorMsg("网络错误，请重试");
    } finally {
      setSubmitting(false);
    }
  }

  function restart() {
    stopPolling();
    setPhase("form");
    setJobId("");
    setProgress([]);
    setErrorMsg("");
  }

  const brand = brandName || "该品牌";

  // 文案口径：还没拿到 / 一个 key 都没配时，不点名任何具体引擎。
  // 用「主流 AI 引擎」而不是「已配置的 AI 引擎」——后者在 SSR 首屏（爬虫、截图存档、
  // hydration 前的肉眼）会像一句没填完的占位文案。
  const enabledEngineText =
    engineInfo && engineInfo.enabledNames.length > 0
      ? engineInfo.enabledNames.join(" / ")
      : "主流 AI 引擎";
  const enabledEngineCount = engineInfo ? engineInfo.enabledNames.length : null;

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-8 px-4 py-10">
      {/* 主区 */}
      <section className="flex flex-col gap-3">
        <h1 className="text-3xl font-bold text-[#0F172A]">
          生成本次品牌 AI 回答观察报告
        </h1>
        <p className="text-sm text-[#475569]">
          提交品牌信息，我们会用 {enabledEngineText} 实时提问
          {enabledEngineCount !== null ? `（当前启用 ${enabledEngineCount} 个引擎）` : ""}，
          记录每个引擎的原始回答，统计品牌是否被提及，并给出各平台的品牌内容量分布。
          每个引擎的成败都会如实标注，不会用推断值补齐。
        </p>
      </section>

      {/* 表单 / 扫描 / 完成 */}
      {phase === "form" && (
        <Card title="免费诊断">
          <form onSubmit={submit} className="flex flex-col gap-3">
            <Input
              label="品牌名 *"
              placeholder="例如：某科技"
              value={brandName}
              onChange={(e) => setBrandName(e.target.value)}
              required
              minLength={2}
              maxLength={50}
            />
            <Input
              label="官网（选填）"
              placeholder="https://example.com"
              value={officialSite}
              onChange={(e) => setOfficialSite(e.target.value)}
            />
            <Select
              label="所属行业"
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              options={industries.map((it) => ({ value: it.id, label: it.name }))}
              hint={
                industriesFromProxy
                  ? "用来做「平台内密度」对比：品牌内容量 ÷ 该行业基线词在同平台的内容量。选自动识别时按品牌名匹配。"
                  : "行业表暂时取不到（来源服务未启动），已用内置列表；占比可能退回 log1p 口径。"
              }
            />
            <Input
              label="竞品（选填）"
              placeholder="最多 3 个，用顿号或逗号分隔，例如：吉利汽车、小鹏汽车"
              value={competitorsText}
              onChange={(e) => setCompetitorsText(e.target.value)}
              maxLength={160}
              hint="填了才会逐个查询竞品的来源分布，与主品牌同口径对比；没填就不显示竞品卡片。"
            />
            <label className="flex items-start gap-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-sm text-[#334155]">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-[#2563EB]"
                checked={deepAnalysis}
                onChange={(e) => setDeepAnalysis(e.target.checked)}
              />
              <span>
                深度诊断：意图覆盖矩阵（5×7）+ 语义对齐度
                <span className="mt-1 block text-xs text-[#64748B]">
                  用一组不含品牌名的品类问题逐题提问，并按题判定「回答是否切题」。
                  会多花约 2 分钟与 20 次左右模型调用额度（抽样 {DEEP_SAMPLE_HINT} 题，可配）；
                  未抽到或调用失败的格子会标成「未测」，不补估算值。
                </span>
              </span>
            </label>
            <Input
              label="手机号 *"
              placeholder="11 位手机号"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              pattern="\d{11}"
              maxLength={11}
            />
            <Input
              label="邮箱（选填）"
              type="email"
              placeholder="name@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            {errorMsg && (
              <span role="alert" className="text-xs text-[#DC2626]">{errorMsg}</span>
            )}
            <Button type="submit" variant="primary" loading={submitting}>
              开始免费诊断
            </Button>
            <span className="text-xs text-[#94A3B8]">
              手机号用于本次诊断服务联系；保存在本机任务文件中。品牌名、行业及官网域名会发送给所选 AI 引擎查询，官网查询参数会被移除。提交即同意本次服务联系，不用于自动订阅营销。同一网络环境每小时最多提交 5 次。
            </span>
          </form>
        </Card>
      )}

      {phase === "scanning" && (
        <Card title="扫描进行中">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-[#475569]">
              「{brand}」的引擎扫描正在进行，请保持页面打开。
            </p>
            {progress.map((p) => (
              <EngineStatusBadge key={p.engine} engine={p.engine} status={p.status} />
            ))}
            <Button
              variant="ghost"
              onClick={() => {
                stopPolling();
                setPhase("stopped");
              }}
            >
              停止等待
            </Button>
          </div>
        </Card>
      )}

      {phase === "done" && (
        <Card title="扫描完成">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-[#475569]">
              「{brand}」的 AI 可见度基线已生成。
            </p>
            <Button
              variant="primary"
              onClick={() => (window.location.href = `/result/${jobId}`)}
            >
              查看完整报告
            </Button>
          </div>
        </Card>
      )}

      {phase === "failed" && (
        <Card title="扫描未完成">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-[#EF4444]">
              {errorMsg || "本次扫描失败，请重新提交。"}
            </p>
            <Button variant="primary" onClick={restart}>
              重新填写
            </Button>
          </div>
        </Card>
      )}

      {phase === "stopped" && (
        <Card title="已停止等待">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-[#475569]">
              已停止刷新页面。任务可能仍在后台运行，凭任务号可稍后查看：
              <span className="ml-1 font-mono text-[#0F172A]">{jobId}</span>
            </p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => {
                  setPhase("scanning");
                  if (jobId) poll(jobId);
                }}
              >
                继续等待
              </Button>
              <Button variant="ghost" onClick={restart}>
                重新填写
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* 三个卖点（与实现一致：实际启用的引擎、如实标注、证据留存） */}
      <section id="service" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card>
          <div className="flex flex-col gap-1">
            <div className="text-lg font-semibold text-[#0F172A]">
              {enabledEngineCount !== null
                ? `${enabledEngineCount} 引擎实时提问`
                : "多引擎实时提问"}
            </div>
            <div className="text-xs text-[#475569]">
              {enabledEngineText} 逐个真实调用，失败即标注失败，不用模拟值冒充。
              {engineInfo && engineInfo.disabledNames.length > 0
                ? ` 另有 ${engineInfo.disabledNames.join(" / ")} 暂未接入，报告中如实标为「未启用」。`
                : ""}
            </div>
          </div>
        </Card>
        <Card>
          <div className="flex flex-col gap-1">
            <div className="text-lg font-semibold text-[#0F172A]">
              提及率口径透明
            </div>
            <div className="text-xs text-[#475569]">
              展示命中数 / 有效回答数、启用数与技术失败数；单轮品牌提示只代表本次观察，不代表稳定 GEO 基线或推荐率。
            </div>
          </div>
        </Card>
        <Card>
          <div className="flex flex-col gap-1">
            <div className="text-lg font-semibold text-[#0F172A]">
              原始回答可复核
            </div>
            <div className="text-xs text-[#475569]">
              每个引擎的提问与完整回答原样存档，可自行核对结论。
            </div>
          </div>
        </Card>
      </section>
    </main>
  );
}
