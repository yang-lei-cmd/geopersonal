import json,sys,glob,re
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
f=sorted(glob.glob(r"E:\geo\output\geo_wenshi\neg_*.json"))[-1]
d=json.load(open(f,encoding="utf-8"))
print("FILE",f,"\n")
for r in d["rows"]:
    if not r.get("ok"): continue
    c=r["content"]
    print("="*70)
    print(f"[{r['platform']}] chars={r['chars']} cites={r['cites']} 串台={r['entity_tokens']} 负面={r['neg_tokens']}")
    print("-"*70)
    print(c[:1200])
    print()
