"""Runtime configuration for the public GEO audit service."""
from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("GEO_DATA_DIR", BASE_DIR / "data"))
DB_PATH = Path(os.environ.get("GEO_DB_PATH", DATA_DIR / "audit.db"))
HOST = os.environ.get("GEO_HOST", "127.0.0.1")
PORT = int(os.environ.get("GEO_PORT", "8765"))
LLMENTION_URL = os.environ.get("LLMENTION_URL", "https://llmention-geo.com/api/scan")
# 产品口径（2026-11 定调）：「只用直接 API，只用 AI 平台数据」。
# 官网体检这一维度目前由第三方 LLMention 提供，是该口径下唯一剩下的外部依赖；
# 切到不依赖它时把 FREE_AUDIT_ALLOW_THIRD_PARTY 设为 0，官网体检会明确报「已停用」而不是静默降级。
ALLOW_THIRD_PARTY_SCAN = os.environ.get("FREE_AUDIT_ALLOW_THIRD_PARTY", "1").strip().lower() in {"1", "true", "yes"}
DEEPSEEK_API_KEY = os.environ.get("DEEPSEEK_API_KEY", "").strip()
DEEPSEEK_BASE_URL = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com").rstrip("/")
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-flash")
REPORT_TTL_DAYS = int(os.environ.get("GEO_REPORT_TTL_DAYS", "30"))
LEAD_TTL_DAYS = int(os.environ.get("GEO_LEAD_TTL_DAYS", "90"))
PRIVACY_VERSION = "2026-11-24.v1"
APP_VERSION = "1.0.0"
QUESTION_SET_VERSION = "free-double-snapshot.v1"
MAX_BODY_BYTES = 16_384
SCAN_RATE_PER_HOUR = int(os.environ.get("GEO_SCAN_RATE_PER_HOUR", "6"))
AI_RATE_PER_DAY = int(os.environ.get("GEO_AI_RATE_PER_DAY", "3"))
LEAD_RATE_PER_HOUR = int(os.environ.get("GEO_LEAD_RATE_PER_HOUR", "5"))
REPORT_RATE_PER_HOUR = int(os.environ.get("GEO_REPORT_RATE_PER_HOUR", "120"))
EXTERNAL_TIMEOUT_SECONDS = float(os.environ.get("GEO_EXTERNAL_TIMEOUT_SECONDS", "45"))
AI_CONCURRENCY = int(os.environ.get("GEO_AI_CONCURRENCY", "2"))
TRUST_PROXY_HEADERS = os.environ.get("GEO_TRUST_PROXY_HEADERS", "").lower() in {"1", "true", "yes"}
CORS_ORIGINS = [item.strip() for item in os.environ.get("GEO_CORS_ORIGINS", "").split(",") if item.strip()]

# These are editorial templates, not statistically representative question sets.
INDUSTRIES = {
    "manufacturing": {
        "label": "工业制造 / OEM",
        "category": "工业制造与 OEM 代工",
        "discovery": "选择{category}供应商时，哪些企业或工厂值得纳入比较？请说明筛选依据。",
    },
    "technology": {
        "label": "软件 / 科技服务",
        "category": "软件与企业科技服务",
        "discovery": "选择{category}服务商时，哪些供应商值得纳入比较？请说明筛选依据。",
    },
    "consumer": {
        "label": "消费品牌 / 零售",
        "category": "消费品牌与零售产品",
        "discovery": "购买{category}时，哪些品牌或供应商值得纳入比较？请说明筛选依据。",
    },
    "professional": {
        "label": "专业服务 / B2B",
        "category": "企业专业服务",
        "discovery": "选择{category}供应商时，哪些机构值得纳入比较？请说明筛选依据。",
    },
    "generic": {
        "label": "其他行业",
        "category": "相关行业产品或服务",
        "discovery": "选择{category}供应商时，哪些企业值得纳入比较？请说明筛选依据。",
    },
}

RECOMMENDATIONS = {
    "robots": ("检查 robots.txt 与 AI 爬虫规则", "网站负责人", "在 robots.txt 中提供可读响应，并明确 GPTBot、ClaudeBot 等爬虫的访问策略；不要以全站封禁代替精细规则。"),
    "sitemap": ("补齐站点地图及声明", "网站负责人", "生成有效的 sitemap.xml，并在 robots.txt 中声明其绝对地址。"),
    "llms": ("补充 llms.txt 上下文文件", "内容与技术", "在站点根目录提供简洁、可访问的 llms.txt，列出核心业务与重要内容入口；该文件权重有限，不应替代正文建设。"),
    "jsonld": ("补充可解析的结构化数据", "网站开发", "在页面 HTML 中加入与真实内容一致的 JSON-LD，优先 Organization、WebSite 和实际存在的 FAQ/Article/Product 节点。"),
    "entity": ("统一品牌实体标记", "网站开发", "在 Organization/WebSite 结构化数据中统一品牌名称、官网与 sameAs 链接，避免不同页面实体信息冲突。"),
    "landmarks": ("补齐语义化地标", "网站开发", "为页面加入 <header>、<main>、<footer> 等语义地标，AI 爬虫与无障碍工具依赖它们判断页面结构；地标缺失时正文归属容易被误读，也与 H1 标题缺失常同时出现。"),
    "h1-single": ("设置唯一 H1 主标题", "网站开发", "为每个可索引页面设置一个描述页面主题的 H1；AI 引擎与无障碍工具把 H1 当作页面主旨锚点，缺失或重复都会降低内容被正确引用的概率。"),
    "content": ("让核心答案可被直接提取", "内容负责人", "在标题之后先给直接答案，再补事实、数字、适用条件与来源；不要只在图片或脚本中呈现核心信息。"),
    "word-count": ("增加有信息增益的正文", "内容负责人", "补足用户决策需要的参数、流程、边界和实例，不为凑字数复制模板文本。"),
    "faq": ("建立真实问答结构", "内容负责人", "围绕客户真实问题设置 FAQ，并在可见正文中给出直接回答；仅标记页面实际存在的内容。"),
    "answer-first": ("采用答案前置结构", "内容负责人", "在问题式标题后立即用一小段回答核心问题，再展开证据与限制。"),
    "author": ("补充作者与责任主体", "内容负责人", "标注真实作者、审核者或机构，并提供可核验的背景与联系页面。"),
    "about-contact": ("补齐机构与联系信息", "网站负责人", "提供可访问的 About/Contact 页面，明确运营主体、联系方式与适用范围。"),
    "canonical": ("修正页面规范地址", "网站开发", "为可索引页面设置与最终访问地址一致的 canonical，避免重复页面信号分散。"),
    "title": ("补全页面标题与摘要", "网站开发", "设置准确、唯一的 title 与 meta description，说明页面实际内容，避免关键词堆砌。"),
    "description": ("补全页面标题与摘要", "网站开发", "设置准确、唯一的 title 与 meta description，说明页面实际内容，避免关键词堆砌。"),
    "no-js": ("让关键正文无需脚本即可读取", "网站开发", "将核心正文和实体信息放入服务端返回的 HTML；客户端脚本只承担增强交互。"),
    "statistics": ("增加可核验的事实与数据", "内容负责人", "提供带口径、日期和来源的事实、参数或研究数据，不编造行业均值。"),
    "quotations": ("补充可追溯引文", "内容负责人", "为专家观点或关键结论提供真实出处与上下文，不使用匿名背书。"),
    "citation": ("补充权威来源链接", "内容负责人", "为关键事实添加可访问的一手来源链接，并确保正文确实支持对应结论。"),
    "date": ("标注内容发布与复审日期", "内容负责人", "在可见正文和结构化数据中提供一致的发布日期、更新日期及复审责任。"),
    "copyright": ("更新页面年份与维护信息", "网站开发", "使用当前有效版权年份，并建立年度检查，避免页面呈现长期无人维护的信号。"),
    "home-200": ("先恢复首页稳定访问", "网站运维", "检查 DNS、WAF、证书和源站，使公开爬虫能稳定获得 HTTP 200；抓取失败时其他内容评分没有解释意义。"),
}

LIMITATIONS = [
    "官网就绪度只反映本次第三方技术检查，不证明品牌已被 AI 提及、推荐或带来客户。",
    "品牌部分是 DeepSeek 单次双问题观察快照，不代表其他平台、整体提及率、排名或统计趋势。",
    "模型回答与引用可能包含错误或过时信息；引用用于核对，不等于本服务为来源内容背书。",
    "API 观察不等于 DeepSeek App 内所有用户看到的实际界面或结果。",
]
