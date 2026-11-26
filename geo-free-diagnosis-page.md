# GEO 免费诊断页 - 代码骨架与交互规范

> 版本：v1.0 | 更新：2026-11-23 | 适用：guizang-page-skill 生成单页 HTML 交付

---

## 项目结构

```
geo-free-diagnosis/
├── app/
│   ├── page.tsx                    # 首页：品牌名+官网+手机号表单
│   ├── api/
│   │   ├── submit/route.ts         # POST：入库+触发BullMQ任务
│   │   └── status/[id]/route.ts    # GET：轮询进度(status/progress/result)
│   └── result/[id]/page.tsx        # 结果页：SSR渲染完整报告
├── components/
│   ├── ui/
│   │   ├── Button.tsx
│   │   ├── Input.tsx
│   │   ├── Card.tsx
│   │   ├── Badge.tsx
│   │   └── Skeleton.tsx
│   ├── diagnosis/
│   │   ├── EngineStatusBadge.tsx   # 9引擎Logo+状态灯(成功/失败/排队)
│   │   ├── MentionGauge.tsx        # 提及率仪表盘(AntV G2径向进度)
│   │   ├── RankingTable.tsx        # 推荐位次表格(品牌/引擎/位次/变化)
│   │   ├── CompetitorTable.tsx     # 竞品对比表(品牌/提及率/情感/来源占比)
│   │   ├── SourceDistribution.tsx  # 引用来源分布(饼图/条形图)
│   │   └── EvidenceCarousel.tsx    # 原始回答截图轮播(左右箭头/键盘翻页)
│   └── layout/
│       ├── Header.tsx
│       └── Footer.tsx
├── lib/
│   ├── geo-scanner.ts              # 封装geo-analyzer skill调用
│   ├── redfox-mcp.ts               # 封装红狐MCP来源分析
│   ├── queue.ts                    # BullMQ/Upstash Redis任务队列
│   ├── db.ts                       # Supabase客户端+类型
│   ├── types.ts                    # 核心类型定义
│   └── utils.ts
├── styles/
│   └── globals.css                 # Tailwind + CSS变量(品牌色系)
├── public/
│   ├── engines/                    # 9引擎Logo SVG
│   └── favicon.ico
├── package.json
├── tsconfig.json
├── tailwind.config.ts
├── next.config.js
├── .env.example
└── README.md
```

---

## 核心类型定义

```typescript
interface DiagnosisRequest {
  brandName: string
  officialSite: string
  phone: string
  email?: string
}

interface DiagnosisJob {
  id: string
  request: DiagnosisRequest
  status: 'queued' | 'scanning' | 'completed' | 'failed'
  progress: { engine: string; status: 'pending' | 'running' | 'done' | 'error' }[]
  result?: DiagnosisResult
  createdAt: Date
  updatedAt: Date
}

interface DiagnosisResult {
  mentionRate: number                    // 整体提及率
  mentionRateByEngine: Record<string, number>
  rankingByEngine: Record<string, number> // 推荐位次
  competitors: CompetitorData[]
  sourceDistribution: SourceData[]
  evidence: EvidenceItem[]               // 原始回答+截图URL
  semanticAlignment: number              // 语义对齐度
  intentCoverage: IntentCoverageMatrix   // 5x7意图覆盖矩阵
}
```

---

## 关键交互流程

1. **用户填表提交** → `POST /api/submit` → 返回 `jobId`
2. **前端轮询** `GET /api/status/[jobId]` → 实时展示进度条+引擎状态灯
3. **完成后跳转** `/result/[jobId]` → SSR渲染完整报告(SEO友好)
4. **结果页底部CTA**：「获取深度诊断报告(¥999)」/「免费微信咨询(代运营)」

---

## 视觉规范（frontend-design原则）

| 规范项 | 取值 |
|--------|------|
| **品牌色** | `--brand-primary:#3B82F6` `--brand-secondary:#8B5CF6` `--brand-accent:#06B6D4` |
| **语义色** | `positive:#10B981` `warning:#F59E0B` `negative:#EF4444` `neutral:#6B7280` |
| **字体** | `Inter Variable` + `JetBrains Mono Variable`，仅5级字阶 |
| **布局** | 工作台密度，Card无圆角/1px边框/无阴影，分组间距+标题栏色块分层 |
| **动画** | 仅保留「扫描进度流式渲染」一个标志性时刻，其余零动画 |
| **响应式** | 1440/1024/768/375四断点，移动端卡片堆叠/图表简化模式 |

---

## 部署配置

| 服务 | 用途 | 关键配置 |
|------|------|----------|
| **Vercel** | 自动部署，Edge Functions跑API路由 | `vercel.json` 配置重写规则 |
| **Supabase** | PostgreSQL+Auth(手机号验证码可选)+Realtime | `SUPABASE_URL` `SUPABASE_ANON_KEY` |
| **Upstash Redis** | BullMQ队列，扫描任务异步化，支持重试/优先级 | `REDIS_URL` `REDIS_TOKEN` |
| **环境变量** | 见`.env.example` | `GEO_API_KEYS` `REDFOX_MCP_ENDPOINT` 等 |

---

## 复用现有能力

- **geo-analyzer skill**：调用豆包/Kimi/DeepSeek三引擎扫描
- **红狐MCP**：获取B站/抖音/小红书/公众号/微博来源分布
- **guizang-page-skill**：结果页也可复用生成静态HTML/PDF
- **frontend-design原则**：B端工作台视觉规范
- **mcp-integration**：外部服务集成模式