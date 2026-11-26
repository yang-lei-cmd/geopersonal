import json,sys
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
d=json.load(open(r"E:\geo\output\geo_wenshi\raw_20261124_114733.json",encoding="utf-8"))
print("TOP KEYS:", list(d.keys()) if isinstance(d,dict) else type(d))
if isinstance(d,dict):
    for k,v in d.items():
        print(" ",k,type(v).__name__, (len(v) if hasattr(v,"__len__") else ""))
    rows = d.get("rows")
    if rows:
        print("ROW0 KEYS:", list(rows[0].keys()))
        print(json.dumps(rows[0], ensure_ascii=False)[:600])

