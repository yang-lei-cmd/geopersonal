#!/usr/bin/env node
/**
 * web/scripts/build.mjs — esbuild 构建 + 内容哈希 cache-busting
 *
 * 解决的问题：静态托管/CDN 对 dist 的缓存是 300s，而 app.js 文件名固定，
 * 发版后会出现「旧 index.html + 新 app.js」或反向的窗口，前端报错或白屏。
 * 做法：把 app.js 的内容 sha256 前 10 位写进 index.html 的引用（app.js?v=xxxxxxxxxx），
 * 文件名与 dist 目录结构都不变（部署命令仍然上传 dist → admin/）。
 *
 * 流程：
 *   1. esbuild CLI 打包 src/main.jsx → 暂存区 .build-tmp/app.js
 *   2. 算 sha256 前 10 位
 *   3. 改写 dist/index.html 里 assets/app.js 的引用 → ?v=<hash10>
 *   4. dist/assets/app.js 哈希相同则跳过替换（幂等），否则原子 rename 覆盖
 *   5. 打印字节数 / 短哈希 / index.html 实际引用
 *
 * 为什么在 .build-tmp 而不是直接 dist/assets/app.js.tmp：
 *   esbuild 打包时会把 CSS 作为 outfile 的同名兄弟文件输出（app.js.tmp → app.js.css），
 *   直接往 dist 里写会在部署包里留下多余文件。暂存区放在 dist 之外，构建结束即删除，
 *   dist 里永远不会出现中间产物。
 *
 * 零新依赖：只用 node:child_process / node:crypto / node:fs / node:path。
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(WEB_DIR, 'dist');
const ASSETS_DIR = path.join(DIST_DIR, 'assets');
const APP_JS = path.join(ASSETS_DIR, 'app.js');
const APP_CSS = path.join(ASSETS_DIR, 'app.css');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');
const STAGE_DIR = path.join(WEB_DIR, '.build-tmp');
const STAGED_JS = path.join(STAGE_DIR, 'app.js');
const STAGED_CSS = path.join(STAGE_DIR, 'app.css');

const ESBUILD = path.join(WEB_DIR, 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe');

// 与 README 里手工执行的命令逐字一致（不要加 --format=esm，index.html 是普通 script 标签）
const ESBUILD_ARGS = [
  'src/main.jsx',
  '--bundle',
  '--outfile=.build-tmp/app.js',
  '--loader:.js=jsx',
  '--jsx=automatic',
  '--inject:process-shim.js',
  '--minify',
  '--target=es2020',
];

const HASH_LEN = 10;

/** 只匹配 assets/app.js（可带 ./），顺带吃掉旧的 ?v=；不匹配 app.css、不匹配 app.js.tmp */
const APP_JS_REF = /((?:\.\/)?assets\/app\.js)(\?v=[0-9A-Za-z]*)?(?![\w.-])/g;
const CSP_META = /<meta\s[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/i;

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 原子替换：同目录 rename（Windows 上 rename 会替换已存在文件；被占用时短暂重试） */
function replaceAtomic(from, to, attempts = 8) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const last = i === attempts - 1;
      // EPERM/EBUSY：目标被浏览器或 dev server 短暂占用，等一下再试
      if (last || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      const end = Date.now() + 150;
      while (Date.now() < end) {
        /* 短暂自旋，避免引入额外依赖 */
      }
    }
  }
}

/** 把 index.html 里 app.js 的引用改写成 ?v=<hash>；CSP meta 必须原样保留 */
function stampIndexHtml(html, shortHash) {
  let hits = 0;
  const next = html.replace(APP_JS_REF, (_match, ref) => {
    hits += 1;
    return `${ref}?v=${shortHash}`;
  });

  if (hits === 0) {
    throw new Error('dist/index.html 里没有找到 assets/app.js 的引用，无法写入版本号');
  }

  const cspBefore = (html.match(CSP_META) || [''])[0];
  const cspAfter = (next.match(CSP_META) || [''])[0];
  if (cspBefore !== cspAfter) {
    throw new Error('改写 app.js 引用时改动到了 CSP meta，已中止（请检查 index.html）');
  }

  return { html: next, hits };
}

function main() {
  if (!fs.existsSync(ESBUILD)) {
    throw new Error(`找不到 esbuild：${ESBUILD}（先在 web/ 目录 npm ci）`);
  }
  if (!fs.existsSync(path.join(WEB_DIR, 'src', 'main.jsx'))) {
    throw new Error('找不到 src/main.jsx');
  }
  if (!fs.existsSync(INDEX_HTML)) {
    throw new Error('找不到 dist/index.html（它是手写产物，不是 vite 输出）');
  }

  log('[1/5] esbuild 打包 → .build-tmp/app.js');
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  const built = spawnSync(ESBUILD, ESBUILD_ARGS, {
    cwd: WEB_DIR,
    stdio: ['ignore', 'inherit', 'inherit'],
    windowsHide: true,
  });
  if (built.error) throw built.error;
  if (built.status !== 0) {
    throw new Error(`esbuild 退出码 ${built.status}（见上方报错）`);
  }
  if (!fs.existsSync(STAGED_JS)) {
    throw new Error('esbuild 没有产出 .build-tmp/app.js');
  }

  const bytes = fs.statSync(STAGED_JS).size;
  const fullHash = sha256(STAGED_JS);
  const shortHash = fullHash.slice(0, HASH_LEN);
  if (!/^[0-9a-f]{10}$/.test(shortHash)) {
    throw new Error(`短哈希格式异常：${shortHash}`);
  }
  log(`[2/5] 内容哈希 sha256=${shortHash}（${fullHash}）`);

  // ---- app.js：哈希相同就跳过，否则原子替换 ----
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  let jsAction;
  if (fs.existsSync(APP_JS) && sha256(APP_JS) === fullHash) {
    fs.rmSync(STAGED_JS, { force: true });
    jsAction = '跳过（与现有 app.js 字节一致，幂等）';
  } else {
    replaceAtomic(STAGED_JS, APP_JS);
    jsAction = fs.existsSync(APP_JS) ? '已原子替换' : '写入失败';
  }
  log(`[3/5] dist/assets/app.js → ${jsAction}`);

  // ---- 条件性同步 CSS：esbuild 同一次打包也会重出 app.css；内容一致则不动 ----
  let cssNote = '不变（与本次构建产物一致）';
  if (fs.existsSync(STAGED_CSS)) {
    const stagedCssHash = sha256(STAGED_CSS);
    if (fs.existsSync(APP_CSS) && sha256(APP_CSS) !== stagedCssHash) {
      replaceAtomic(STAGED_CSS, APP_CSS);
      cssNote = '已同步（源样式有改动，非本脚本重点，仅避免样式与 JS 版本错位）';
    }
  }

  // ---- index.html ----
  const htmlBefore = fs.readFileSync(INDEX_HTML, 'utf8');
  const { html: htmlAfter, hits } = stampIndexHtml(htmlBefore, shortHash);
  let htmlAction = '跳过（引用已是最新）';
  if (htmlAfter !== htmlBefore) {
    const tmpIndex = `${INDEX_HTML}.tmp`;
    fs.writeFileSync(tmpIndex, htmlAfter, 'utf8');
    replaceAtomic(tmpIndex, INDEX_HTML);
    htmlAction = '已更新';
  }
  log(`[4/5] dist/index.html → ${htmlAction}（命中 ${hits} 处 app.js 引用，CSP meta 未改动）`);

  // ---- 回报 ----
  const finalBytes = fs.statSync(APP_JS).size;
  const finalRef = (fs.readFileSync(INDEX_HTML, 'utf8').match(APP_JS_REF) || []).join(', ');
  const cssBytes = fs.existsSync(APP_CSS) ? fs.statSync(APP_CSS).size : 0;

  log('[5/5] 完成');
  log(`  dist/assets/app.js   ${finalBytes.toLocaleString('en-US')} 字节   sha256:${shortHash}`);
  log(`  dist/assets/app.css  ${cssBytes.toLocaleString('en-US')} 字节   ${cssNote}`);
  log(`  index.html 实际引用  ${finalRef}`);
  log(`  产物字节（构建）:    ${bytes.toLocaleString('en-US')} 字节`);
}

try {
  main();
} catch (err) {
  log(`✗ 构建失败：${err && err.message ? err.message : err}`);
  process.exitCode = 1;
} finally {
  // 暂存区不进 dist，跑完即清；失败时也清，避免残留被误上传
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
}
