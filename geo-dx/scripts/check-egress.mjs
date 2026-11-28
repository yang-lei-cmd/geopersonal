#!/usr/bin/env node
// ============================================================
// 出网静态闸门（零依赖）
//
// 运行期闸门（lib/egress.ts）拦的是「实际要打的地址」；这个脚本拦的是**源码里写死的地址**，
// 让「有人新接一家第三方」在 CI / lint 阶段就红掉，而不是等客户发现。
//
// 三条规则：
//   A. 源码里的 http(s) 字面量主机必须在白名单内（AI 平台 5 家 / 本机回环 / 保留域）；
//      确实需要写别的域名（文档示例、上游返回解析）就在同行或上一行写 `// egress-allow: 理由`。
//   B. lib/ 下任何含 `fetch(` 的文件必须在 EGRESS_SITES 里登记，且必须出现
//      `assertEgressAllowed(` —— 光登记不校验等于没闸门。
//   C. 登记表里的文件必须仍然存在（删了文件不删登记，闸门会变成装饰品）。
//
// 不扫 tests/：测试里的 URL 是被处理的字符串语料，不是出网目标，扫它只会制造几十条假阳性。
// ============================================================
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SELF = fileURLToPath(import.meta.url);

const SCAN_DIRS = ["lib", "app", "components", "scripts"];
const EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"]);
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "data", "out", "dist", "build", ".turbo"]);

/** 登记表：出现在 lib/ 里的 fetch 调用点。新增一处必须来这里写理由。 */
const EGRESS_SITES = {
  "lib/engine-client.ts": "AI 引擎直连（fetch 前先 assertEgressAllowed）",
};

/**
 * 基础设施出网登记表（第二类）。
 * 这类调用不打 AI 平台，而是打自己部署的基础设施（持久化中转云函数）。
 * 校验函数不同：assertInfraEgressAllowed 只认 GEO_PERSIST_URL 的 host。
 * 把这类混进 EGRESS_SITES 会让「只和 N 家 AI 平台通信」的口径失真。
 */
const INFRA_EGRESS_SITES = {
  "lib/persist.ts": "持久化中转云函数（fetch 前先 assertInfraEgressAllowed）",
};

const RESERVED_HOSTS = new Set(["example.com", "example.net", "example.org"]);
const RESERVED_SUFFIXES = [".test", ".invalid", ".example", ".localhost"];
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0"]);

/** 白名单不手抄：直接从 lib/egress.ts 里读，避免两处漂移 */
function readAllowedHosts() {
  const file = path.join(ROOT, "lib", "egress.ts");
  const source = fs.readFileSync(file, "utf8");
  const match = source.match(/AI_EGRESS_HOSTS[^=]*=\s*\[([\s\S]*?)\]/);
  if (!match) {
    console.error("[egress] 无法从 lib/egress.ts 解析 AI_EGRESS_HOSTS，闸门失效，直接失败");
    process.exit(1);
  }
  return new Set([...match[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((item) => item[1].toLowerCase()));
}

function walk(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
      continue;
    }
    if (EXTENSIONS.has(path.extname(entry.name))) out.push(path.join(dir, entry.name));
  }
}

function isComment(line) {
  const trimmed = line.trimStart();
  return trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*");
}

function isAllowedHost(host, allowed) {
  const h = host.toLowerCase();
  if (LOOPBACK_HOSTS.has(h)) return true;
  if (RESERVED_HOSTS.has(h)) return true;
  if (RESERVED_SUFFIXES.some((suffix) => h.endsWith(suffix))) return true;
  return allowed.has(h);
}

const allowed = readAllowedHosts();
const files = [];
for (const dir of SCAN_DIRS) walk(path.join(ROOT, dir), files);

const problems = [];
let urlCount = 0;

for (const file of files) {
  if (file === SELF) continue;
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);

  lines.forEach((line, index) => {
    // 规则 A：URL 字面量
    for (const match of line.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
      urlCount += 1;
      if (isComment(line)) continue;
      const host = match[1];
      if (isAllowedHost(host, allowed)) continue;
      const prev = index > 0 ? lines[index - 1] : "";
      const exempt = /egress-allow:\s*\S+/.test(line) || /egress-allow:\s*\S+/.test(prev);
      if (exempt) continue;
      problems.push(`${rel}:${index + 1} 出网到非白名单主机「${host}」（若确有必要，请写 // egress-allow: 理由）`);
    }
  });

  // 规则 B：lib/ 下的裸 fetch（两类登记，各自要求对应的校验函数）
  if (rel.startsWith("lib/") && /\bfetch\s*\(/.test(lines.join("\n"))) {
    const joined = lines.join("\n");
    const aiRegistered = Boolean(EGRESS_SITES[rel]);
    const infraRegistered = Boolean(INFRA_EGRESS_SITES[rel]);
    if (!aiRegistered && !infraRegistered) {
      problems.push(
        `${rel} 出现 fetch( 调用但未在 scripts/check-egress.mjs 的 EGRESS_SITES / INFRA_EGRESS_SITES 登记`,
      );
    } else if (aiRegistered && !joined.includes("assertEgressAllowed(")) {
      problems.push(`${rel} 已登记 AI 直连出网，但没有调用 assertEgressAllowed( —— 登记不等于校验`);
    } else if (infraRegistered && !joined.includes("assertInfraEgressAllowed(")) {
      problems.push(
        `${rel} 已登记基础设施出网，但没有调用 assertInfraEgressAllowed( —— 登记不等于校验`,
      );
    }
  }
}

// 规则 C：登记表不能指向不存在的文件
for (const rel of [...Object.keys(EGRESS_SITES), ...Object.keys(INFRA_EGRESS_SITES)]) {
  if (!fs.existsSync(path.join(ROOT, rel))) {
    problems.push(`出网登记表里有不存在的文件：${rel}`);
  }
}

if (problems.length > 0) {
  console.error(`[egress] 发现 ${problems.length} 处问题：`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `[egress] OK —— 扫描 ${files.length} 个文件、${urlCount} 处 URL 字面量；` +
    `白名单 ${allowed.size} 个 AI 直连主机；` +
    `AI 出网登记 ${Object.keys(EGRESS_SITES).length} 个、基础设施出网登记 ${Object.keys(INFRA_EGRESS_SITES).length} 个`,
);
