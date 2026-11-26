import sys,json,glob,re
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
# Compile per-platform stats from all jsonl files
SUMMARY = {}
for fpath in sorted(glob.glob(r"E:\geo\output\geo_wenshi\mp_*.json")):
    d = json.load(open(fpath,encoding="utf-8"))
    # skip brand3 summary file; we'll read its jsonl directly
    if "brand3" in fpath: continue
    plat = d.get("platforms",[d.get("summary",{}).keys()])[0] if d.get("platforms") else None
    for k,v in (d.get("summary") or {}).items():
        SUMMARY[k] = v
print("[MAIN SUMMARY]")
for k,v in SUMMARY.items():
    print(f"  {k}: calls={v['calls']} ok={v['ok']} mention={v['mention']}/{v['ok']} rate={v['rate']} contam={v['contaminated']} cites={v['cites']} avg_chars={v['avg_chars']}")

# Also load each jsonl for per-query counts
print()
for label,fname in [("mp_a(doubao+qianwen)","mp_a"),("mp_b(kimi+yuanbao)","mp_b"),("mp_c(baidu)","mp_c")]:
    jl = f"E:\\geo\\output\\geo_wenshi\\{fname}.jsonl"
    try:
        rows = [json.loads(l) for l in open(jl,encoding="utf-8")]
    except Exception as e:
        print(f"{label}: parse err {e}"); continue
    per_plat = {}
    for r in rows:
        p = r["platform"]
        per_plat.setdefault(p, {"ok":0,"mention":0,"cites":0})
        if r.get("ok"):
            per_plat[p]["ok"] += 1
            if r.get("mentions_brand"): per_plat[p]["mention"] += 1
            per_plat[p]["cites"] += r.get("cites",0)
    print(f"[{label}] n_rows={len(rows)} per_platform={per_plat}")
    for p,v in sorted(per_plat.items()):
        print(f"  {p}: ok={v['ok']} mention={v['mention']}/{v['ok']} cites={v['cites']}")

# brand3 stats
print("\n[mp_c_brand3]")
rows = [json.loads(l) for l in open(r"E:\geo\output\geo_wenshi\mp_c_brand3.jsonl",encoding="utf-8")]
per_plat = {}
for r in rows:
    p=r["platform"]; per_plat.setdefault(p,{"ok":0,"mention":0,"contam":0,"content_len":[],"polluted_chars":[]})
    if r.get("ok"):
        per_plat[p]["ok"]+=1
        if r.get("mentions_brand"): per_plat[p]["mention"]+=1
        if r.get("contaminated"): per_plat[p]["contam"]+=1
        per_plat[p]["content_len"].append(r.get("chars",0))
        if r.get("offtopic_tokens"): per_plat[p]["polluted_chars"].append(r.get("chars",0))
for p,v in sorted(per_plat.items()):
    ml=sum(v["content_len"])/max(len(v["content_len"]),1)
    pl=sum(v["polluted_chars"])/max(len(v["polluted_chars"]),1) if v["polluted_chars"] else 0
    print(f"  {p}: ok={v['ok']} mention={v['mention']}/{v['ok']} contam={v['contam']}/{v['ok']} avg_chars={ml:.0f} polluted_avg={pl:.0f}")
