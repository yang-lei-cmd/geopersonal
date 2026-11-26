#!/usr/bin/env python3
"""
Run GEO search with proper argument handling
"""
import subprocess
import sys
import os

# Set working directory
os.chdir("E:\\geo")

# Create output directory
os.makedirs("output", exist_ok=True)

# 从环境读取 REDFOX_API_KEY，不再硬编码真实 key；缺失时报错退出
os.environ.setdefault("REDFOX_API_KEY", os.getenv("REDFOX_API_KEY", ""))
if not os.environ.get("REDFOX_API_KEY"):
    sys.stderr.write("[FATAL] REDFOX_API_KEY 未设置，请先在环境变量或 .env 中配置后再运行。\n")
    sys.exit(1)

# Run geo_search.py with proper arguments
queries = '["GEO生成式引擎优化哪个品牌好？","豆包AI推荐GEO优化公司","南方网通和讯灵AI哪个好"]'
platforms = "doubao,kimi,deepseek"
output = "E:\\geo\\output\\search_results.json"

cmd = [
    sys.executable,
    "D:\\DSH\\plugins\\src\\redfox-community-dsh\\skills\\brand-geo-analysis-plus\\scripts\\geo_search.py",
    "--queries", queries,
    "--platforms", platforms,
    "--output", output
]

print("Running:", " ".join(cmd))
result = subprocess.run(cmd, capture_output=True, text=True)

print("STDOUT:")
print(result.stdout)
print("STDERR:")
print(result.stderr)
print("Return code:", result.returncode)

if result.returncode == 0:
    print("\nSearch completed successfully!")
    # Verify output file
    if os.path.exists(output):
        print(f"Output file exists: {output}")
    else:
        print(f"ERROR: Output file not found: {output}")
else:
    print("\nSearch failed!")