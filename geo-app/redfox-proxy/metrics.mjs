export const PLATFORM_NAMES = ["B站", "抖音", "小红书", "公众号", "快手", "头条", "视频号", "微博"];
const SUCCESS_CODES = new Set([200, 2000]);

export function readCount(data) {
  for (const c of [data?.data?.total, data?.total, data?.data?.data?.total]) {
    const n = Number(c);
    if (c !== null && c !== undefined && Number.isSafeInteger(n) && n >= 0) return { value: n, sampled: false };
  }
  for (const l of [data?.data?.workList, data?.data?.list, data?.data?.data?.list]) {
    if (Array.isArray(l)) return { value: l.length, sampled: true };
  }
  if (Array.isArray(data?.data)) return { value: data.data.length, sampled: true };
  if (Array.isArray(data)) return { value: data.length, sampled: true };
  return null;
}

export function classify(data) {
  const code = Number(data?.code ?? 0);
  if (!SUCCESS_CODES.has(code)) {
    if (code === 3108) return { status: "ratelimit", code };
    if (code === 3201) return { status: "quota", code };
    if (code === 3203) return { status: "empty", code };
    return { status: "error", code };
  }
  const count = readCount(data);
  if (!count) return { status: "error", code };
  return { status: count.value > 0 ? (count.sampled ? "sampled" : "ok") : "empty", code, total: count.value };
}

/** 所有占比都在同一种可比口径内归一；sampled 永不作为真实总数。 */
export function buildSourceRows(raw, industry) {
  const sources = raw.map((r) => ({
    source: r.name,
    share: 0,
    mentionCount: r.total,
    status: r.status,
    includedInShare: false,
    code: r.code,
    baselineTotal: r.baselineTotal || undefined,
    baselineStatus: r.baselineStatus,
  }));
  const realRows = raw.filter((r) => r.status === "ok" && r.total > 0);
  const densityRows = realRows.filter((r) => r.baselineStatus === "ok" && r.baselineTotal > 0);
  // 有真实基线时用 density；缺基线/基线来自样本口径的真实总数行明确排除在外，
  // 绝不把 log 权重和 density 权重混进同一个分母，也绝不拿 sampled 基线当密度分母。
  const useDensity = !!industry?.baselineTerm && densityRows.length > 0;
  const shareRows = useDensity ? densityRows : realRows;
  const weightMode = useDensity ? "density" : "log";
  const denom = shareRows.reduce((a, r) => a + (useDensity ? r.total / r.baselineTotal : Math.log1p(r.total)), 0);
  const baselineExcluded = useDensity ? realRows.filter((r) => !densityRows.includes(r)).map((r) => r.name) : [];
  for (const s of sources) {
    const r = shareRows.find((row) => row.name === s.source);
    if (!r || !(denom > 0)) continue;
    const weight = useDensity ? r.total / r.baselineTotal : Math.log1p(r.total);
    s.share = Math.round((weight / denom) * 1000) / 1000;
    s.includedInShare = true;
    s.weightMode = weightMode;
  }
  return {
    sources,
    weightMode,
    shareAvailable: denom > 0,
    baselineExcluded,
    queriedCoverage: { ok: raw.filter((r) => ["ok", "empty", "sampled"].includes(r.status)).length, total: raw.length },
  };
}

/**
 * 中位数（偶数个取中间两个的平均值，四舍五入到整数）。
 * 空数组 / 无有限值返回 null，绝不用 0 代替——0 会被当成「基线极小」放大密度。
 */
export function medianOf(values) {
  const v = (values ?? []).filter((n) => typeof n === "number" && Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  const m = v.length % 2 === 1 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  return Math.round(m);
}

/**
 * 多基线词取中位数：对每个平台，只把「基线查询成功且有真实总数」的词值放进样本。
 * 单个词失败不会被当成 0，也不会拖垮整表；全部词都失败的平台视为无可用基线。
 * @param {Array<{term:string,status:string,counts:Record<string,number>}>} termResults
 */
export function aggregateBaseline(termResults) {
  /** @type {Map<string, number[]>} */
  const byPlatform = new Map();
  let termsOk = 0;
  for (const t of termResults ?? []) {
    if (!t || t.status !== "ok") continue;
    const entries = Object.entries(t.counts ?? {});
    if (entries.length === 0) continue;
    termsOk++;
    for (const [name, value] of entries) {
      if (!Number.isSafeInteger(value) || value <= 0) continue;
      if (!byPlatform.has(name)) byPlatform.set(name, []);
      byPlatform.get(name).push(value);
    }
  }
  /** @type {Record<string, number>} */
  const counts = {};
  /** @type {Record<string, number>} */
  const coverage = {};
  for (const [name, values] of byPlatform) {
    const median = medianOf(values);
    if (median === null || median <= 0) continue;
    counts[name] = median;
    coverage[name] = values.length;
  }
  return { counts, coverage, termsOk, termsTotal: (termResults ?? []).length };
}
