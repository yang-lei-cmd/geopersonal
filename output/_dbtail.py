import json,sys,glob
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
f=sorted(glob.glob(r"E:\geo\output\geo_wenshi\neg_*.json"))[-1]
d=json.load(open(f,encoding="utf-8"))
r=[x for x in d["rows"] if x["platform"]=="doubao"][0]
c=r["content"]
print("LEN",len(c))
print("=== TAIL 700 ===")
print(c[-700:])
print()
print("=== 问石 出现位置 ===")
import re
for m in re.finditer("问石",c):
    print(m.start(), repr(c[max(0,m.start()-40):m.start()+40]))
