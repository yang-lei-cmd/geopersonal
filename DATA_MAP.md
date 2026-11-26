# 数据地图 · GEO（品牌 GEO 交付仓）

本仓存源码、知识库、交付物与报告。工具链、输出缓存、客户投放素材走统一数据根 `E:\data`，不入库。

## 统一数据根

| 路径（稳定入口） | 实际位置 | 内容 | 是否入库 |
| --- | --- | --- | --- |
| `E:\data\geo\tools` | `E:\geo\.tools`（junction，14.55 GB） | 本地工具链（浏览器/渲染/模型依赖） | 否 |
| `E:\data\geo\output` | `E:\geo\output`（junction，92 MB） | 交付包、截图、临时产物（选定的输出已另行入库） | 部分 |
| `E:\data\geo\website` | `E:\geo\website`（junction，66 MB） | 官网 / 自由诊断页 / 服务介绍页源码与静态资源 | 是（源码） |
| `E:\data\media\xuesaitong` | `E:\血塞通媒体`（junction，1.83 GB） | 客户投放素材与成片（04_视频生产与归档、website、.screenshots） | 否 |
| `E:\data\media\backup` | `E:\backup`（junction，25.4 GB） | 旧机迁移备份（AppData/Desktop/Models/ProgramData/Videos） | 否 |
| `<repo>\geo-app` | `E:\geo\geo-app` | Next.js 诊断站（pnpm）；`node_modules`、`.next`、`data` 已忽略 | 是（源码） |
| `<repo>\repo` | `E:\geo\repo` | Item Service（FastAPI + Alembic + 前端 + docker-compose）；`.env`、`node_modules` 已忽略 | 是（源码） |

## 规则

1. `.tools`、`node_modules`、`.next`、`.ima-cache`、`.spec-workflow`、`canvas`、`ima`、`gate`（含密钥）不进 git。
2. 客户素材与成片一律放 `E:\data\media\...`，仓库里只放脚本、清单与最终交付清单。
3. 交付报告（docx/pdf）与合同标准版按项目入库，放 `output/` 与 `knowledge_base/`。
4. 换机后用 junction 重建上表，仓库内相对路径不用改。

## 重建入口（新机器）

```powershell
New-Item -ItemType Directory -Force -Path E:\data\geo | Out-Null
New-Item -ItemType Junction -Path E:\data\geo\tools  -Target E:\geo\.tools
New-Item -ItemType Junction -Path E:\data\geo\output -Target E:\geo\output
```

## 相关仓库

- 加密币主线：`E:\deepseek harness\crypto-trader`（TideWatch 观澜）
- ETH 预测系统：`D:\crypto-prediction-system`
