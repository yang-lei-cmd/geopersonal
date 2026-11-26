#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
REDFOX vs 官方直连 API 数据一致性对比测试脚本
用途：同一组查询，分别调用 REDFOX / DeepSeek官方 / Kimi官方 / 豆包官方，输出差异报告
"""

import os
import sys
import json
import time
import asyncio
import aiohttp
from dataclasses import dataclass, asdict
from typing import List, Dict, Optional
from datetime import datetime
from pathlib import Path

# Windows 控制台默认 GBK：强制 stdout/stderr 走 UTF-8 并容错，避免 emoji 打印崩溃
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# ===================== 配置区 =====================
# REDFOX 配置
REDFOX_API_KEY = os.getenv("REDFOX_API_KEY", "YOUR_REDFOX_KEY")
REDFOX_BASE_URL = "https://api.redfox.ai/v1"  # 以实际为准

# DeepSeek 官方配置
DEEPSEEK_API_KEY = os.getenv("DEEPSEEK_API_KEY", "YOUR_DEEPSEEK_KEY")
DEEPSEEK_BASE_URL = "https://api.deepseek.com"

# Kimi (Moonshot) 官方配置
KIMI_API_KEY = os.getenv("KIMI_API_KEY", "YOUR_KIMI_KEY")
KIMI_BASE_URL = "https://api.moonshot.cn/v1"

# 豆包/火山引擎配置
ARK_API_KEY = os.getenv("ARK_API_KEY", "YOUR_ARK_KEY")
ARK_BASE_URL = "https://ark.cn-beijing.volces.com/api/v3"

# 测试查询集（10 条，与 frozen_queries.json 对齐）
TEST_QUERIES = [
    "AI音箱哪个品牌好",
    "智能音箱推荐2024",
    "小度音箱和天猫精灵哪个好",
    "AI音箱怎么选购",
    "家庭智能音箱排行榜",
    "带屏幕的AI音箱推荐",
    "儿童AI音箱哪款好",
    "老人适用的智能音箱",
    "AI音箱音质排名",
    "性价比高的智能音箱",
]

# 目标品牌（用于提及率计算）
TARGET_BRANDS = ["小度", "天猫精灵", "小米", "华为", "哈曼卡顿", "Bose", "Sonos"]

# 输出目录
OUTPUT_DIR = Path(r"E:\geo\output\api_parity_test")
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

# ===================== 数据结构 =====================
@dataclass
class SearchResult:
    query: str
    platform: str
    answer: str
    citations: List[Dict]
    latency_ms: int
    timestamp: str
    raw_response: Dict

@dataclass
class ComparisonResult:
    query: str
    platforms: Dict[str, SearchResult]
    mention_rates: Dict[str, float]
    citation_overlap: Dict[str, float]
    latency_stats: Dict[str, int]

# ===================== 平台适配器基类 =====================
class BaseAdapter:
    name: str = "base"

    async def search(self, session: aiohttp.ClientSession, query: str) -> SearchResult:
        raise NotImplementedError

    def extract_answer(self, resp: Dict) -> str:
        raise NotImplementedError

    def extract_citations(self, resp: Dict) -> List[Dict]:
        raise NotImplementedError


class RedfoxAdapter(BaseAdapter):
    name = "redfox"

    async def search(self, session: aiohttp.ClientSession, query: str) -> SearchResult:
        url = f"{REDFOX_BASE_URL}/search"
        headers = {"Authorization": f"Bearer {REDFOX_API_KEY}", "Content-Type": "application/json"}
        payload = {"query": query, "platforms": ["doubao", "kimi", "deepseek"]}

        start = time.time()
        async with session.post(url, headers=headers, json=payload) as resp:
            data = await resp.json()
        latency = int((time.time() - start) * 1000)

        return SearchResult(
            query=query,
            platform=self.name,
            answer=self.extract_answer(data),
            citations=self.extract_citations(data),
            latency_ms=latency,
            timestamp=datetime.now().isoformat(),
            raw_response=data
        )

    def extract_answer(self, resp: Dict) -> str:
        # REDFOX 返回结构需根据实际文档调整
        return resp.get("answer", resp.get("content", ""))

    def extract_citations(self, resp: Dict) -> List[Dict]:
        return resp.get("citations", resp.get("sources", []))


class DeepSeekAdapter(BaseAdapter):
    name = "deepseek_official"

    async def search(self, session: aiohttp.ClientSession, query: str) -> SearchResult:
        # DeepSeek Search API
        url = f"{DEEPSEEK_BASE_URL}/search"
        headers = {"Authorization": f"Bearer {DEEPSEEK_API_KEY}", "Content-Type": "application/json"}
        payload = {"query": query, "search_type": "web"}

        start = time.time()
        async with session.post(url, headers=headers, json=payload) as resp:
            data = await resp.json()
        latency = int((time.time() - start) * 1000)

        return SearchResult(
            query=query,
            platform=self.name,
            answer=self.extract_answer(data),
            citations=self.extract_citations(data),
            latency_ms=latency,
            timestamp=datetime.now().isoformat(),
            raw_response=data
        )

    def extract_answer(self, resp: Dict) -> str:
        return resp.get("answer", "")

    def extract_citations(self, resp: Dict) -> List[Dict]:
        return resp.get("citations", [])


class KimiAdapter(BaseAdapter):
    name = "kimi_official"

    async def search(self, session: aiohttp.ClientSession, query: str) -> SearchResult:
        # Kimi Tools Search API
        url = f"{KIMI_BASE_URL}/tools/search"
        headers = {"Authorization": f"Bearer {KIMI_API_KEY}", "Content-Type": "application/json"}
        payload = {"query": query}

        start = time.time()
        async with session.post(url, headers=headers, json=payload) as resp:
            data = await resp.json()
        latency = int((time.time() - start) * 1000)

        return SearchResult(
            query=query,
            platform=self.name,
            answer=self.extract_answer(data),
            citations=self.extract_citations(data),
            latency_ms=latency,
            timestamp=datetime.now().isoformat(),
            raw_response=data
        )

    def extract_answer(self, resp: Dict) -> str:
        # Kimi 返回结构: {results: [{title, url, content, ...}]}
        results = resp.get("results", [])
        return "\n".join([r.get("content", "") for r in results])

    def extract_citations(self, resp: Dict) -> List[Dict]:
        results = resp.get("results", [])
        return [{"title": r.get("title"), "url": r.get("url"), "snippet": r.get("content")} for r in results]


class DoubaoAdapter(BaseAdapter):
    name = "doubao_official"

    async def search(self, session: aiohttp.ClientSession, query: str) -> SearchResult:
        # 火山引擎方舟 联网搜索
        url = f"{ARK_BASE_URL}/chat/completions"
        headers = {"Authorization": f"Bearer {ARK_API_KEY}", "Content-Type": "application/json"}
        payload = {
            "model": "doubao-pro-search",  # 需确认实际模型名
            "messages": [{"role": "user", "content": query}],
            "tools": [{"type": "web_search"}],
            "stream": False
        }

        start = time.time()
        async with session.post(url, headers=headers, json=payload) as resp:
            data = await resp.json()
        latency = int((time.time() - start) * 1000)

        return SearchResult(
            query=query,
            platform=self.name,
            answer=self.extract_answer(data),
            citations=self.extract_citations(data),
            latency_ms=latency,
            timestamp=datetime.now().isoformat(),
            raw_response=data
        )

    def extract_answer(self, resp: Dict) -> str:
        choices = resp.get("choices", [])
        if choices:
            return choices[0].get("message", {}).get("content", "")
        return ""

    def extract_citations(self, resp: Dict) -> List[Dict]:
        choices = resp.get("choices", [])
        if not choices:
            return []
        msg = choices[0].get("message", {})
        tool_calls = msg.get("tool_calls", [])
        citations = []
        for tc in tool_calls:
            if tc.get("type") == "function" and tc.get("function", {}).get("name") == "web_search":
                try:
                    args = json.loads(tc.get("function", {}).get("arguments", "{}"))
                    for result in args.get("results", []):
                        citations.append({
                            "title": result.get("title"),
                            "url": result.get("url"),
                            "snippet": result.get("content")
                        })
                except:
                    pass
        return citations


# ===================== 核心分析函数 =====================
def calculate_mention_rate(answer: str, brands: List[str]) -> float:
    """计算品牌提及率"""
    if not answer:
        return 0.0
    mentioned = sum(1 for b in brands if b in answer)
    return mentioned / len(brands) * 100


def calculate_citation_overlap(citations1: List[Dict], citations2: List[Dict]) -> float:
    """计算引用来源重叠度（Jaccard 相似度）"""
    urls1 = set(c.get("url", "") for c in citations1 if c.get("url"))
    urls2 = set(c.get("url", "") for c in citations2 if c.get("url"))
    if not urls1 and not urls2:
        return 1.0
    if not urls1 or not urls2:
        return 0.0
    return len(urls1 & urls2) / len(urls1 | urls2) * 100


async def run_comparison(adapters: List[BaseAdapter], queries: List[str]) -> List[ComparisonResult]:
    """运行全平台对比"""
    results = []
    connector = aiohttp.TCPConnector(limit=10)

    async with aiohttp.ClientSession(connector=connector) as session:
        for query in queries:
            print(f"[QUERY] {query}")
            platform_results = {}

            # 并行调用所有平台
            tasks = [adapter.search(session, query) for adapter in adapters]
            responses = await asyncio.gather(*tasks, return_exceptions=True)

            for adapter, resp in zip(adapters, responses):
                if isinstance(resp, Exception):
                    print(f"  [FAIL] {adapter.name} 失败: {resp}")
                    platform_results[adapter.name] = SearchResult(
                        query=query, platform=adapter.name, answer="",
                        citations=[], latency_ms=0, timestamp=datetime.now().isoformat(),
                        raw_response={"error": str(resp)}
                    )
                else:
                    platform_results[adapter.name] = resp
                    print(f"  [OK] {adapter.name} 完成 ({resp.latency_ms}ms)")

            # 计算对比指标
            mention_rates = {
                name: calculate_mention_rate(r.answer, TARGET_BRANDS)
                for name, r in platform_results.items()
            }

            # 两两引用重叠
            citation_overlap = {}
            platform_names = list(platform_results.keys())
            for i, p1 in enumerate(platform_names):
                for p2 in platform_names[i+1:]:
                    overlap = calculate_citation_overlap(
                        platform_results[p1].citations,
                        platform_results[p2].citations
                    )
                    citation_overlap[f"{p1}_vs_{p2}"] = overlap

            latency_stats = {name: r.latency_ms for name, r in platform_results.items()}

            results.append(ComparisonResult(
                query=query,
                platforms=platform_results,
                mention_rates=mention_rates,
                citation_overlap=citation_overlap,
                latency_stats=latency_stats
            ))

            # 礼貌延迟，避免触发限流
            await asyncio.sleep(1)

    return results


def generate_report(results: List[ComparisonResult], output_dir: Path):
    """生成对比报告"""
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")

    # 1. 详细 JSON
    json_path = output_dir / f"parity_test_{timestamp}.json"
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump([asdict(r) for r in results], f, ensure_ascii=False, indent=2)

    # 2. Markdown 摘要报告
    md_path = output_dir / f"parity_report_{timestamp}.md"
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(f"# REDFOX vs 官方直连 API 一致性测试报告\n\n")
        f.write(f"**测试时间**: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
        f.write(f"**测试查询数**: {len(results)}\n")
        f.write(f"**目标品牌**: {', '.join(TARGET_BRANDS)}\n\n")

        # 平台列表
        platforms = list(results[0].platforms.keys()) if results else []
        f.write(f"**参测平台**: {', '.join(platforms)}\n\n")

        # 汇总表：提及率
        f.write("## 1. 品牌提及率对比\n\n")
        f.write("| 查询 | " + " | ".join(platforms) + " |\n")
        f.write("|" + "---|" * (len(platforms) + 1) + "\n")
        for r in results:
            row = [r.query[:30]]
            for p in platforms:
                rate = r.mention_rates.get(p, 0)
                row.append(f"{rate:.1f}%")
            f.write("| " + " | ".join(row) + " |\n")

        # 汇总表：平均提及率
        f.write("\n### 平均提及率\n\n")
        f.write("| 平台 | 平均提及率 |\n|---|---|\n")
        for p in platforms:
            avg = sum(r.mention_rates.get(p, 0) for r in results) / len(results)
            f.write(f"| {p} | {avg:.1f}% |\n")

        # 汇总表：引用重叠度
        f.write("\n## 2. 引用来源重叠度 (Jaccard %)\n\n")
        if results:
            overlap_keys = list(results[0].citation_overlap.keys())
            f.write("| 对比对 | " + " | ".join(overlap_keys) + " |\n")
            f.write("|" + "---|" * (len(overlap_keys) + 1) + "\n")
            for r in results:
                row = [r.query[:30]]
                for k in overlap_keys:
                    row.append(f"{r.citation_overlap.get(k, 0):.1f}%")
                f.write("| " + " | ".join(row) + " |\n")

            # 平均重叠度
            f.write("\n### 平均引用重叠度\n\n")
            f.write("| 对比对 | 平均重叠度 |\n|---|---|\n")
            for k in overlap_keys:
                avg = sum(r.citation_overlap.get(k, 0) for r in results) / len(results)
                f.write(f"| {k} | {avg:.1f}% |\n")

        # 延迟统计
        f.write("\n## 3. 平均延迟 (ms)\n\n")
        f.write("| 平台 | 平均延迟 |\n|---|---|\n")
        for p in platforms:
            avg_lat = sum(r.latency_stats.get(p, 0) for r in results) / len(results)
            f.write(f"| {p} | {avg_lat:.0f} |\n")

        # 关键发现
        f.write("\n## 4. 关键发现\n\n")
        if results:
            # REDFOX vs 官方的提及率差异
            if "redfox" in platforms and "deepseek_official" in platforms:
                redfox_avg = sum(r.mention_rates.get("redfox", 0) for r in results) / len(results)
                ds_avg = sum(r.mention_rates.get("deepseek_official", 0) for r in results) / len(results)
                diff = redfox_avg - ds_avg
                f.write(f"- **REDFOX vs DeepSeek官方 提及率差异**: {diff:+.1f}% (REDFOX {'高' if diff > 0 else '低'}于官方)\n")

            if "redfox" in platforms and "kimi_official" in platforms:
                redfox_avg = sum(r.mention_rates.get("redfox", 0) for r in results) / len(results)
                kimi_avg = sum(r.mention_rates.get("kimi_official", 0) for r in results) / len(results)
                diff = redfox_avg - kimi_avg
                f.write(f"- **REDFOX vs Kimi官方 提及率差异**: {diff:+.1f}% (REDFOX {'高' if diff > 0 else '低'}于官方)\n")

            # 引用重叠度解读
            for k in overlap_keys:
                avg = sum(r.citation_overlap.get(k, 0) for r in results) / len(results)
                if avg < 30:
                    f.write(f"- ⚠️ **{k} 引用重叠度仅 {avg:.1f}%**，数据源差异大，不可互换\n")
                elif avg < 60:
                    f.write(f"- ⚡ **{k} 引用重叠度 {avg:.1f}%**，部分一致但存在显著差异\n")
                else:
                    f.write(f"- ✅ **{k} 引用重叠度 {avg:.1f}%**，数据源高度一致\n")

    print(f"\n[REPORT] 报告已生成:")
    print(f"  - JSON: {json_path}")
    print(f"  - Markdown: {md_path}")

    return json_path, md_path


# ===================== 主入口 =====================
async def main():
    print("=" * 60)
    print("REDFOX vs 官方直连 API 数据一致性对比测试")
    print("=" * 60)

    # 检查必要的 Key
    adapters = []

    if REDFOX_API_KEY != "YOUR_REDFOX_KEY":
        adapters.append(RedfoxAdapter())
        print("✅ REDFOX API Key 已配置")
    else:
        print("⚠️ REDFOX_API_KEY 未设置，跳过 REDFOX 测试")

    if DEEPSEEK_API_KEY != "YOUR_DEEPSEEK_KEY":
        adapters.append(DeepSeekAdapter())
        print("✅ DeepSeek 官方 API Key 已配置")
    else:
        print("⚠️ DEEPSEEK_API_KEY 未设置，跳过 DeepSeek 官方测试")

    if KIMI_API_KEY != "YOUR_KIMI_KEY":
        adapters.append(KimiAdapter())
        print("✅ Kimi 官方 API Key 已配置")
    else:
        print("⚠️ KIMI_API_KEY 未设置，跳过 Kimi 官方测试")

    if ARK_API_KEY != "YOUR_ARK_KEY":
        adapters.append(DoubaoAdapter())
        print("✅ 豆包/火山引擎 API Key 已配置")
    else:
        print("⚠️ ARK_API_KEY 未设置，跳过豆包官方测试")

    if len(adapters) < 2:
        print("\n❌ 至少需要配置 2 个平台的 Key 才能进行对比")
        print("请设置环境变量：REDFOX_API_KEY, DEEPSEEK_API_KEY, KIMI_API_KEY, ARK_API_KEY")
        return

    print(f"\n[TEST] 测试查询: {len(TEST_QUERIES)} 条")
    print(f"[TARGET] 目标品牌: {', '.join(TARGET_BRANDS)}")
    print(f"[PLATFORMS] 参测平台: {[a.name for a in adapters]}")
    print("-" * 60)

    # 运行测试
    results = await run_comparison(adapters, TEST_QUERIES)

    # 生成报告
    generate_report(results, OUTPUT_DIR)

    print("\n✅ 测试完成！")


if __name__ == "__main__":
    asyncio.run(main())