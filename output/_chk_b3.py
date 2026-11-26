import sys,json,glob
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
# brand3 json (single summary, not jsonl)
d=json.load(open(r"E:\geo\output\geo_wenshi\mp_c_brand3.json",encoding="utf-8"))
print("brand3 keys:",list(d.keys()))
rows=d.get("rows",[])
print("rows count:",len(rows))
for r in rows:
    print(f"  plat={r['platform']} Q={r['query'][:20]} chars={r.get('chars')} cite={r.get('cites')} contam={r.get('contaminated')} mention={r.get('mentions_brand')} wrong_ent={r.get('wrong_entity')}")
