import json,io,sys
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
d=json.load(open(r"E:\geo\output\geo_wenshi\multiplat_20261124_122115.json",encoding="utf-8"))
TOK=["南宁","瑞丽","杭州","被执行人","欠薪","社保","仲裁","麻辣社区","天眼查","58同城"]
for r in d["rows"]:
    if not r.get("ok"): continue
    c=r.get("_c") or ""
print("--- 未存 content，改从 rows 结构确认字段 ---")
print(list(d["rows"][0].keys()))
