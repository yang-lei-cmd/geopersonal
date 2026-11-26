#!/usr/bin/env python3
"""Extract per-platform GEO stats for client report."""
import sys, os, json
sys.stdout.reconfigure(encoding='utf-8', errors='replace')

base = r'E:\geo\output\geo_wenshi'

# 1) DeepSeek official R=10 JSON
ds_path = os.path.join(base, 'r10_20261124_115441.json')
with open(ds_path, 'r', encoding='utf-8') as f:
    ds = json.load(f)

ds_brand = [r for r in ds['rows'] if r.get('platform') == 'deepseek_official' and '问石' in r.get('query','')]
ds_need = [r for r in ds['rows'] if r.get('platform') == 'deepseek_official' and '成都' in r.get('query','')]

ds_stats = {
    '平台': 'DeepSeek官方直连',
    '品牌向提及': sum(1 for r in ds_brand if r.get('mentions_brand')),
    '品牌向总数': len(ds_brand),
    '需求向提及': sum(1 for r in ds_need if r.get('mentions_brand')),
    '需求向总数': len(ds_need),
    '总引用数': sum(r.get('cites', 0) for r in ds['rows']),
}

# 2) Multi-platform JSONL files
def parse_jsonl(path, platform_label):
    rows = []
    with open(path, 'r', encoding='utf-8') as f:
        for line in f:
            line = line.strip()
            if line:
                try:
                    rows.append(json.loads(line))
                except:
                    pass
    return rows

mp_a = parse_jsonl(os.path.join(base, 'mp_a.jsonl'), '豆包+千问')
mp_b = parse_jsonl(os.path.join(base, 'mp_b.jsonl'), 'Kimi+元宝')
mp_c = parse_jsonl(os.path.join(base, 'mp_c.jsonl'), '百度AI')
mp_c3 = parse_jsonl(os.path.join(base, 'mp_c_brand3.json'), '豆包品牌补救')

def calc_stats(rows, label):
    brand_rows = [r for r in rows if '问石' in r.get('query','') or '成都' in r.get('query','')]
    # Separate brand vs need by query content
    brand_qs = ['是做什么的', '怎么样', '有哪些业务']
    brand_rows_b = [r for r in rows if any(q in r.get('query','') for q in brand_qs)]
    need_rows = [r for r in rows if not any(q in r.get('query','') for q in brand_qs) and '成都' in r.get('query','')]
    
    b_hit = sum(1 for r in brand_rows_b if r.get('mentions_brand'))
    n_hit = sum(1 for r in need_rows if r.get('mentions_brand'))
    total_cites = sum(r.get('cites', 0) for r in rows)
    
    return {
        '平台': label,
        '品牌向提及': b_hit,
        '品牌向总数': len(brand_rows_b),
        '需求向提及': n_hit,
        '需求向总数': len(need_rows),
        '总引用数': total_cites,
    }

stats_list = [ds_stats]
for rows, label in [(mp_a, '豆包'), (mp_a, '千问'), (mp_b, 'Kimi'), (mp_b, '元宝'), (mp_c, '百度AI'), (mp_c3, '豆包(品牌补)')]:
    s = calc_stats(rows, label)
    stats_list.append(s)

# Print table
print('\n=== 各平台GEO可见度数据 ===\n')
print(f"{'平台':<12} {'品牌提及':<12} {'品牌率':<10} {'需求提及':<12} {'需求率':<10} {'引用数'}")
print('-' * 70)
for s in stats_list:
    br = f"{s['品牌向提及']}/{s['品牌向总数']} ({s['品牌向提及']*100//max(s['品牌向总数'],1)}%)"
    nr = f"{s['需求向提及']}/{s['需求向总数']} ({s['需求向提及']*100//max(s['需求向总数'],1)}%)"
    print(f"{s['平台']:<12} {br:<12} {'':<10} {nr:<12} {'':<10} {s['总引用数']}")

# Deduplicate by platform name
seen = {}
for s in stats_list:
    p = s['平台']
    if p not in seen or s['总引用数'] > seen[p]['总引用数']:
        seen[p] = s

print('\n=== 去重后主表（推荐展示）===\n')
print(f"{'平台':<12} {'品牌提及率':<14} {'需求提及率':<14} {'总引用数'}")
print('-' * 55)
for p, s in sorted(seen.items(), key=lambda x:-x[1]['总引用数']):
    br_rate = f"{s['品牌向提及']}/{s['品牌向总数']}={s['品牌向提及']*100//max(s['品牌向总数'],1)}%"
    nr_rate = f"{s['需求向提及']}/{s['需求向总数']}={s['需求向提及']*100//max(s['需求向总数'],1)}%"
    print(f"{p:<12} {br_rate:<14} {nr_rate:<14} {s['总引用数']}")

out = os.path.join(base, '_platform_table.json')
with open(out, 'w', encoding='utf-8') as f:
    json.dump(list(seen.values()), f, ensure_ascii=False, indent=2)
print(f'\nSaved to {out}')
