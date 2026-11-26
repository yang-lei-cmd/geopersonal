// ============================================================
// 环境变量注入：确保 Next.js worker 线程能拿到 .env.local 中的变量
//
// 背景：Next.js 的 .env.local 只在主进程注入 process.env，
//       `next start` 的 worker 线程不继承，导致 GEO_SCANNER_MODE、
//       DEEPSEEK_API_KEY、REDFOX_PROXY_URL 等在 API route 中读不到。
//
// 方案：手工解析 .env.local，仅当 process.env 中缺失时填充，
//       保留主进程注入的优先级，消除"两套 env 源"的回归风险。
// ============================================================
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

let loaded = false;

/**
 * 解析项目根目录（db / env 共用一套策略，避免数据文件落到意料之外的位置）。
 * 优先级：GEO_PROJECT_ROOT → 含 package.json 的最近祖先 → cwd
 */
export function resolveProjectRoot(): string {
  const explicit = process.env.GEO_PROJECT_ROOT;
  if (explicit && existsSync(explicit)) return explicit;

  let cur = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (existsSync(path.join(cur, "package.json"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return process.cwd();
}

/** 解析一行 KEY=VALUE，处理外层引号与行尾注释 */
function parseValue(raw: string): string {
  let v = raw.trim();
  if (
    (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
    (v.startsWith("'") && v.endsWith("'") && v.length >= 2)
  ) {
    v = v.slice(1, -1);
  } else {
    // 只剥离「空格 + #」之后的行尾注释，避免破坏含 # 的值
    const hashAt = v.search(/\s#/);
    if (hashAt >= 0) v = v.slice(0, hashAt).trim();
  }
  return v;
}

export function ensureEnvLoaded() {
  if (loaded) return;
  loaded = true;

  const projectRoot = resolveProjectRoot();
  const candidates = [
    path.join(process.cwd(), ".env.local"),
    path.join(projectRoot, ".env.local"),
    path.join(process.cwd(), ".env"),
    path.join(projectRoot, ".env"),
  ];

  const seen = new Set<string>();
  for (const file of candidates) {
    if (seen.has(file)) continue;
    seen.add(file);

    let txt: string;
    try {
      txt = readFileSync(file, "utf8");
    } catch {
      continue;
    }

    for (const line of txt.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = parseValue(m[2]);
      }
    }
  }

  console.log(
    "[env] loaded. root=", projectRoot,
    "cwd=", process.cwd(),
    "GEO_SCANNER_MODE=", process.env.GEO_SCANNER_MODE ?? "(unset)",
    "DEEPSEEK_API_KEY=", process.env.DEEPSEEK_API_KEY ? "set" : "(unset)",
    "REDFOX_PROXY_URL=", (() => { try { return new URL(process.env.REDFOX_PROXY_URL ?? "http://127.0.0.1:3300").origin; } catch { return "(invalid)"; } })()
  );
}

// 模块加载时自动执行一次，确保 import 本模块即注入
ensureEnvLoaded();
