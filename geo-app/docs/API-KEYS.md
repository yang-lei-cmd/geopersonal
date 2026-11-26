# 多 AI 平台 API Key 获取指南

本系统的「一致性核对」要求 **≥2 条不同模型链路**。只有一条链路时闸口结论固定是「未做」（不是通过）。
每家都走 OpenAI 兼容接口，代码里只需填 `*_API_KEY`（默认 base/model 见 `lib/types.ts` 的 `ENGINE_DEFAULTS`）。

> 我不代注册账号（需要手机号/实名认证），下面是可以直接照着点的入口与关键参数。

---

## 1. 智谱 GLM —— 建议第一个配（有免费额度，最便宜）

| 项 | 值 |
|---|---|
| 注册入口 | https://open.bigmodel.cn/login |
| Key 页面 | https://open.bigmodel.cn/usercenter/apikeys |
| base | `https://open.bigmodel.cn/api/paas/v4` |
| model | `glm-4-flash`（免费档）/ `glm-4-air`（更稳） |

步骤：注册 → 手机号验证 → 「API Keys」→ 新建 → 复制 `xxxxxxxx.yyyyyyyy` 形式的密钥 → 填进 `.env.local`：

```
ZHIPU_API_KEY=你的key
```

可用性自检（PowerShell，中文用 UTF8 编码送出）：

```powershell
$body = @{ model="glm-4-flash"; messages=@(@{role="user"; content="回复 OK 两个字"}) } | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "https://open.bigmodel.cn/api/paas/v4/chat/completions" `
  -Headers @{ Authorization = "Bearer $env:ZHIPU_API_KEY" } `
  -ContentType "application/json; charset=utf-8" `
  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
```

---

## 2. 通义千问（阿里云百炼）—— 新用户有免费 token 额度

| 项 | 值 |
|---|---|
| 注册入口 | https://bailian.console.aliyun.com/ |
| Key 页面 | https://bailian.console.aliyun.com/?apiKey=1 （百炼控制台 → API-KEY） |
| base | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| model | `qwen-plus`（性价比）/ `qwen-turbo`（更快更便宜） |

步骤：阿里云账号（需实名）→ 开通「百炼大模型服务」→ 创建 API-KEY（`sk-…`）→ 填：

```
QWEN_API_KEY=sk-xxxx
```

注意：千问的 OpenAI 兼容路径必须带 `/compatible-mode/v1`，少了会 404。

---

## 3. Kimi（月之暗面 Moonshot）

| 项 | 值 |
|---|---|
| 注册入口 | https://platform.moonshot.cn/console |
| Key 页面 | https://platform.moonshot.cn/console/api-keys |
| base | `https://api.moonshot.cn/v1` |
| model | `moonshot-v1-8k`（最便宜）/ `kimi-k2-0905-preview`（更强） |

步骤：注册（手机号）→ 实名 → 「API Key 管理」→ 新建 → 填：

```
KIMI_API_KEY=sk-xxxx
```

新账号通常有少量赠送额度；没有赠送时最低充值即可，单次调用成本很低。

---

## 4. 豆包（火山方舟 Ark）

| 项 | 值 |
|---|---|
| 注册入口 | https://console.volcengine.com/ark |
| 开通 | 方舟控制台 → 「开通管理」→ 勾选 Doubao 系列模型 |
| Key 页面 | 方舟 → 「API Key 管理」 |
| base | `https://ark.cn-beijing.volces.com/api/v3` |
| model | **不是模型名，是「接入点 ID」**，形如 `ep-20250101-xxxxx` |

步骤：注册火山引擎 → 实名 → 开通方舟 → 创建推理接入点（选 `doubao-1.5-lite-32k` 之类便宜的）→ 复制接入点 ID → 填：

```
DOUBAO_API_KEY=你的key
DOUBAO_MODEL=ep-20250101-xxxxx
```

坑：直接写 `doubao-1.5-lite-32k-250115` 当 model 会报错，必须用接入点 ID。

---

## 5. DeepSeek（已在用，作为主链路）

| 项 | 值 |
|---|---|
| 注册入口 | https://platform.deepseek.com/ |
| Key 页面 | https://platform.deepseek.com/api_keys |
| base | `https://api.deepseek.com` |
| model | `deepseek-chat` |

---

## 配好之后

1. 至少填两家的 key（推荐 DeepSeek + 智谱：一主一辅，成本最低）。
2. 提交一次 `sampling.profile=baseline` 的诊断，看结果页「采样口径与一致性核对」卡：
   - `参与链路` 显示两条 → 闸口会真的判 `passed` / `rejected`；
   - 仍显示一条 → 检查该家 `*_API_KEY` 是否被 `.env.local` 读到（改完要重启服务）。
3. 调用量 = 题数 × 链路数 × R。默认 `3 题 × 2 链路 × R=3 = 18 次`；
   要出 SOP 上限口径（5 题 × R=10 = 100 次）时临时设 `GEO_SAMPLING_R=10`、`GEO_BASELINE_QUESTIONS=5`。
4. 内容平台来源分布默认关闭（`GEO_SOURCES_MODE=off`）——它才是唯一还按次扣积分的部分，
   需要「各平台品牌内容量」那张图时再设 `brand`（只查主品牌）或 `full`（含竞品）。
