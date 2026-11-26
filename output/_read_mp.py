import json, sys
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
for f in ["mp_a","mp_b","mp_c","mp_c_brand3"]:
    d=json.load(open(r"E:\geo\output\geo_wenshi\"+f+".json",encoding="utf-8"))
    rows=d.get("rows",[])
    contam=sum(1 for r in rows if r.get("contaminated"))
    print(f"{f}: n={len(rows)} contam={contam} mention_rows={[r.get('mentions_brand') for r in rows]}")
