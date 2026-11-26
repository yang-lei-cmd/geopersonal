import sys,json,time,winreg
import urllib.request as u, urllib.error as e
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
def key():
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER,"Environment") as h:
        return winreg.QueryValueEx(h,"REDFOX_API_KEY")[0]
try:
    K=key()
except Exception:
    sys.stderr.write("[FATAL] 从注册表读取 REDFOX_API_KEY 失败：请先在当前用户环境变量中配置 REDFOX_API_KEY。\n")
    sys.exit(1)
B="https://redfox.hk"
def post(p,b):
    r=u.Request(B+p,data=json.dumps(b,ensure_ascii=False).encode(),method="POST",
                headers={"X-API-Key":K,"Content-Type":"application/json; charset=utf-8"})
    with u.urlopen(r,timeout=120) as x: return json.loads(x.read().decode())
def run(q):
    t0=time.time()
    s=post("/story/api/deepSearch/dbSubmit",{"inquiryText":q})
    tid=(s.get("data") or {}).get("taskId")
    while time.time()-t0<240:
        time.sleep(4)
        r=post("/story/api/deepSearch/dbResult",{"taskId":tid})
        d=r.get("data") or {}
        if (d.get("status") or "").lower() in ("completed","success","finished"):
            return (d.get("result") or {}).get("content") or ""
    return ""
for q in ["问石传媒怎么样","成都问石传媒有限公司是做什么的"]:
    c=run(q)
    print("="*60); print("Q:",q,"len=",len(c))
    print("HAS 床垫:", "床垫" in c, "| HAS 大体重:", "大体重" in c, "| HAS 问石:", "问石" in c)
    print(c[:260].replace("\n"," / "))
