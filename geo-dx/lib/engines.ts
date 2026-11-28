// ============================================================
// 引擎注册表：7 家 AI 平台的直连配置
//
// 一个引擎 = 一个 OpenAI 兼容 chat/completions 端点。这里只做三件事：
//   1) 给出默认 base / model（与 lib/egress.ts 的白名单一一对应）；
//   2) 按环境变量解析实际配置（key / base / model 都可覆盖）；
//   3) 判定「已配置 / 未配置」——没配 key 是 unconfigured，**不是失败**。
//
// 第 3 点是 geo-app 踩过的坑：把「没配 key」和「调用失败」混成一个状态，
// 报告上就会把「没测」写成「失败」，客户会以为我们的引擎挂了。
// ============================================================
import type { EngineId, EngineMeta } from "./types";
import { ENGINE_IDS } from "./types";

export const ENGINES: readonly EngineMeta[] = [
  {
    id: "deepseek",
    name: "DeepSeek",
    defaultBase: "https://api.deepseek.com",
    defaultModel: "deepseek-chat",
    keyEnv: "DEEPSEEK_API_KEY",
    baseEnv: "DEEPSEEK_API_BASE",
    modelEnv: "DEEPSEEK_MODEL",
  },
  {
    id: "qwen",
    name: "通义千问",
    defaultBase: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    keyEnv: "QWEN_API_KEY",
    baseEnv: "QWEN_API_BASE",
    modelEnv: "QWEN_MODEL",
  },
  {
    id: "doubao",
    name: "豆包",
    defaultBase: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-pro-32k",
    keyEnv: "DOUBAO_API_KEY",
    baseEnv: "DOUBAO_API_BASE",
    modelEnv: "DOUBAO_MODEL",
  },
  {
    id: "kimi",
    name: "Kimi",
    defaultBase: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-8k",
    keyEnv: "KIMI_API_KEY",
    baseEnv: "KIMI_API_BASE",
    modelEnv: "KIMI_MODEL",
  },
  {
    id: "zhipu",
    name: "智谱 GLM",
    defaultBase: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-flash",
    keyEnv: "ZHIPU_API_KEY",
    baseEnv: "ZHIPU_API_BASE",
    modelEnv: "ZHIPU_MODEL",
  },
  {
    id: "wenxin",
    name: "文心一言",
    defaultBase: "https://qianfan.baidubce.com/v2",
    defaultModel: "ernie-4.0-8k",
    keyEnv: "WENXIN_API_KEY",
    baseEnv: "WENXIN_API_BASE",
    modelEnv: "WENXIN_MODEL",
  },
  {
    id: "yuanbao",
    name: "腾讯元宝",
    defaultBase: "https://hunyuan.tencentcloudapi.com/v1",
    defaultModel: "hunyuan-turbos-latest",
    keyEnv: "YUANBAO_API_KEY",
    baseEnv: "YUANBAO_API_BASE",
    modelEnv: "YUANBAO_MODEL",
  },
];

/** 运行时解析出来的引擎配置（key 可能为空 = 未配置） */
export interface ResolvedEngine extends EngineMeta {
  base: string;
  model: string;
  key: string;
  configured: boolean;
}

export function engineMeta(id: EngineId): EngineMeta {
  const found = ENGINES.find((item) => item.id === id);
  if (!found) throw new Error(`未知引擎：${id}`);
  return found;
}

export function engineName(id: EngineId): string {
  return engineMeta(id).name;
}

/** 按环境变量解析一个引擎；base 去掉尾部斜杠，便于拼接 /chat/completions */
export function resolveEngine(id: EngineId, env: NodeJS.ProcessEnv = process.env): ResolvedEngine {
  const meta = engineMeta(id);
  const key = (env[meta.keyEnv] ?? "").trim();
  const base = (env[meta.baseEnv] ?? meta.defaultBase).trim().replace(/\/+$/, "");
  const model = (env[meta.modelEnv] ?? meta.defaultModel).trim();
  return { ...meta, base, model, key, configured: Boolean(key && base && model) };
}

/** 当前环境里已配置的引擎（顺序稳定，报告与采样都按它） */
export function configuredEngines(env: NodeJS.ProcessEnv = process.env): ResolvedEngine[] {
  return ENGINE_IDS.map((id) => resolveEngine(id, env)).filter((engine) => engine.configured);
}

export function isEngineId(value: string): value is EngineId {
  return (ENGINE_IDS as readonly string[]).includes(value);
}
