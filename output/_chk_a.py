import sys,json,glob
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
j=json.load(open(r"E:\geo\output\geo_wenshi\mp_a.json",encoding="utf-8"))
print("total_rows:",j.get("n_rows"))
for k,v in j.get("summary",{}).items():
    print(f"{k}: ok={v['ok']}/{v['calls']} mention={v['mention']}/{v['ok']} rate={v['rate']} contam={v['contaminated']} cites={v['cites']} chars_avg={v['avg_chars']}")
print()
rows=j["rows"]
for r in rows:
    flag=""
    if r.get("contaminated"): flag+="CONTAM "
    if r.get("wrong_entity"): flag+=f"WRONGENT({r['wrong_entity']}) "
    print(f"[{r['platform']:8s}] Q={r['query'][:22]:24s} rep={r.get('rep',0)} chars={r['chars']:5d} cites={r['cites']:3d} mention={r['mentions_brand']} {flag.strip()}")
