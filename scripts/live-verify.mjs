// 一次性 live 端到端验证脚本（只读外部调用 + 打印结果，不改数据）
// 用法：node E:\geo\scripts\live-verify.mjs 极氪
const brand = process.argv[2] ?? "极氪";
const APP = "http://127.0.0.1:3210";

function out(obj) {
  process.stdout.write(JSON.stringify(obj, null, 2) + "\n");
}

const submitRes = await fetch(`${APP}/api/submit`, {
  method: "POST",
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify({
    brandName: brand,
    officialSite: "",
    phone: "13800000000",
    email: "",
  }),
});
const submit = await submitRes.json();
console.log("submit:", submitRes.status, submit);
if (!submitRes.ok) process.exit(1);

const id = submit.jobId;
const started = Date.now();
let last = null;
while (Date.now() - started < 180_000) {
  await new Promise((r) => setTimeout(r, 2000));
  const s = await fetch(`${APP}/api/status/${id}`, { cache: "no-store" });
  last = await s.json();
  console.log(`[${Math.round((Date.now() - started) / 1000)}s]`, last.status, JSON.stringify(last.progress));
  if (last.done) break;
}

if (!last?.done) {
  console.log("TIMEOUT: 任务未在 180s 内结束");
  process.exit(2);
}

const r = await fetch(`${APP}/api/result/${id}`, { cache: "no-store" });
console.log("result HTTP:", r.status);
if (!r.ok) {
  const e = await r.text();
  console.log("result body:", e);
  process.exit(3);
}
const data = await r.json();
const res = data.result;
out({
  jobId: id,
  brand: data.request.brandName,
  phoneMasked: data.request.phone,
  mode: res.mode,
  mentionRate: res.mentionRate,
  mentionRateByEngine: res.mentionRateByEngine,
  engineStatus: res.engineStatus,
  rankingByEngine: res.rankingByEngine,
  competitors: res.competitors,
  semanticAlignment: res.semanticAlignment,
  intentCoverage: res.intentCoverage,
  warnings: res.warnings,
  sourceDistribution: res.sourceDistribution,
  evidence: res.evidence.map((e) => ({
    engine: e.engine,
    cited: e.cited,
    qlen: e.question.length,
    alen: e.answer.length,
    head: e.answer.slice(0, 60),
  })),
});
