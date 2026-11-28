// ============================================================
// 本地起服务，且**能点开线上报告**
//
// 为什么要这个脚本：`.env.local` 通常只有 AI key（本地跑诊断用）。
// 但要想在本地点开一条线上报告链接，还需要三个值：签名密钥 + 云端兜底地址与口令。
// 少任何一个的表现都很迷惑：
//   · 缺 GEO_RESULT_SECRET → 线上链接一律 404（本地用自己的密钥，验不过线上 token）
//   · 缺 GEO_PERSIST_URL/TOKEN → 页面拿不到云端报告，也是 404（本地没有这条作业）
// 而 404 的文案和「链接本身失效」完全一样，很容易误判成报告真没了。
//
// 放哪里：这三个值属于凭据，不该进 .env.local（那份通常是可有可无的本地 key）。
// 建议放 `.env.cloud`（已在 .gitignore 里），本脚本会把它与 .env.local 一起读。
//
// 用法：
//   node scripts/dev-cloud.mjs            # next dev  （热更新，端口 3220）
//   node scripts/dev-cloud.mjs --start    # next start（跑已 build 的产物）
// ============================================================
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const root = process.cwd();

function parseEnvFile(file) {
  const out = {};
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const env = { ...process.env };
const loaded = [];
for (const file of [".env.local", ".env.cloud"]) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) continue;
  Object.assign(env, parseEnvFile(full));
  loaded.push(file);
}

// 打开线上报告**必须**这三项；缺了不会拦住启动，但会把失败原因说清楚
const required = [
  ["GEO_RESULT_SECRET", "签名密钥（必须与云端一致，否则线上链接一律 404）"],
  ["GEO_PERSIST_URL", "云端兜底地址（否则本地拿不到云端报告）"],
  ["GEO_PERSIST_TOKEN", "云端兜底口令（与云函数 PERSIST_TOKEN 一致）"],
];

const missing = required.filter(([key]) => !env[key] || !String(env[key]).trim());

console.log(`[dev-cloud] 已读取：${loaded.length ? loaded.join(" + ") : "（无 .env.local / .env.cloud）"}`);
if (missing.length === 0) {
  console.log("[dev-cloud] 三个云凭据齐全 → 本地点开线上报告链接可用");
} else {
  console.log("[dev-cloud] 缺少以下值：本地点开**线上**报告会 404（本地诊断仍可跑）");
  for (const [key, why] of missing) console.log(`  - ${key}：${why}`);
  console.log("[dev-cloud] 补法：把它们写进 .env.cloud（已在 .gitignore，不会提交）");
}

const mode = process.argv.includes("--start") ? "start" : "dev";
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
console.log(`[dev-cloud] next ${mode} -p 3220\n`);

const child = spawn(process.execPath, [nextBin, mode, "-p", "3220"], {
  stdio: "inherit",
  env,
  cwd: root,
});
child.on("exit", (code) => process.exit(code ?? 0));
