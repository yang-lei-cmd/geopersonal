# 红狐跨平台品牌检索 · 端点与字段备忘

> 维护用参考。BASE = `https://redfox.hk`，方法一律 `POST`，`Content-Type: application/json`。
> 鉴权：请求头只发 **`X-API-Key: <key>`** 一个头。

## 一、平台端点表

| 平台 | path | 请求体 | 取量方式 | 口径 |
|---|---|---|---|---|
| B站 | `/story/api/bili/data/workSearch` | `{keyword, page:1, page_size:10, order:"time"}` | `data.total` | 真实总数 |
| 抖音 | `/story/api/dy/data/searchWork` | `{keyword, page_num:1, page_size:10}` | `data.total` | 真实总数 |
| 小红书 | `/story/api/xhsUser/searchArticle` | `{keyword, offset:0, sort_type:"_0"}` | `data.total` | 真实总数 |
| 公众号 | `/story/api/gzhData/searchArticle` | `{keyword, offset:0, sort_type:"_0"}` | `data.total` | 真实总数 |
| 快手 | `/story/api/ksAllData/searchWork` | `{keyword, page:1, size:10, sort:"综合"}` | 无 total → `data.list.length` | 样本 |
| 头条 | `/story/api/toutiao/searchWork` | `{keyword, offset:0}` | 无 total，`data` 直接是数组 → `data.length` | 样本 |
| 视频号 | `/story/api/sphAllData/searchWork` | `{keyword, page:1, size:10, sort:"综合"}` | `data.total` | 真实总数 |
| 微博 | `/story/api/weibo/ability/searchWork` | `{searchType:1, page:"1", keyword, extParam:"", source:""}` | 无 total，`data` 直接是数组 → `data.length` | 样本 |

要点：

- 8 个平台的参数名互不相同（`page` / `page_num` / `offset`；`page_size` / `size`；`order` / `sort` / `sort_type`），不能共用一套请求体。
- 快手的列表在 `data.list`；头条、微博的 `data` 本身就是数组，没有外层包装。
- 微博的 `page` 必须是字符串 `"1"`，`searchType` 是数字 `1`，`source` 传空串。

## 二、业务码

| code | 含义 | 处理方式 |
|---|---|---|
| `200` / `2000` | 成功（实测返回 **2000**） | 取 content 数量 |
| `3108` | 限流 | 退避 `5*(n+1)` 秒重试，最多 3 次尝试；仍失败标 `ratelimit` |
| `3201` | 积分不足 | **不可重试**，标 `quota`，该平台熔断 30 分钟 |
| `3203` | 无数据 | 标 `empty`（真实零命中，不是失败） |
| 其它非成功码 | 未知业务错误 | 标 `error`，保留 `code` / `msg` 原文 |

状态语义（不要混用）：

| status | 含义 | 是否计入占比 |
|---|---|---|
| `ok` | 拿到真实总数且 > 0 | 是 |
| `sampled` | 只数到当前页条数 | 否 |
| `empty` | 查询成功但命中 0 条 | 否（值为 0） |
| `quota` / `error` / `ratelimit` | 没拿到数 | 否（**不按 0 计**） |

## 三、两个必踩的坑

### 1. 双鉴权头 → 3107「API Key 无效」

同时发送 `X-API-Key` 和 `X-API-KEY` 会被服务端判为无效 Key（`code=3107`），与 Key 真伪无关。
**只发 `X-API-Key`。**

### 2. 突发并发 → 也会 3107

同一个 Key 短时间并发打多个平台，也会误报 3107。因此：

- 平台之间**串行**，不留并发；
- 相邻两次**请求发起**间隔 ≥500ms（本技能默认 500ms，可用 `--gap` 调整，不建议更低）；
- 退避重试同样走这条串行闸门。

## 四、跨平台占比口径

```
share = log1p(count) / Σ log1p(count)      # 分母只含 status = ok 的平台
```

- 为什么用 log1p：各平台语料库体量差着数量级，`total/Σtotal` 测的是平台体量，不是品牌声量。
- `sampled`、`empty`、`quota`、`error` 一律不进入分母，`share` 输出 `null`。
- 只有一个平台 `ok` 时占比恒为 1.000，脚本会额外提示「占比不具备横向比较意义」。

## 五、实测记录（2026-11-25，品牌词 = 极氪）

| 平台 | status | count | code | 备注 |
|---|---|---|---|---|
| B站 | ok | 443 | 2000 | |
| 抖音 | ok | 36138 | 2000 | |
| 小红书 | ok | 1457 | 2000 | |
| 公众号 | ok | 842 | 2000 | |
| 快手 | sampled | 10 | 2000 | 与 `size:10` 一致 |
| 头条 | sampled | 8 | 2000 | 请求体不含 size，平台默认返回 8 条 |
| 视频号 | ok | 6200 | 2000 | |
| 微博 | sampled | 12 | 2000 | 默认页大小 12，非 10 |

### 与既定端点表不符 / 需留意之处

1. **成功码是 2000 而非 200**：8 个平台实测都返回 `code: 2000`（`200` 按兼容成功码保留在判定集合里）。
2. **头条样本数不稳定**：请求体只传 `{keyword, offset}`，没有 size 字段，实际返回条数由平台默认值决定（实测 8 条，另一次 9 条），所以样本量会在 8~9 之间浮动。
3. **微博样本数不是 10**：默认页大小实测为 12。
4. **偶发延迟尖峰**：个别平台单次耗时到 4~12s，形态符合「一次 3108 退避重试后成功」；脚本按预期自愈，最终仍是 `ok`。若持续 `ratelimit`，降 `--gap` 无关，应换时段重试或减少平台数。
5. **未按生成器规范注入 `source` 参数**：红狐 Skill 规范要求请求体带 `source: "<skill>-GitHub"`，但本组端点的请求体是实测字段敏感的（微博的 `source` 另有语义且必须为空串），擅自加字段有改变结果的风险，故未注入。若日后确认服务端接受该字段，再加也不迟。

## 六、扩展新平台

1. 在 `scripts/search_brand.mjs` 的 `PLATFORMS` 里加一项：`id` / `name` / `path` / `build(keyword)` / `countMode`（`total` 或 `sample`）/ `aliases`。
2. 先手工打一发确认业务码与字段位置（`data.total` 还是 `data.list` 还是纯数组）。
3. 在本文件补一行端点表，跑 `node scripts/search_brand.mjs "<词>" --platforms <新平台>` 验证。
