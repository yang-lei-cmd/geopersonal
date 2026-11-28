# -*- coding: utf-8 -*-
"""对主方案 v1.0 打三处补丁：引擎数量 5->7（已落地标注）、测试文件数更正、LTV 口径重算。"""
import io, sys, re

P = r"E:\geo\output\geo_upgrade_2026-11\GEO项目三维提升方案_v1.md"
s = io.open(P, encoding="utf-8").read()
orig = s

# ---- 补丁 1：现状表 5 家 -> 7 家 ----
s = s.replace(
    "| **geo-dx 诊断内核** | Next.js 15.5.29 / TS，**5 家 AI 引擎直连**",
    "| **geo-dx 诊断内核** | Next.js 15.5.29 / TS，**7 家 AI 引擎直连**",
)
s = s.replace(
    "| 5 家引擎 | `E:\\geo\\geo-dx\\lib\\engines.ts:15-61` |",
    "| 7 家引擎 | `E:\\geo\\geo-dx\\lib\\engines.ts:15-61` |",
)
s = s.replace(
    "| 5 个出网白名单 | `E:\\geo\\geo-dx\\lib\\egress.ts`、`README.md` §三 |",
    "| 7 个出网白名单 | `E:\\geo\\geo-dx\\lib\\egress.ts`、`README.md` §三 |",
)

# ---- 补丁 2：缺口③ 标注已落地 ----
anchor = "结果：在一张「支持平台」对比表上，我们**直接输给竞品**，而且输的正是客户最在意的两个。"
landed = anchor + """

**本项已落地（2026-11-27）**：`lib\\engines.ts` 已补 `wenxin`（千帆 `qianfan.baidubce.com/v2`，`ernie-4.0-8k`）与 `yuanbao`（混元 `hunyuan.tencentcloudapi.com/v1`，`hunyuan-turbos-latest`），`lib\\types.ts:13` 的 `ENGINE_IDS` 扩到 7，`lib\\egress.ts` 白名单同步加这两个主机，`README.md` 的口径段已同步改为 7 家。

验证：`lint`（含 `tsc --noEmit`）exit=0，出网闸门扫描 41 个文件、8 处 URL 字面量；`test` 76/76 pass。两个新引擎当前 `configured=false`，需配 `WENXIN_API_KEY` / `YUANBAO_API_KEY` 才能真跑。

两个遗留风险，别当它已经完成：①混元端点 `hunyuan.tencentcloudapi.com` 无 key 未联网实测，腾讯另有 `api.hunyuan.cloud.tencent.com` 的 OpenAI 兼容写法，代码留了 `YUANBAO_API_BASE` 覆盖口子；②`tests\\egress.test.mts:5` 那条断言仍只循环 5 个旧 host（它没断言「引擎数=5」，所以不影响通过），新引擎目前只被运行时 verify 覆盖。"""
if anchor in s:
    s = s.replace(anchor, landed, 1)
else:
    print("WARN: 缺口③锚点未命中")

# ---- 补丁 3：LTV 段落重算 ----
old_ltv = """**关键定价逻辑**：我们把「诊断 ¥10,000」降成「单次 ¥3,800」，看起来是降价，但**用订阅把 LTV 拉长**：

- 老模型：一个客户一辈子买 1 次 ¥10,000（≈95% 毛利，毛利 ¥9,500）
- 新模型：进免费池 → 30% 转单次 ¥3,800（毛利 ~92%，¥3,500）→ 其中 40% 转月度 ¥2,980/月，平均留存 8 个月（毛利 ~85%，¥20,260）
- **单客户 LTV 从 ¥9,500 → 约 ¥23,760**，且**获客成本被免费入口压到接近 0**"""

new_ltv = """**关键定价逻辑**：把「诊断 ¥10,000」降成「单次 ¥3,800」，看起来是降价，实际是用订阅把 LTV 拉长。但这段原稿算错过一次，现在按真实成本结构重算：

- 老模型：一个客户一辈子买 1 次 ¥10,000，扣 19 人时交付成本后贡献 **¥9,500**
- 新模型第一层：免费池 → 30% 转单次 ¥3,800，扣交付成本后单次贡献 **¥1,799（47.3%）**
- 新模型第二层：已购单次客户里 40% 转月度 ¥2,980/月，月贡献 ¥1,959，两个月回本，测算留存按 8 个月计
- **已购单次客户 LTV ¥4,934；折算到单条免费线索的期望值 ¥1,480**

原稿把 3,500 + 20,260 直接相加得 ¥23,760，漏掉了 30% 与 40% 两道转化率——按原稿自己的转化率应是 ¥11,604，按真实成本结构是 ¥4,934。数字变小了，账反而更硬：**单条免费线索第一次有了价格**（老模型根本没有线索池），获客成本被免费入口压到接近 0，而且收入是可重复的。

还有一个必须一起改的事：**计价单位定成「调用次数」，不按提及率百分比收费**。理由只有一条最要命——分母可换。换一套简单题面，数字就上去了；168 次采样下 1 个百分点约 1.68 条回答，Wilson 区间 ±7 点，客户付钱买的「涨 5 个点」可能只是随机波动。按点收费还会逼交付团队删难题，而且和合同第 9.1 条「不保证结果」直接打架。"""

if old_ltv in s:
    s = s.replace(old_ltv, new_ltv, 1)
else:
    print("WARN: LTV 段落锚点未命中")

# ---- 补丁 4：LTV 表格行 ----
s = s.replace(
    "| 单客户 LTV | ¥9,500（毛利） | ¥23,760（毛利，含订阅） |",
    "| 单客户 LTV | ¥9,500（毛利） | ¥4,934（已购单次客户，含订阅；单条免费线索期望 ¥1,480） |",
)

if s == orig:
    print("NO CHANGE")
else:
    io.open(P, "w", encoding="utf-8", newline="\n").write(s)
    print("PATCHED", len(orig), "->", len(s))

# 自检
for kw in ["¥23,760", "5 家 AI 引擎直连", "10 个测试文件"]:
    print(f"残留 {kw!r}: {s.count(kw)}")
