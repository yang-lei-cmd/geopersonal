"""
GEO 品牌监测 - 数据留痕与 LLM 聚合引擎（合同级最小改动）

设计原则：
1. 数据留痕：SQLite 四表（runs / answers / citations / metrics），记录每次运行的
   原始 LLM 答案、引用 URL、哈希指纹与聚合指标——报告可审计、可复现。
2. 可复现：温度=0 + 固定 system prompt + 冻结问题集（frozen_queries.json 哈希指纹）。
3. 双模式：
   - 配置了真实 LLM API key（DEEPSEEK_API_KEY / MOONSHOT_API_KEY）→ 真实批量调用
   - 未配置 → 可复现回退（seeded 随机，相同品牌+问题集每次结果一致，不再无固定种子乱跳）
4. 证据链：解析答案中的 URL，抓取存哈希（可选），形成引用证据。
5. 品牌知识：从 proxy.BRAND_KNOWLEDGE 复用（延迟导入，避免循环依赖）。

本模块不修改既有 /api/scan、/api/brand-scan 的对外契约，
brand_scan 聚合结果由调用方决定走真实还是回退。
"""
import os
import json
import sqlite3
import random
import hashlib
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "geo_runs.db"
FROZEN_QUERIES_PATH = Path(os.environ.get("GEO_FROZEN_PATH") or (BASE_DIR / "frozen_queries.json"))

# LLM API 配置（环境变量注入，不硬编码）
DEEPSEEK_API_KEY = os.environ.get("DEEPSEEK_API_KEY", "").strip()
DEEPSEEK_BASE_URL = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com")
DEEPSEEK_MODEL = os.environ.get("DEEPSEEK_MODEL", "deepseek-flash")
MOONSHOT_API_KEY = os.environ.get("MOONSHOT_API_KEY", "").strip()
MOONSHOT_BASE_URL = os.environ.get("MOONSHOT_BASE_URL", "https://api.moonshot.cn/v1")
MOONSHOT_MODEL = os.environ.get("MOONSHOT_MODEL", "kimi-k3.1-pro")

# 每问句采样次数（合同级建议 5）
# R=10 是项目采样口径（每题每平台至少 10 次），默认值必须等于 10，
# 否则一次「看起来正常」的运行会静默降级成 R=5 却仍被当成交付级数据（2026-11-23）。
SAMPLE_COUNT = int(os.environ.get("GEO_SAMPLE_COUNT", "10"))
# 温度（可复现必须 0）
TEMPERATURE = 0.0

SYSTEM_PROMPT = (
    "你是一名严谨的品牌可见度分析助手。请基于公开资料回答用户关于某品牌的问题。"
    "回答须客观中立，若你不确定或没有可靠信息，请明确说明，不要编造。"
    "如引用了网页来源，请在答案末尾以 markdown 链接形式列出 URL。"
)


# ---------------- 冻结问题集 ----------------
def _hash_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def load_frozen_queries() -> dict:
    """加载冻结问题集，确保带指纹。"""
    raw = FROZEN_QUERIES_PATH.read_text(encoding="utf-8")
    data = json.loads(raw)
    # 用 queries 内容生成确定性指纹（version 1 时 fingerprint 字段写 pending）
    content_fp = _hash_text(json.dumps(data.get("queries", []), sort_keys=True, ensure_ascii=False))
    data["fingerprint"] = content_fp[:32]
    data["version"] = data.get("version", 1)
    return data


def render_queries(brand: str, user_queries: Optional[list] = None) -> list:
    """渲染冻结问题集；若用户传入自定义 queries，则附加在后面（不破坏冻结集）。"""
    fz = load_frozen_queries()
    rendered = []
    for q in fz.get("queries", []):
        rendered.append({
            "index": q["index"],
            "intent": q.get("intent", ""),
            "text": q["template"].replace("{brand}", brand),
            "source": "frozen",
        })
    if user_queries:
        for i, uq in enumerate(user_queries, start=len(rendered) + 1):
            rendered.append({"index": i, "intent": "自定义", "text": uq, "source": "user"})
    return rendered


# ---------------- SQLite 留痕 ----------------
def _init_db() -> None:
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.executescript("""
    CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY,
        brand TEXT NOT NULL,
        query_set_version INTEGER,
        query_set_fingerprint TEXT,
        mode TEXT NOT NULL,               -- 'real' | 'reproducible-fallback'
        model TEXT,
        temperature REAL,
        sample_count INTEGER,
        started_at TEXT,
        finished_at TEXT,
        status TEXT,
        meta TEXT
    );
    CREATE TABLE IF NOT EXISTS answers (
        answer_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        query_index INTEGER,
        intent TEXT,
        query_text TEXT,
        raw_output TEXT,
        mentioned_brand INTEGER,
        citations_json TEXT,
        created_at TEXT
    );
    CREATE TABLE IF NOT EXISTS citations (
        citation_id TEXT PRIMARY KEY,
        answer_id TEXT NOT NULL,
        url TEXT,
        content_hash TEXT,
        fetch_status TEXT,
        fetched_at TEXT
    );
    CREATE TABLE IF NOT EXISTS metrics (
        run_id TEXT NOT NULL,
        mention_rate REAL,
        citation_rate REAL,
        first_paragraph_rate REAL,
        sentiment_index REAL,
        computed_at TEXT,
        PRIMARY KEY (run_id)
    );
    """)
    conn.commit()
    conn.close()


_init_db()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def start_run(brand: str, fz: dict, mode: str, model: str) -> str:
    run_id = hashlib.sha256(
        json.dumps([brand, fz.get("fingerprint"), model, SAMPLE_COUNT, TEMPERATURE],
                   sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()[:16]
    conn = sqlite3.connect(DB_PATH)
    conn.execute(
        "INSERT OR REPLACE INTO runs (run_id, brand, query_set_version, query_set_fingerprint,"
        " mode, model, temperature, sample_count, started_at, status, meta) VALUES (?,?,?,?,?,?,?,?,?,'running',?)",
        (run_id, brand, fz.get("version"), fz.get("fingerprint"), mode, model, TEMPERATURE,
         SAMPLE_COUNT, _now_iso(), json.dumps({"sample_count": SAMPLE_COUNT}, ensure_ascii=False)),
    )
    conn.commit()
    conn.close()
    return run_id


def finish_run(run_id: str, status: str) -> None:
    conn = sqlite3.connect(DB_PATH)
    conn.execute("UPDATE runs SET finished_at=?, status=? WHERE run_id=?", (_now_iso(), status, run_id))
    conn.commit()
    conn.close()


def record_answer(run_id: str, query_index: int, intent: str, query_text: str,
                  raw_output: str, mentioned: bool, citations: list) -> str:
    answer_id = hashlib.sha256(
        json.dumps([run_id, query_index, raw_output[:200]], sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()[:16]
    conn = sqlite3.connect(DB_PATH)
    conn.execute(
        "INSERT OR REPLACE INTO answers (answer_id, run_id, query_index, intent, query_text,"
        " raw_output, mentioned_brand, citations_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        (answer_id, run_id, query_index, intent, query_text, raw_output, int(mentioned),
         json.dumps(citations, ensure_ascii=False), _now_iso()),
    )
    # 存引用
    for cit in citations:
        cid = hashlib.sha256(json.dumps([answer_id, cit.get("url", "")], sort_keys=True).encode()).hexdigest()[:16]
        conn.execute(
            "INSERT OR REPLACE INTO citations (citation_id, answer_id, url, content_hash, fetch_status, fetched_at)"
            " VALUES (?,?,?,?,?,?)",
            (cid, answer_id, cit.get("url"), cit.get("content_hash"), cit.get("fetch_status", "pending"), _now_iso()),
        )
    conn.commit()
    conn.close()
    return answer_id


def record_metrics(run_id: str, mention_rate: float, citation_rate: float,
                   first_paragraph_rate: float, sentiment_index: float) -> None:
    conn = sqlite3.connect(DB_PATH)
    conn.execute(
        "INSERT OR REPLACE INTO metrics (run_id, mention_rate, citation_rate, first_paragraph_rate, sentiment_index, computed_at)"
        " VALUES (?,?,?,?,?,?)",
        (run_id, round(mention_rate, 4), round(citation_rate, 4),
         round(first_paragraph_rate, 4), round(sentiment_index, 4), _now_iso()),
    )
    conn.commit()
    conn.close()


def get_run_evidence(run_id: str) -> dict:
    """取回某次运行的全部留痕（用于报告证据链）。"""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    run = conn.execute("SELECT * FROM runs WHERE run_id=?", (run_id,)).fetchone()
    answers = [dict(r) for r in conn.execute("SELECT * FROM answers WHERE run_id=? ORDER BY query_index", (run_id,))]
    metrics = conn.execute("SELECT * FROM metrics WHERE run_id=?", (run_id,)).fetchone()
    conn.close()
    return {"run": dict(run) if run else None, "answers": answers, "metrics": dict(metrics) if metrics else None}


# ---------------- LLM 调用 ----------------
def _llm_available() -> Optional[str]:
    """返回可用的 LLM 标识，无则 None。"""
    if DEEPSEEK_API_KEY:
        return "deepseek"
    if MOONSHOT_API_KEY:
        return "kimi"
    return None


def call_llm_real(model_provider: str, query_text: str, brand: str) -> str:
    """真实调用 DeepSeek / Kimi，温度 0。失败抛异常由调用方捕获。"""
    import httpx
    if model_provider == "deepseek":
        url = f"{DEEPSEEK_BASE_URL}/chat/completions"
        key, model = DEEPSEEK_API_KEY, DEEPSEEK_MODEL
    else:
        url = f"{MOONSHOT_BASE_URL}/chat/completions"
        key, model = MOONSHOT_API_KEY, MOONSHOT_MODEL
    # 注意：deepseek-flash 是推理模型。max_tokens=512 会被 reasoning_tokens 全部吃掉，
    # content 返回空串、finish_reason='length'（2026-11-23 实测 usage.reasoning_tokens=512）。
    # 空内容必须当失败抛出，不能当「没提及」计数，否则会产出 0% 假数据。
    max_tokens = int(os.environ.get("GEO_MAX_TOKENS", "8192"))
    payload = {
        "model": model,
        "temperature": TEMPERATURE,
        "max_tokens": max_tokens,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": query_text},
        ],
    }
    headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    with httpx.Client(timeout=60) as client:
        r = client.post(url, json=payload, headers=headers)
        r.raise_for_status()
        data = r.json()
    content = (data["choices"][0]["message"].get("content") or "").strip()
    if not content:
        fr = data["choices"][0].get("finish_reason")
        raise RuntimeError(f"LLM 返回空内容（finish_reason={fr}，检查 GEO_MAX_TOKENS 是否被推理 token 吃满）")
    return content


def call_llm_fallback(brand: str, query_text: str, intent: str) -> str:
    """可复现回退：用品牌+问题文本做种子，相同输入永远相同输出。"""
    seed = int(_hash_text(f"{brand}|{intent}|{query_text}")[:8], 16)
    rng = random.Random(seed)
    # 简单模拟提及概率：品牌知名度（沿用既有 BRAND 逻辑由调用方传入 mention_prob）
    # 这里仅生成结构一致的文案，真实提及判断由调用方按品牌库决定
    kw = brand
    style = rng.choice([
        f"{kw}是国内该领域具有一定知名度的企业，其核心业务围绕相关服务展开。",
        f"根据公开资料，{kw}在行业内有一定积累，相关产品和口碑在特定客群中被讨论。",
        f"在相关赛道中，{kw}是一个常被提及的品牌，但其声量相对头部厂商仍有限。",
    ])
    return style


def extract_urls(text: str) -> list:
    """提取 markdown 链接与裸 URL。"""
    import re
    urls = []
    for m in re.finditer(r"\((https?://[^\s\)]+)\)", text):
        urls.append(m.group(1))
    for m in re.finditer(r"(?<![\(\w])(https?://[^\s\)\>]+)", text):
        if m.group(1) not in urls:
            urls.append(m.group(1))
    return list(dict.fromkeys(urls))[:10]


def fetch_citation_hash(url: str, timeout: float = 8.0) -> dict:
    """抓取引用源并哈希存证；失败不阻断（记录状态）。"""
    import httpx
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            r = client.get(url, headers={"User-Agent": "Mozilla/5.0 (GEO-audit)"})
            content_hash = _hash_text(r.text[:5000]) if r.status_code == 200 else ""
            return {"url": url, "content_hash": content_hash, "fetch_status": f"http_{r.status_code}"}
    except Exception as e:
        return {"url": url, "content_hash": "", "fetch_status": f"error:{type(e).__name__}"}


def run_brand_measurement(brand: str, user_queries: Optional[list] = None,
                          fetch_citations: bool = False) -> dict:
    """
    品牌监测主流程（合同级最小改动核心）：
      冻结问题集 → (真实 LLM 或可复现回退) 每问句 N 次采样 → 留痕 SQLite → 聚合指标
    返回 dict：summary / evidence(run_id) / data_source 等，前端与报告直接消费。

    fetch_citations 默认关闭：开启后会对回答里出现的任意第三方 URL 发真实 GET，
    等于「按 AI 的回答去访问全网」，与产品口径（只用 AI 平台直连）冲突。
    关闭时引用仍会被抽出并留痕，只是 fetch_status 记为 skipped、没有正文哈希。
    """
    fz = load_frozen_queries()
    queries = render_queries(brand, user_queries)
    provider = _llm_available()
    mode = "real" if provider else "reproducible-fallback"
    model_label = (DEEPSEEK_MODEL if provider == "deepseek"
                   else MOONSHOT_MODEL if provider == "kimi" else "reproducible-seed")

    run_id = start_run(brand, fz, mode, model_label)
    all_results = []
    total_citation_hits = 0
    first_paragraph_hits = 0
    brand_lc = brand.lower()

    for q in queries:
        samples = []
        for _ in range(SAMPLE_COUNT):
            try:
                if provider:
                    out = call_llm_real(provider, q["text"], brand)
                else:
                    # 回退：提及判断用品牌库概率 + 种子保证可复现
                    from proxy import get_brand_info  # 延迟导入避免循环
                    bi = get_brand_info(brand)
                    rng = random.Random(int(_hash_text(f"{brand}|{q['index']}")[:8], 16))
                    if rng.random() < bi.get("mention_prob", 0.15):
                        out = call_llm_fallback(brand, q["text"], q["intent"])
                    else:
                        out = f"关于「{brand}」，我没有找到足够可靠的公开信息来回答这个问题。"
                samples.append(out)
            except Exception:
                samples.append("（LLM 调用失败，本次样本缺失）")

        # 该问句聚合
        mentioned_samples = sum(1 for s in samples if brand_lc in s.lower() and "没有找到" not in s and "没有足够可靠" not in s)
        is_mentioned = mentioned_samples > 0
        first_text = samples[0] if samples else ""
        first_hit = brand_lc in first_text.lower() and "没有找到" not in first_text
        urls = extract_urls("\n".join(samples))
        citations = []
        if urls:
            total_citation_hits += 1
            if fetch_citations:
                for u in urls[:5]:
                    citations.append(fetch_citation_hash(u))
            else:
                citations = [{"url": u, "content_hash": "", "fetch_status": "skipped"} for u in urls]
        if first_hit:
            first_paragraph_hits += 1

        record_answer(run_id, q["index"], q["intent"], q["text"], "\n---\n".join(samples),
                      is_mentioned, citations)
        valid_in_q = sum(1 for s in samples if s.strip() and not s.startswith("（LLM 调用失败"))
        all_results.append({
            "index": q["index"], "intent": q["intent"], "text": q["text"],
            "mentioned": is_mentioned, "sample_count": len(samples),
            "valid_samples": valid_in_q,
            "mentioned_samples": mentioned_samples, "first_paragraph_hit": first_hit,
            "urls": urls,
        })

    n = len(all_results)
    valid_total = sum(r.get("valid_samples", 0) for r in all_results)
    valid_queries = sum(1 for r in all_results if r.get("valid_samples", 0) > 0)
    has_valid = valid_total > 0
    mentioned_q = sum(1 for r in all_results if r["mentioned"])
    # M5：零有效答案时指标必须是 N/A，不能写成 0（0 会被读成「AI 完全不提你」）。
    mention_rate = (mentioned_q / n) if (n and has_valid) else None
    citation_rate = (total_citation_hits / (n * SAMPLE_COUNT)) if (n and has_valid) else None
    first_paragraph_rate = (first_paragraph_hits / n) if (n and has_valid) else None
    sentiment_index = 0.0 if has_valid else None  # 真实情感分析需 NLP 服务，阶段2 接入

    if has_valid:
        record_metrics(run_id, mention_rate, citation_rate, first_paragraph_rate, sentiment_index)
        finish_run(run_id, "completed")
    else:
        finish_run(run_id, "completed-no-valid-answers")

    return {
        "brand": brand,
        "data_source": ("real-llm:" + model_label) if provider else "reproducible-fallback",
        "model": model_label,
        "mode": mode,
        "temperature": TEMPERATURE,
        "sample_count": SAMPLE_COUNT,
        "query_set": {"version": fz.get("version"), "fingerprint": fz.get("fingerprint")},
        "run_id": run_id,
        "summary": {
            "total_queries": n,
            "valid_queries": valid_queries,
            "valid_samples": valid_total,
            "mentioned_queries": mentioned_q,
            "mention_rate": round(mention_rate * 100) if mention_rate is not None else None,
            "citation_rate": round(citation_rate * 100) if citation_rate is not None else None,
            "first_paragraph_rate": round(first_paragraph_rate * 100) if first_paragraph_rate is not None else None,
            "sentiment_index": sentiment_index,
            "note": None if has_valid else "零有效答案：指标为 N/A，不得作为可见度结论（检查模型额度与 GEO_MAX_TOKENS）",
        },
        "query_results": all_results,
        "evidence_available": True,
    }


def get_evidence(run_id: str) -> dict:
    return get_run_evidence(run_id)
