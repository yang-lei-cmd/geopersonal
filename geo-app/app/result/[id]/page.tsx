"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Card from "@/components/ui/Card";
import Button from "@/components/ui/Button";
import Badge from "@/components/ui/Badge";
import Skeleton from "@/components/ui/Skeleton";
import MentionGauge from "@/components/diagnosis/MentionGauge";
import EngineStatusBadge from "@/components/diagnosis/EngineStatusBadge";
import RankingTable from "@/components/diagnosis/RankingTable";
import SourceDistribution from "@/components/diagnosis/SourceDistribution";
import CitationDomains from "@/components/diagnosis/CitationDomains";
import CompetitorMentions from "@/components/diagnosis/CompetitorMentions";
import EvidenceCarousel from "@/components/diagnosis/EvidenceCarousel";
import EvidenceNarrative from "@/components/diagnosis/EvidenceNarrative";
import {
  DiagnosisResult,
  ENGINES,
  EngineProgress,
  INTENT_DIMS,
  SCENE_DIMS,
  SourceData,
  CompetitorData,
} from "@/lib/types";

/** /api/result/[id] 的白名单 DTO（手机号已脱敏） */
interface ResultResponse {
  id: string;
  status: string;
  request: { brandName: string; officialSite: string; phone: string };
  progress?: EngineProgress[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  result: DiagnosisResult;
}

export default function ResultPage() {
  const params = useParams();
  const id = String(params.id);

  const [data, setData] = useState<ResultResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!id) return;
      setLoading(true);
      setError("");
      try {
        const res = await fetch(`/api/result/${id}`, { cache: "no-store" });
        if (!res.ok) {
          if (cancelled) return;
          setError(
            res.status === 404
              ? "报告不存在，或本次扫描尚未成功完成。"
              : "报告读取失败，请稍后重试。"
          );
          return;
        }
        const json = (await res.json()) as ResultResponse;
        if (!json?.result || !json.request || !Array.isArray(json.result.evidence)) {
          if (!cancelled) setError("报告格式异常，请稍后重试");
          return;
        }
        json.result.warnings = Array.isArray(json.result.warnings) ? json.result.warnings : [];
        json.result.sourceDistribution = Array.isArray(json.result.sourceDistribution) ? json.result.sourceDistribution : [];
        json.result.citationDomains = Array.isArray(json.result.citationDomains) ? json.result.citationDomains : [];
        json.result.competitorMentions = Array.isArray(json.result.competitorMentions) ? json.result.competitorMentions : [];
        if (!cancelled) setData(json);
      } catch {
        if (!cancelled) setError("加载失败，请检查网络后重试。");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loading) {
    return (
      <main className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-10">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
        <div className="text-sm text-[#94A3B8]">正在加载诊断报告…</div>
      </main>
    );
  }

  if (error || !data || !data.result) {
    return (
      <main className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-10">
        <p className="text-sm text-[#475569]">{error || "未找到报告"}</p>
        <Button variant="ghost" onClick={() => (window.location.href = "/")}>
          返回首页
        </Button>
      </main>
    );
  }

  const r = data.result;
  const scannedAt = new Date(
    data.completedAt ?? data.updatedAt
  ).toLocaleString("zh-CN");

  const hasCompetitors = (r.competitors?.length ?? 0) > 0;
  const hasSourceRows = (r.sourceDistribution?.length ?? 0) > 0;
  // 竞品对比现在走 AI 口径（同批问题里回答提到谁）；内容平台口径只在红狐显式开启时才有数据
  const hasCompetitorMentions = (r.competitorMentions?.length ?? 0) > 1;
  const hasMatrix = r.intentCoverage !== null && r.intentCoverage !== undefined;

  // 意图覆盖矩阵：值只有 1（出现品牌文本）/ 0（未出现），null = 本次未测
  function coverageCell(v: 0 | 1) {
    return v === 1
      ? { backgroundColor: "rgba(37, 99, 235, 0.88)", color: "#fff" }
      : { backgroundColor: "#F1F5F9", color: "#475569" };
  }

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-8">
      {/* 顶部品牌 + 扫描时间 */}
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-[#0F172A]">
            「{data.request.brandName}」AI 回答观察报告
          </h1>
          <p className="text-xs text-[#94A3B8]">
            扫描完成时间：{scannedAt}
            {data.request.officialSite
              ? ` · 官网 ${data.request.officialSite}`
              : ""}
          </p>
        </div>
        <Badge tone={r.mode === "live" ? "brand" : "warning"}>
          {r.mode === "live" ? "实时扫描" : "演示数据"}
        </Badge>
      </div>

      {r.mode === "mock" && <div role="alert" className="border-l-4 border-[#D97706] bg-[#FFFBEB] p-3 text-sm text-[#92400E]">本报告全部为合成演示，不是实际模型回答，不得用于 GEO 验收。</div>}
      {r.mode === "live" && (
        <p className="text-sm text-[#475569]">
          {r.stats
            ? "本报告给出重复采样下的品牌文本命中率与 95% 区间；真实推荐位次、官网引用、引用支持率、主体消歧和事实准确率均未测量。"
            : "本报告只记录单轮品牌提示下的观察。真实推荐位次、官网引用、引用支持率、主体消歧和事实准确率均未测量。"}
        </p>
      )}

      {/* 证据解读：把这一轮回答翻成人话，含推断段落单独标注 */}
      <Card title="证据解读">
        <EvidenceNarrative result={r} brandName={data.request.brandName} />
      </Card>

      {/* 本次口径与降级说明 */}
      {(r.warnings?.length ?? 0) > 0 && (
        <div className="border-l-4 border-[#F59E0B] bg-[#FFFBEB] p-3">
          <div className="text-xs font-medium text-[#92400E]">
            本次扫描的口径与异常
          </div>
          <ul className="mt-1 list-disc pl-5 text-xs text-[#92400E]">
            {r.warnings.map((w, i) => (
              <li key={`${w}-${i}`}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {/* 左列：仪表盘 + 引擎状态 + 下一步 */}
        <div className="flex flex-col gap-6">
          <Card title="本轮品牌文本命中观察值">
            <MentionGauge value={r.mentionRate} sample={r.sample} />
          </Card>

          {/* SOP 第 3–5 步：重复采样口径与一致性核对（single 档不产出，整卡隐藏） */}
          {(r.stats || r.gate) && (
            <Card title="采样口径与一致性核对">
              <div className="flex flex-col gap-3">
                {r.stats && (
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="text-2xl font-bold text-[#0F172A]">
                      {r.stats.mentionRate.p === null
                        ? "未测"
                        : `${Math.round(r.stats.mentionRate.p * 100)}%`}
                    </span>
                    {r.stats.mentionRate.ci95 && (
                      <span className="text-xs text-[#475569]">
                        95% 区间 {Math.round(r.stats.mentionRate.ci95[0] * 100)}%–{Math.round(r.stats.mentionRate.ci95[1] * 100)}%
                      </span>
                    )}
                    <span className="text-xs text-[#94A3B8]">
                      有效回答 {r.stats.mentionRate.n} 次
                      {r.sample?.failed ? ` · 技术失败 ${r.sample.failed} 次` : ""}
                      {r.sample?.skipped ? ` · 跳过 ${r.sample.skipped} 次` : ""}
                    </span>
                  </div>
                )}

                {r.stats && (
                  <p className="text-xs text-[#475569]">
                    参与链路：{r.stats.chains.length > 0 ? r.stats.chains.join(" / ") : "无"}
                    {" · "}
                    引用域名相似度（Jaccard）：
                    {r.stats.jaccard === null ? "未测（单链路或两侧都没有引用域名）" : r.stats.jaccard.toFixed(2)}
                  </p>
                )}

                {r.gate && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      tone={
                        r.gate.status === "passed"
                          ? "positive"
                          : r.gate.status === "rejected"
                            ? "negative"
                            : "neutral"
                      }
                    >
                      {r.gate.status === "passed"
                        ? "一致性核对通过"
                        : r.gate.status === "rejected"
                          ? "一致性核对未通过"
                          : "一致性核对未做"}
                    </Badge>
                    <span className="text-xs text-[#475569]">{r.gate.reason}</span>
                  </div>
                )}

                <p className="text-xs text-[#94A3B8]">
                  判定口径下方数字只统计「有效回答」：技术失败与空回答不进分母，也不补估算。
                  一致性核对要求两条链路引用域名高度重合（Jaccard ≥ {(r.gate?.thresholds.minJaccard ?? 0.6).toFixed(2)}）
                  且提及率差不超过 {Math.round((r.gate?.thresholds.maxDelta ?? 0.15) * 100)} 个百分点；
                  未做核对标「未做」，与「通过」区分。
                </p>
              </div>
            </Card>
          )}

          <Card title="引擎状态">
            <div className="flex flex-col gap-2">
              {ENGINES.map((e) => {
                const status = r.engineStatus?.[e.id] ?? "skipped";
                const cited = r.mentionRateByEngine?.[e.id];
                const note =
                  status === "ok"
                    ? cited
                      ? "已提及品牌"
                      : "未提及品牌"
                    : undefined;
                return (
                  <EngineStatusBadge
                    key={e.id}
                    engine={e.id}
                    status={status}
                    note={note}
                  />
                );
              })}
            </div>
          </Card>

          <Card title="下一步">
            <div className="flex flex-col gap-2">
              <p className="text-sm text-[#475569]">
                本页为免费基线报告。如需要包含竞品对比、多轮提问与逐条来源追溯的深度诊断，
                我们会用你提交诊断时填写的手机号与你联系。
              </p>
              <p className="text-xs text-[#94A3B8]">
                提交时登记的联系方式：{data.request.phone}
              </p>
              <Button variant="ghost" onClick={() => (window.location.href = "/")}>
                再诊断一个品牌
              </Button>
            </div>
          </Card>
        </div>

        {/* 右列：表格 */}
        <div className="flex flex-col gap-6">
          <Card title="文本出现与真实推荐位次">
            <RankingTable result={r} />
          </Card>

          {/* AI 口径：同一批问题里 AI 回答提到了谁（主品牌在首位） */}
          {hasCompetitorMentions && (
            <Card title="问答对比：AI 回答提到了谁（主品牌 vs 竞品）">
              <CompetitorMentions rows={r.competitorMentions ?? []} />
            </Card>
          )}

          {/* AI 口径：回答引用了哪些域名（只来自 AI 回答本身） */}
          <Card title="AI 回答引用的域名分布">
            <CitationDomains rows={r.citationDomains ?? []} meta={r.citationDomainMeta ?? null} />
          </Card>

          {/* 内容平台语料口径：红狐默认停用，有数据才出现（代码保留，可回滚） */}
          {hasCompetitors && hasSourceRows && (
            <Card title="竞品来源占比对比（内容平台口径 · 已停用）">
              <CompetitorComparisonTable brandRows={r.sourceDistribution} competitors={r.competitors} />
            </Card>
          )}

          {hasSourceRows && (
            <Card title="各平台品牌内容量（内容平台口径 · 已停用）">
              {r.sourceMeta && (
              <p className="mb-2 text-xs text-[#94A3B8]">
                对比口径：{r.sourceMeta.industryName}
                {(() => {
                  const used = r.sourceMeta?.baselineTermsUsed ?? [];
                  if (used.length > 1) return ` · 行业基线词「${used.join("」「")}」取中位数`;
                  if (used.length === 1) return ` · 行业基线词「${used[0]}」`;
                  if (r.sourceMeta?.baselineTerm) return ` · 行业基线词「${r.sourceMeta.baselineTerm}」`;
                  return " · 未匹配到行业基线";
                })()}
                {" · "}
                {r.sourceMeta.weightMode === "density"
                  ? "平台内密度（品牌量 ÷ 基线量）"
                  : "log1p 归一（跨平台不可直接比大小）"}
                {typeof r.sourceMeta.baselineCoverage === "number"
                  ? ` · 基线覆盖 ${r.sourceMeta.baselineCoverage} 个平台`
                  : ""}
              </p>
            )}
            <SourceDistribution sources={r.sourceDistribution} meta={r.sourceMeta} />
            </Card>
          )}
        </div>
      </div>

      {/* 证据轮播 */}
      <Card title="原始回答证据">
        <EvidenceCarousel evidence={r.evidence} />
      </Card>

      {/* 意图覆盖矩阵：只有真的测量过才展示 */}
      {hasMatrix && r.intentCoverage && (
        <Card title="意图覆盖矩阵（5 意图 × 7 场景）">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr>
                  <th className="sticky left-0 bg-white py-2 pr-3 text-left text-xs font-medium text-[#94A3B8]">
                    意图 \ 场景
                  </th>
                  {SCENE_DIMS.map((s) => (
                    <th
                      key={s}
                      className="px-2 py-2 text-left text-xs font-medium text-[#94A3B8]"
                    >
                      {s}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {INTENT_DIMS.map((dim, row) => (
                  <tr key={dim}>
                    <td className="sticky left-0 bg-white py-2 pr-3 text-xs font-medium text-[#475569]">
                      {dim}
                    </td>
                    {SCENE_DIMS.map((_, col) => {
                      const v = r.intentCoverage?.[row]?.[col];
                      if (v !== 0 && v !== 1) {
                        return (
                          <td key={col} className="p-0.5">
                            <div className="flex h-9 min-w-[72px] items-center justify-center rounded-sm border border-dashed border-[#E2E8F0] text-xs text-[#94A3B8]">
                              未测
                            </div>
                          </td>
                        );
                      }
                      return (
                        <td key={col} className="p-0.5">
                          <div
                            className="flex h-9 min-w-[72px] items-center justify-center rounded-sm text-xs font-semibold"
                            style={coverageCell(v)}
                          >
                            {v === 1 ? "出现品牌" : "未出现"}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-[#94A3B8]">
            计划抽样 {r.deepMeta?.planned ?? 0} 题 / 共 {r.deepMeta?.cellsTotal ?? 35} 格，实际完成 {r.deepMeta?.asked ?? 0} 题
            {r.deepMeta?.engine ? ` · 引擎 ${r.deepMeta.engine}` : ""}
            {r.deepMeta?.elapsedMs ? ` · 用时 ${Math.round(r.deepMeta.elapsedMs / 1000)}s` : ""}
            {r.deepMeta?.truncated ? " · 达到时间上限提前结束" : ""}
            。「未测」= 本次没有问这一格，不代表「没有出现」；「出现品牌」只表示回答文本里出现了品牌名，不是推荐位次。
          </p>
        </Card>
      )}

      {/* 语义对齐度：只有真的判定过才展示 */}
      {typeof r.semanticAlignment === "number" && (
        <Card title="语义对齐度（回答是否切题）">
          <div className="flex flex-wrap items-end gap-3">
            <span className="text-3xl font-bold text-[#0F172A]">
              {Math.round(r.semanticAlignment * 100)}%
            </span>
            <span className="pb-1 text-xs text-[#475569]">
              切题 {r.deepMeta?.aligned ?? 0} / 有效判定 {r.deepMeta?.judged ?? 0}
              {r.deepMeta?.engine ? ` · 判定引擎 ${r.deepMeta.engine}` : ""}
            </span>
          </div>
          <p className="mt-2 text-xs text-[#94A3B8]">
            由同模型二次判定「回答是否切题且有可用信息」，判不出来（拒答、解析失败）的不计入分母。
            它衡量的是回答质量，不是品牌表现，也不是第三方人工标注。
          </p>
        </Card>
      )}

      {/* 深度诊断逐题记录 */}
      {(r.deepProbes?.length ?? 0) > 0 && (
        <Card title="深度诊断逐题记录">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#E2E8F0] text-left text-[#94A3B8]">
                  <th className="py-2 pr-3 font-medium">意图</th>
                  <th className="py-2 pr-3 font-medium">场景</th>
                  <th className="py-2 pr-3 font-medium">问题</th>
                  <th className="py-2 pr-3 font-medium">品牌文本</th>
                  <th className="py-2 pr-3 font-medium">切题</th>
                  <th className="py-2 font-medium">回答摘要</th>
                </tr>
              </thead>
              <tbody>
                {(r.deepProbes ?? []).map((p, i) => (
                  <tr key={`${p.question}-${i}`} className="border-b border-[#F1F5F9] align-top">
                    <td className="py-2 pr-3 whitespace-nowrap text-[#475569]">{p.intent}</td>
                    <td className="py-2 pr-3 whitespace-nowrap text-[#475569]">{p.scene}</td>
                    <td className="py-2 pr-3 text-[#0F172A]">{p.question}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {p.brandMentioned ? "出现" : "未出现"}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {p.aligned === 1 ? "切题" : p.aligned === 0 ? "不切题" : "未判定"}
                    </td>
                    <td className="py-2 text-[#64748B]">
                      {p.excerpt}
                      <span className="ml-1 text-[#94A3B8]">（{p.answerChars} 字）</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </main>
  );
}

/** 主品牌 vs 竞品的各平台来源占比对比表。
 * rows: 主品牌的 sourceDistribution；competitors：每个竞品的 {name, rows, totalMentions, status, error?}。
 * 仅展示主品牌与至少一个竞品共有的平台，便于横向对比；各竞品按自身 ok 平台归一后占比展示。
 */
function CompetitorComparisonTable({
  brandRows,
  competitors,
}: {
  brandRows: SourceData[];
  competitors: CompetitorData[];
}) {
  // 平台优先顺序（保持与 PLATFORMS 一致）
  const platformOrder = ["B站", "抖音", "小红书", "公众号", "快手", "头条", "视频号", "微博"];

  const brandBySource = new Map(brandRows.map((s) => [s.source, s]));

  // 所有涉及的平台：主品牌有数据或竞品有 ok 数据的平台
  const involvedSources = new Set<string>();
  brandRows.forEach((s) => involvedSources.add(s.source));
  competitors.forEach((c) => c.rows.forEach((s) => involvedSources.add(s.source)));
  const sources = platformOrder.filter((p) => involvedSources.has(p));

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-[#E2E8F0] text-left text-xs text-[#94A3B8]">
            <th className="py-2 pr-4 font-medium">平台</th>
            <th className="py-2 pr-4 font-medium">主品牌占比</th>
            {competitors.map((c) => (
              <th key={c.name} className="py-2 pr-4 font-medium text-[#0F172A]">
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sources.map((source) => {
            const brand = brandBySource.get(source);
            const brandPct = brand?.status === "ok" ? Math.round(brand.share * 100) : "—";
            return (
              <tr key={source} className="border-b border-[#E2E8F0]">
                <td className="py-2 pr-4 font-medium text-[#0F172A]">{source}</td>
                <td className="py-2 pr-4 text-[#475569]">{typeof brandPct === "number" ? `${brandPct}%` : brandPct}</td>
                {competitors.map((c) => {
                  const row = c.rows.find((s) => s.source === source);
                  // 取数失败 / 样本口径都不可比：失败不能算 0，样本口径不进占比分母。
                  if (!row || ["error", "quota", "ratelimit", "config", "sampled"].includes(row.status ?? "")) {
                    return (
                      <td key={source} className="py-2 text-[#94A3B8]">—</td>
                    );
                  }
                  return (
                    <td key={source} className="py-2 text-[#475569]">
                      {row.status === "empty" ? "0%" : `${Math.round(row.share * 100)}%`}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-[#94A3B8]">
        「—」表示该平台取数失败或为样本口径（接口不返回总数），不参与占比；竞品占比按其自身成功取数的平台归一，与主品牌同一口径。
      </p>
      {competitors.some((c) => c.status === "error") && (
        <p className="mt-2 text-xs text-[#DC2626]">
          部分竞品来源分布取数失败（已降级），以上仅展示成功取数的平台，不影响主品牌结果。
        </p>
      )}
    </div>
  );
}
