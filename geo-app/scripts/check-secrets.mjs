#!/usr/bin/env node
/**
 * 零依赖静态检查（lint 的一半，另一半是 tsc --noEmit）。
 *
 * 守两类「已经踩过的坑」，这两类坑的共同点是：单元测试抓不到，但上线就跑不通。
 *
 *  A. 凭证明文回归
 *     FIX-REVIEW「十、凭证收口」把 6 个文件里的真实 key 收口到 .env / 环境变量。
 *     这里加一道闸：源码、脚本、文档里不允许再出现 ak_/sk- 开头的完整 key。
 *     .env* 是**唯一合法存放处**（且已被 .gitignore 忽略），因此不作为扫描对象；
 *     同理 node_modules/.next 等构建产物不扫。
 *
 *  B. 3107 双鉴权头回归
 *     FIX-REVIEW「关键根因记录」：server.mjs 曾经同时发 X-API-Key 与 X-API-KEY，
 *     红狐把这种请求判成「API Key 无效(3107)」，与 key 真伪无关，排查方向被带偏过一次。
 *     这里对每个文件做大小写不敏感的 header 名计数，同一文件出现两种写法即报错。
 *
 * 用法：node scripts/check-secrets.mjs   （由 package.json 的 lint 脚本调用）
 * 退出码：0 通过；1 命中问题。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** 不扫描的目录：构建产物、依赖、版本库内部 */
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "out", "dist", "build", ".turbo"]);

/** 不扫描的文件：.env* 是凭据唯一合法存放处（且已被 .gitignore 忽略） */
const SKIP_FILE = /^\.env(\.|$)/;

/** 只扫文本源码/脚本/文档，避免读二进制 */
const TEXT_EXT = new Set([
  ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
  ".json", ".md", ".txt", ".yml", ".yaml", ".ps1", ".bat", ".py", ".sh",
]);

/** 本检查器自身的路径：它必须同时写出两种写法才能做检测，跳过自检 */
const SELF = fileURLToPath(import.meta.url);

/** 完整 key 形态（≥16 位，避免误伤 ak_xxx 这种占位符） */
const KEY_PATTERNS = [
  { name: "红狐 key（ak_）", re: /ak_[A-Za-z0-9]{16,}/g },
  { name: "模型 key（sk-）", re: /sk-[A-Za-z0-9]{16,}/g },
];


/** 鉴权头两种写法（检测同文件双写时用字面量比对，不在这里列正则） */
function walk(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue; // 符号链接断裂等，跳过
    }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      walk(full, acc);
    } else if (st.isFile()) {
      if (SKIP_FILE.test(basename(entry))) continue;
      if (full === SELF) continue; // 检查器自身必须写出两种写法才能检测
      if (!TEXT_EXT.has(extname(entry).toLowerCase())) continue;
      acc.push(full);
    }
  }
  return acc;
}

const problems = [];

for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }

  // A. 明文凭证
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const { name, re } of KEY_PATTERNS) {
      re.lastIndex = 0;
      const m = re.exec(line);
      if (!m) continue;
      // 允许明显是占位/示例的写法（ak_xxx / sk-xxx / ak_your_key 等），它们长度不足 16 已被上面的量词挡掉，
      // 这里再兜一层全同字符的情况（aaaaaaaaaaaaaaaa）。
      if (/^(ak_|sk-)(.)\2{15,}$/.test(m[0])) continue;
      problems.push({
        rel,
        line: i + 1,
        rule: "secret",
        msg: `${name} 明文出现（${m[0].slice(0, 6)}…，共 ${m[0].length} 字符）。请改为读环境变量；本地值只放 .env*`,
      });
    }
  });

  // B. 双鉴权头（3107 根因）
  // 统计「看起来在发 header」的行：含 x-api-key 且同行出现引号或冒号赋值
  const headerLines = lines
    .map((line, i) => ({ line, i: i + 1 }))
    .filter(({ line }) => /x-api-key/i.test(line) && /["'`]/.test(line));
  const forms = new Set();
  for (const { line, i } of headerLines) {
    // 提取引号内的字面量，判断实际大小写
    const literals = line.match(/["'`]([^"'`]*x-api-key[^"'`]*)["'`]/gi) ?? [];
    for (const lit of literals) {
      if (lit.includes("X-API-KEY")) forms.add("upper");
      else if (lit.includes("X-API-Key")) forms.add("canonical");
    }
  }
  if (forms.size > 1) {
    problems.push({
      rel,
      line: headerLines[0]?.i ?? 0,
      rule: "dual-auth-header",
      msg: "同一文件同时使用 X-API-Key 与 X-API-KEY —— 红狐会判 3107「API Key 无效」，只保留 X-API-Key",
    });
  }
}

if (problems.length === 0) {
  console.log("[check-secrets] OK：无明文凭证、无双鉴权头");
  process.exit(0);
}

console.error(`[check-secrets] 发现 ${problems.length} 处问题：\n`);
for (const p of problems) {
  console.error(`  ${p.rel}:${p.line}  [${p.rule}]  ${p.msg}`);
}
console.error("\n修法见 FIX-REVIEW.md「十、凭证收口」与「关键根因记录」。");
process.exit(1);
