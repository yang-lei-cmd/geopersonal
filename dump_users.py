import json

p = r'C:\Users\linqi\.dsh\backups-jsonl-mismatch-20261120\--E-geo--\session-83172380-08cb-4fb2-af88-ab1f2b48a8ff\session.v4.jsonl'
lines = open(p, encoding='utf-8').read().splitlines()
out = []
for i, l in enumerate(lines):
    try:
        o = json.loads(l)
    except Exception:
        continue
    if o.get('type') == 'user/message':
        d = o.get('data', {})
        for c in d.get('content', []):
            t = c.get('text', '')
            if t.strip() and not t.lstrip().startswith('<'):
                out.append(f"seq {o.get('seq')} line {i}: {t}")
open(r'E:\geo\eng_user_msgs.txt', 'w', encoding='utf-8').write('\n'.join(out))
print('real user msgs:', len(out))
