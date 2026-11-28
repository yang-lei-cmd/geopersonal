// 测试用配置：密钥只从环境变量或本地 test/.env.test 读取，绝不写进仓库
import fs from 'node:fs';
import path from 'node:path';

const envFile = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '.env.test');
try {
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  }
} catch (e) {
  // 读不到就只用进程环境变量
}

export const BASE = process.env.GEO_API_BASE || 'https://basic-cod-d4gklc8kg1f3cc079-1459328899.ap-shanghai.app.tcloudbase.com';
export const APP = process.env.GEO_APP_BASE || 'https://geo-app-355778-13-1459328899.sh.run.tcloudbase.com';
export const ADMIN_USER = process.env.QA_ADMIN_USER || 'qa_admin';
export const ADMIN_PASS = process.env.QA_ADMIN_PASSWORD || '';
export const EDITOR_USER = process.env.QA_EDITOR_USER || 'editor01';
export const EDITOR_PASS = process.env.QA_EDITOR_PASSWORD || '';
export const LEAD_SECRET = process.env.LEAD_INGEST_SECRET || '';
export const JOB_SECRET = process.env.JOB_INGEST_SECRET || '';

export function requireSecrets(names) {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) {
    console.error('[test] 缺少本地密钥，请在 test/.env.test 或环境变量里配置：' + missing.join(', '));
    process.exit(2);
  }
}
