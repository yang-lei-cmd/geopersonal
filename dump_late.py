import json

p = r'C:\Users\linqi\.dsh\backups-jsonl-mismatch-20261120\--E-geo--\session-83172380-08cb-4fb2-af88-ab1f2b48a8ff\session.v4.jsonl'
lines = open(p, encoding='utf-8').read().splitlines()

# 所有 user/message 的 seq 分布
seqs = []
for i, l in enumerate(lines):
    try:
        o = json.loads(l)
    except Exception:
        continue
    if o.get('type') == 'user/message':
        d = o.get('data', {})
        txt = ''
        for c in d.get('content', []):
            txt += c.get('text', '')
        seqs.append((o.get('seq', 0), i, txt.strip()[:80]))
seqs.sort()
for s, i, t in seqs:
    print(f"seq {s:4d} line {i:4d} | {t}")
