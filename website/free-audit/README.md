# GEO 健康度扫描落地页 — 部署指南

## 一、项目结构

```
E:\geo\website\free-audit\
├── index.html          ← 主页面（纯静态，直接双击或用任意 HTTP 服务即可）
├── app.py              ← 可选后端（如需 PDF 导出或数据持久化）
├── templates\
│   ├── index.html      ← Jinja2 模板副本
│   └── pdf_report.html ← PDF 报告模板
└── reports\            ← 扫描结果 JSON 存储目录
```

## 二、快速启动（三种方式）

### 方式 A：纯静态模式（推荐，零依赖）
```powershell
# 直接双击 index.html 在浏览器打开
# 或通过任意 HTTP 服务器：
python -m http.server 8080 --directory E:\geo\website\free-audit
# 访问 http://localhost:8080/index.html
```

**原理**：前端直接调用 LLMention 公开 API（CORS 允许），无需后端。

### 方式 B：FastAPI 后端模式（已验证通过）
```powershell
cd E:\geo\website\free-audit
python proxy.py
# 访问 http://localhost:8765/
```
代理功能：转发 LLMention API 请求，解决浏览器 CORS 限制。

### 方式 C：生产部署
将 `index.html` 部署到任何静态托管平台：
- GitHub Pages / Vercel / Netlify
- 企业内部 Web 服务器
- Nginx/Apache 静态文件服务

## 三、核心功能

| 功能 | 说明 |
|------|------|
| 域名输入 | 支持带/不带 https:// 前缀的域名 |
| 实时扫描 | 调用 LLMention API，10-30 秒完成 40 项检查 |
| 分数展示 | 百分制 + A-F 等级 + 颜色编码 |
| 12维度分析 | 每个维度的得分、权重、评级 |
| 问题清单 | Top 10 失败项 + 修复链接 |
| 竞品对比 | 自动插入被测域名到对比表格 |

## 四、LLMention API 参数

```
GET https://llmention-geo.com/api/scan?domain={域名}
GET https://llmention-geo.com/api/scan?domain={域名}&brief=1   # 精简版(~300字节)
GET https://llmention-geo.com/api/scan?domain={域名}&scope=site # 全站扫描(含sitemap)
```

- 无密钥、无注册、无存储
- 限流：~20次/分钟/IP
- 完整文档：https://llmention-geo.com/zh/api-docs/

## 五、数据流

```
用户输入域名 → JavaScript fetch() → LLMention API → JSON响应 → 渲染DOM
                ↑
         (CORS允许，无需后端代理)
```

## 六、后续扩展方向

1. **PDF 导出**：集成 jsPDF 或后端用 ReportLab 生成
2. **批量扫描**：CSV 导入多个域名，一次性出报告
3. **历史记录**：LocalStorage 保存扫描历史
4. **邮件发送**：结果发送到用户邮箱（需后端）
5. **自定义品牌**：替换 logo、配色、CTA 文案

## 七、关键文件路径

| 文件 | 用途 |
|------|------|
| `index.html` | 主页面（可直接使用） |
| `test_scan.py` | 测试脚本（可跑批量扫描验证） |
| `competitor_scores.json` | 竞对基准数据 |
| `DEPLOY.md` | 本部署文档 |

## 八、竞品基准数据（已验证）

| 服务商 | GEO分数 | 等级 | 年费 |
|--------|---------|------|------|
| 讯灵AI | 8 | F | ¥12,800起 |
| 矩擎GEO | 80 | B | ¥7,500起 |
| 智推时代 | 81 | B | ¥117,600起 |
| Geolix.ai | 83 | B | 商务报价 |
| SeenFor | 80 | B | 免费检测 |
| PONT AI | 76 | C | — |

*数据来源：LLMention API 2026-11-20 实际扫描*
