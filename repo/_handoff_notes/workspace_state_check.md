# E:\geo 工作区状态核查报告（要点版）

**核查时间**：2026-11-25 13:06–13:27 GMT+8（只读调研，未改动除本报告外的任何文件）
**核查人**：agent-2（由 lead 委托）
**说明**：本报告为 800 字内要点版；细节待补。

---

## 1. Git 仓库与状态

- 全工作区**只有一个 git 仓库**：`E:\geo\.git`（工作区根）。`E:\geo\repo\` 下**没有独立 `.git`**（`Test-Path` = False），repo 目录本身是根仓库的未跟踪内容（`git status` 显示 `?? ./` 相对 repo 目录）。
- 当前分支：`feature-geo-delivery-standard`；另有 `main`、`archive/full-knowledge-base`（与远端 `origin/main`、`origin/archive/full-knowledge-base` 对应，remote = `https://github.com/yang-lei-cmd/geopersonal.git`）。
- HEAD = `219039e chore: normalize .gitignore to UTF-8 (no BOM) + LF for byte-stable hashing`，与 `main` HEAD 相同；`main` 与 feature 分支无提交分叉（feature 尚未提交任何新 commit，仅工作区改动）。
- **工作区不干净**（相对 HEAD `219039e`）：
  - 已跟踪文件 3 处修改（均未提交）：
    - `.gitignore`：+6 行（`!.env.example`、`.tools/`、`website/free-audit/data/`、`*.db*` 忽略规则）
    - `knowledge_base/client_acquisition.md`：+30 行「Cold Email Template V2（GEO 2.0 话术）」，来源注明为 `E:\geo\ima\11.24\f940c34c2d89a26f77fbfd5ba4d1b416.jpg` OCR
    - `knowledge_base/guides/geo_service_delivery_sop.md`：±96 行，把「4.3 实施时间表模板（4周Sprint）」改写为「标准化六步实施法（对标讯灵 AI Claw3.0 四步法）」，来源注明为 `E:\geo\ima\11.24\2ad90541afb213437d19c19061971454.jpg` OCR
  - 未跟踪内容量大：`repo/`、`gate/`、`knowledge_base/references/`、`output/`、`ima/`、`canvas/`、`website/`、`GEO合同标准版/`、`eng_handoff*.md`、`*.py/*.js/*.ps1` 若干、`test.docx`、`GEO_分析报告.docx/.pdf`、`品牌AI提及监测_客户确认表.html` 等。
  - `git stash list` 为空。

## 2. 目录核查

| 路径 | 现状 |
|---|---|
| `E:\geo\repo\backend` | 存在：`.venv/`、`alembic/`、`app/`、`tests/`、`uv.lock`；`alembic/`、`tests/` 最近改动 2026/11/22 23:xx（11-21 后有新动作） |
| `E:\geo\repo\frontend` | 存在：`node_modules/`（11-21 装）、`dist/`（有构建产物）、**`data/` 目录存在但为空——obs-log 未生成**；`public/`、`src/` 11-21 后未见改动 |
| `E:\geo\repo\.env` | 15 行，APP_NAME/POSTGRES/REDIS/CELERY，**无 GATE_API_KEY/SECRET**（与旧交接一致） |
| `E:\geo\knowledge_base\` | 完整；`client_acquisition.md`、`guides/`、`references/` 在 11-24 有新增/修改 |
| `E:\geo\gate\.env` | 存在（127 字节），`GATE_API_KEY` 与 `GATE_API_SECRET` 两行**均存在且值非空**（未读值）；`gate/.gitignore` 13 字节 |
| `E:\geo\canvas\` | 仅 `session-ba0b7ce8…` 一个会话（11-21 19:3x–19:5x 生成） |
| `E:\geo\ima\` | 11-23/11-24 下载：`11.23.pdf`、`讯灵.pdf`、`11.24\` 子目录含河信GEO PPT、豆包截图、多张 jpg（讯灵/河信 OCR 来源） |
| `E:\geo\output\` | 11-24~25 新增：`geo_wenshi\`（问石传媒 GEO 基线报告/90天执行方案/跨平台横评/成本测算 + 修正后「人味版」md）、`可信GEO独立验收与媒体合作包\`（docx/xlsx×7 + 使用指引）、根 `DELIVERABLES.md`（v1.1 索引，含「旧 PDF 不得递出、修正候选版待独立验证」等状态） |
| `E:\geo\.spec-workflow\` | 11 个 spec 目录；最新 `trusted-geo-acceptance-pack`（11-24 22:18–23:58，research 两篇 + gen 脚本 4 个 + verify_all.py） |

## 3. 11-24/11-25 新文件

- `E:\geo\install-plugin-dsh-humanizer-zh.ps1`（11-25 09:13，4553 B）：手工终端用的安装脚本——把 DSH 插件 `dsh-humanizer-zh`（LeonRoxie/dsh-humanizer-zh，中文去 AI 味 skill）装进 `C:\Users\linqi\.dsh\profiles\<profile>`（默认 headless），含备份、git openssl backend 强制（绕开 schannel SEC_E_NO_CREDENTIALS）、`dsh plugin add` 回退 npm 同名包、bundle 层注册与自检。**用途：因 agent 终端被沙箱限制在 E:\geo、无审批通道，此脚本由用户在普通终端执行**。
- `E:\geo\output\`：11-24 晚~11-25 凌晨产出，内容见上表；`DELIVERABLES.md` 表明当前处于「修正候选版 proposed、待独立验证批准后才能递出」状态。
- 其他 11-24 新增：`ocr_1124.py`、`run_analyze.py`、`run_search.py`、`verify_toolchain.{ps1,bat}`、`knowledge_base\references\`（新目录）、`ima\11.24\` 子目录。

## 4. 构建/运行痕迹

- `repo/frontend/node_modules`：存在（11-21 安装）。
- `repo/backend/.venv`：存在。
- 进程（只列存在，未杀）：node×12（pm2 守护、npx tradingview-mcp/agent-search-mcp、DSH desktop profile 的 billion-context 18787、WorkBuddy edge-sync）；python×4 + pythonw×2（workbuddy 看门狗/交易脚本、ai-butler-memory-mcp、redfox-mcp、`python -m web.app` PID 30268）——**`web.app` 属 WorkBuddy 项目（F:\HRSoftstore），与 E:\geo 无关；未发现 E:\geo 的前后端服务在跑**。

## 5. obs-log / 千智 / Gate 对照（旧交接 P1/P3）

| 旧项 | 现状 |
|---|---|
| P1 obs-log 生成（`repo/frontend/data/obs-log/`） | **仍未生成**；`repo/frontend/data/` 目录在 11-21 15:50 已创建但为空，无 obs-log 子目录与文件 |
| P3 千智 AI 试点（千智千行） | 仍无「千智」实体文件（与 11-21 结论一致，eng_user_msgs 137 条亦无该词） |
| Gate | `E:\geo\gate\.env` 的 KEY/SECRET **仍在（非空）**；gate-cli 安装情况未重验（本机 `C:\Users\linqi\AppData\Local\gate-cli\` 未查） |

## 6. 风险点与疑问

1. **大量未跟踪文件 + 3 处未提交跟踪改动**：11-24 的知识库改写（OCR 来源）与 .gitignore 补充均未 commit，`repo/`、`gate/`、`output/` 等全部游离在 git 外；建议后续会话先补提交或明确忽略策略。
2. **feature 分支无新提交**：`feature-geo-delivery-standard` 与 `main` 同 HEAD，分支名暗示的「交付标准」工作实际只落在未提交改动里。
3. `output\DELIVERABLES.md` 声明旧版 `成都问石_GEO品牌诊断报告_v1.pdf` 不得递出、修正候选版待独立验证——跨会话继承时需沿用该约束。
4. `install-plugin-dsh-humanizer-zh.ps1` 是给用户手工跑的（agent 沙箱无法写 `C:\Users\linqi\.dsh`）；该插件是否已装成功**无法从工作区判断**。
5. `python -m web.app`（PID 30268）来源路径未确认，与 E:\geo 无直接证据关联，仅记录存在。

## 7. 工作区布局（三层深度，要点）

```
E:\geo
├─ .git/（根仓库，唯一仓库；HEAD 219039e；branch feature-geo-delivery-standard）
├─ .spec-workflow/（11 个 spec；最新 trusted-geo-acceptance-pack 11-24）
├─ repo/（backend: .venv/alembic/app/tests+uv.lock | frontend: node_modules/dist/data(空)+src | .env 15行无Gate凭证）
│   └─ _handoff_notes/（本目录，含旧文件与本报告）
├─ knowledge_base/（11 目录 9 md；client_acquisition/guides 11-24 改；references/ 新增）
├─ gate/（.env KEY+SECRET 非空 + .gitignore）
├─ output/（11-24~25：geo_wenshi 交付物 + 可信GEO验收包 + DELIVERABLES.md）
├─ ima/（11-23/24 下载：讯灵.pdf、河信GEO PPT、豆包截图）
├─ canvas/（session-ba0b7ce8 画布数据）
├─ website/、GEO合同标准版/、00_foundations/、00_home/（11-19/20 存量）
└─ 根层脚本/文档：install-plugin-dsh-humanizer-zh.ps1、eng_handoff*.md、GEO_分析报告.docx/pdf、
    geo-service-intro.{html,pdf}、geo-free-diagnosis-page.*、品牌AI提及监测_客户确认表.html 等
```
