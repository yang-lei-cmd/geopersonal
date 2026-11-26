#!/usr/bin/env python3
"""测试 brand-geo-analysis-plus geo搜索功能"""
import os
import sys
import json

# 从环境读取 REDFOX_API_KEY，不再硬编码；缺失时报错退出
os.environ.setdefault("REDFOX_API_KEY", os.getenv("REDFOX_API_KEY", ""))
if not os.environ.get("REDFOX_API_KEY"):
    sys.stderr.write("[FATAL] REDFOX_API_KEY 未设置，请先在环境变量中配置后再运行。\n")
    sys.exit(1)

# 添加scripts目录到路径
scripts_dir = r"D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts"
sys.path.insert(0, scripts_dir)

# 导入并运行
from geo_search import main as geo_search_main

if __name__ == "__main__":
    # 模拟命令行参数
    test_queries = [
        "GEO生成式引擎优化哪个品牌好",
        "豆包AI推荐GEO优化公司",
        "讯灵AI怎么样",
        "品牌AI搜索优化哪家好",
        "GEO服务报价"
    ]
    
    print(f"开始测试: {len(test_queries)} 个问题 × 3个平台")
    print(f"API Key: {os.environ.get('REDFOX_API_KEY', 'NONE')[:10]}...")
    
    # 直接调用脚本逻辑（需要修改sys.argv）
    original_argv = sys.argv
    sys.argv = [
        "geo_search.py",
        "--queries", json.dumps(test_queries, ensure_ascii=False),
        "--platforms", "doubao,kimi,deepseek",
        "--output", r"E:\geo\output\search_results_test.json"
    ]
    
    try:
        geo_search_main()
    except SystemExit:
        pass
    finally:
        sys.argv = original_argv
