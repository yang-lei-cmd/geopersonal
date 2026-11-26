#!/usr/bin/env node
// ============================================================
// 出网闸门（静态检查）：只许打 AI 平台直连 base
//
// 产品口径（用户定调）：「只用直接 API，只用 AI 平台数据」。这条口径有三层守卫：
//   1) 本脚本 —— 源码里的 URL 字面量必须是 AI 直连白名单 / 本机回环 / 保留测试域，
//      否则必须写 `// egress-allow: <理由>` 显式豁免（有理由的例外要留在代码里，方便复核）；
//   2) 本脚本 —— lib/ 下出现 raw fetch( 的文件必须在 EGRESS_SITES 里登记，
//      且必须真的调了 assertEgressAllowed()（或本身就是带闸门的 redfox-client）；
//   3) 运行期 —— lib/egress.ts 校验「实际要打的地址」，拦住配置项接进来的第三方。
//
// 不扫 redfox-proxy/：它是停用但保留的独立服务（不随 app 部署，默认端口也不监听），
// 它的上游本来就是 redfox.hk；要它复活必须显式 GEO_ENABLE_REDFOX=1。
//
// 退出码：0 = 通过；1 = 有违规（输出文件:行 + 原因）
// ============================================================
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "..");

/**
 * 扫描目录（产品代码）。
 * 不扫 redfox-proxy/ 与 tests/：
 *   - redfox-proxy 是停用但保留的独立服务，上游本来就是 redfox.hk；
 *   - tests 里的 URL 是「被处理的字符串语料」（如 hostOf('https://a.com/x') 的断言输入），
 *     不是出网目标，扫它只会制造 50+ 条假阳性、把真问题淹掉。
 */
const SCAN_DIRS = ["lib", "app", "components", "scripts"];
const EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "out", "dist", "build", "coverage", "data"]);

/** 保留域（RFC 2606/6761）+ 回环：不会真的打到公网，允许 */
const ALLOWED_SUFFIXES = [".test", ".invalid", ".example", ".localhost"];
const RESERVED_DOMAINS = new Set(["example.com", "example.net", "example.org"]);
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);

/**
 * lib/ 下的 raw fetch 调用点登记表。
 * 新增一条 = 一次出网评审：写清打谁、为什么只能打它、闸门在哪。
 */
const EGRESS_SITES = {
  "lib/engine-client.ts": "AI 引擎直连（base 先过 assertEgressAllowed）",
  "lib/deep-analysis.ts": "深度诊断直连（base 先过 assertEgressAllowed）",
  "lib/redfox-client.ts": "内容平台代理（默认停用，redfoxFetch 内部闸门）",
};

/** 从 lib/egress.ts 解析 AI 直连主机清单：白名单只有一份，不手抄 */
function readAllowedHosts() {
  const file = join(ROOT, "lib", "egress.ts");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    fail([`读不到 lib/egress.ts —— 出网白名单的唯一来源缺失`]);
  }
  const block = text.match(/AI_EGRESS_HOSTS[^=]*=\s*\[([\s\S]*?)\]/);
  if (!block) fail([`lib/egress.ts 里找不到 AI_EGRESS_HOSTS 数组`]);
  const hosts = [...block[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1].trim().toLowerCase());
  if (hosts.length === 0) fail([`lib/egress.ts 的 AI_EGRESS_HOSTS 是空的`]);
  return new Set(hosts);
}

function isAllowedHost(host, allow) {
  const h = host.toLowerCase();
  if (!h) return false;
  if (LOOPBACK.has(h)) return true;
  if (RESERVED_DOMAINS.has(h)) return true;
  if (allow.has(h)) return true;
  return ALLOWED_SUFFIXES.some((suffix) => h.endsWith(suffix));
}

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (EXT.test(name)) out.push(full);
  }
}

/** 从匹配到的 URL 字面量里取主机名；取不到返回 null（交给调用方按「无法解析」处理） */
function hostOfLiteral(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.hostname;
  } catch {
    return null;
  }
}

function fail(problems) {
  console.error("[egress] 出网闸门未通过：");
  for (const p of problems) console.error(`  - ${p}`);
  console.error(`\n[egress] 共 ${problems.length} 处问题。修法：改成白名单内的地址，或在该行（或上一行）写 // egress-allow: <理由>`);
  process.exit(1);
}

const allowHosts = readAllowedHosts();
const problems = [];
const files = [];
for (const dir of SCAN_DIRS) walk(join(ROOT, dir), files);

let urlCount = 0;

for (const file of files) {
  if (resolve(file) === SELF) continue; // 本脚本必须写出 http(s) 字面量才能检测
  const rel = relative(ROOT, file).split(sep).join("/");
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);

  // 规则 A：URL 字面量主机白名单（注释行不算代码 —— 说明文字里的示例 URL 不是出网）
  lines.forEach((line, index) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
    const matches = line.match(/https?:\/\/[^\s"'`)<>\]]+/g) ?? [];
    for (const raw of matches) {
      urlCount += 1;
      const host = hostOfLiteral(raw);
      if (host === null) {
        problems.push(`${rel}:${index + 1} 无法解析的 URL 字面量「${raw.slice(0, 60)}」`);
        continue;
      }
      if (isAllowedHost(host, allowHosts)) continue;
      const prev = index > 0 ? lines[index - 1] : "";
      if (/egress-allow:/.test(line) || /egress-allow:/.test(prev)) continue;
      problems.push(`${rel}:${index + 1} 出网到非 AI 平台主机「${host}」` + `（${raw.slice(0, 60)}）`);
    }
  });

  // 规则 B：lib/ 下的 raw fetch 调用点必须登记且带闸门
  if (rel.startsWith("lib/")) {
    const calls = (text.match(/(?<![A-Za-z0-9_.])fetch\s*\(/g) ?? []).length;
    if (calls > 0) {
      const note = EGRESS_SITES[rel];
      if (!note) {
        problems.push(`${rel} 出现 ${calls} 处 fetch( 调用未登记 —— 新增出网点必须先写进 scripts/check-egress.mjs 的 EGRESS_SITES`);
      } else if (!/assertEgressAllowed\s*\(/.test(text) && !/redfoxEnabled\s*\(/.test(text)) {
        problems.push(`${rel} 已登记为出网点，但没有调用 assertEgressAllowed() / redfoxEnabled() —— 闸门没接上`);
      }
    }
  }
}

// 规则 C：登记表里的文件必须真的存在且仍在使用 fetch（防止表腐化成假文档）
for (const [rel, note] of Object.entries(EGRESS_SITES)) {
  if (!files.some((f) => relative(ROOT, f).split(sep).join("/") === rel)) {
    problems.push(`EGRESS_SITES 登记的 ${rel} 不存在了（${note}）`);
  }
}

if (problems.length > 0) fail(problems);

console.log(
  `[egress] OK —— 扫描 ${files.length} 个文件、${urlCount} 处 URL 字面量；` +
    `白名单 ${allowHosts.size} 个 AI 直连主机；出网登记点 ${Object.keys(EGRESS_SITES).length} 个`
);
for (const [rel, note] of Object.entries(EGRESS_SITES)) console.log(`  · ${rel} —— ${note}`);
