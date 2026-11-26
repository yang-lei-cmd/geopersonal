# redfox-brand-platform-search

一个品牌词，一次查完红狐 8 个平台（B站 / 抖音 / 小红书 / 公众号 / 快手 / 头条 / 视频号 / 微博）的内容量与跨平台声量分布。

## 怎么跑

```bash
node scripts/search_brand.mjs "极氪"
node scripts/search_brand.mjs "极氪" --platforms B站,抖音
node scripts/search_brand.mjs "极氪" --json
```

- 环境：Node.js ≥ 18（用到内置 `fetch` 与 `AbortSignal.timeout`），无 npm 依赖
- Windows 控制台若中文乱码，先 `chcp 65001`
- `--help` 看全部参数

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `REDFOX_API_KEY` | 是 | 红狐 API Key，优先级最高 |
| `REDFOX_ENV_FILE` | 否 | 密钥文件路径，缺省 `E:\geo\geo-app\redfox-proxy\.env`；该文件里需有 `REDFOX_API_KEY=ak_xxx` |
| `REDFOX_BASE_URL` | 否 | 接口域名，默认 `https://redfox.hk` |
| `REDFOX_PLATFORM_GAP_MS` | 否 | 平台间隔，默认 500（可用 `--gap` 覆盖） |
| `REDFOX_PLATFORM_TIMEOUT_MS` | 否 | 单平台超时，默认 15000（可用 `--timeout` 覆盖） |

密钥不会被打印，输出里只出现「环境变量」或「本地文件」来源标识。

## 输出

默认终端表格，列：平台 / 状态 / 内容量 / 口径 / 占比 / 代码 / 耗时。`--json` 输出结构化结果，每平台含 `{platform, status, count, code, msg, latencyMs, sampled, includedInShare, share}`。

状态：`ok`（真实总数）· `sampled`（只有样本量）· `empty`（真零命中）· `quota`（积分不足）· `error` · `ratelimit`。

退出码：`0` 至少一个平台可判定；`1` 全部平台失败；`2` 参数 / 鉴权错误。

## 已知限制

- **快手 / 头条 / 微博只能取样本量**：这三个接口不返回总数，脚本只数当前页条数，明确标 `sampled` 且不参与占比。样本量只能说明「有内容」，不能代表平台总量。
- **单次全平台查询消耗 8 次额度**：每个平台一次请求，`--platforms` 缩小范围按平台数计费。
- **占比是相对值**：`log1p` 归一，只代表「在这几个平台内部的相对分布」，不是绝对声量。
- **平台间隔不能压太低**：低于 500ms 或并发请求会触发 3107「API Key 无效」误报。
- **积分不足会熔断 30 分钟**：状态记在 `.cache/quota-state.json`，该窗口内不再打这个平台。
- **头条样本数会浮动**：请求体无 size 字段，由平台默认分页决定（实测 8~9 条）。

更多细节：`SKILL.md`（用法与接口文档）、`references/endpoints.md`（端点表、业务码、踩坑）、`references/core_workflow.md`（执行流程与字段映射）。
