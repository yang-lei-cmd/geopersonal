// 一次性脚本：修复 desktop profile 的 model-router fallback 链
// 1) 移除 deepseek-account/*（该 provider 走平台 OAuth grant，非 API Key，grant 失效即报「API 密钥无效」）
// 2) 把被注释吃掉的 open_router/openrouter/free 恢复成真正的列表项
import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const file = join(homedir(), ".dsh", "profiles", "desktop", "cordis.patch.yml");
if (!existsSync(file)) {
  console.error("MISSING:", file);
  process.exit(1);
}

const raw = readFileSync(file, "utf8");
const eol = raw.includes("\r\n") ? "\r\n" : "\n";
const lines = raw.split(/\r?\n/);

const out = [];
let removed = 0;
let restored = 0;

for (const line of lines) {
  const t = line.trim();
  if (t === "- deepseek-account/deepseek-v4-pro" || t === "- deepseek-account/deepseek-flash") {
    removed++;
    continue;
  }
  // 修复被并进注释行的 open_router 列表项
  const marker = "# open_router/openrouter/free";
  if (line.includes(marker) && line.trim().startsWith("#")) {
    out.push("      # OpenRouter 免费池（独立 provider，不走 OpenCode-egress）");
    out.push("      - open_router/openrouter/free");
    restored++;
    continue;
  }
  out.push(line);
}

copyFileSync(file, file + ".bak-" + Date.now());
writeFileSync(file, out.join(eol), "utf8");
console.log(JSON.stringify({ file, removed, restored, lines: out.length }));
