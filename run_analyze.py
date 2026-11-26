#!/usr/bin/env python3
"""
Run GEO deterministic analysis
"""
import subprocess
import sys
import os

os.chdir("E:\\geo")

cmd = [
    sys.executable,
    "D:\\DSH\\plugins\\src\\redfox-community-dsh\\skills\\brand-geo-analysis-plus\\scripts\\geo_analyze.py",
    "--brand", "DSS GEO",
    "--aliases", '["南方网通","GEO Agent"]',
    "--competitors", '["讯灵AI","智搜未来"]',
    "--search-results", "E:\\geo\\output\\search_results.json",
    "--output-dir", "E:\\geo\\output"
]

print("Running:", " ".join(cmd))
result = subprocess.run(cmd, capture_output=True, text=True)

print("STDOUT:")
print(result.stdout)
print("STDERR:")
print(result.stderr)
print("Return code:", result.returncode)