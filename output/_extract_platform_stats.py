#!/usr/bin/env python3
"""Extract per-platform stats for client report."""
import sys, os, json
sys.stdout.reconfigure(encoding='utf-8', errors='replace')

base = r'E:\geo\output\geo_wenshi'

# Platform data files
files = {
    'DeepSeek官方': os.path.join(base, 'r10_20261124_115441.json'),
    '豆包': os.path.join(base, 'mp_a.jsonl'),
    '千问': None,  # in mp_a too
    'Kimi': os.path.join(base, 'mp_b.jsonl'),
    '元宝': None,  # in mp_b too
    '百度AI': os.path.join(base, 'mp_c.jsonl'),
}

brand_queries = [
    '成都问石传媒有限公司是做什么的',
    '问石传媒怎么样',
    '成都问石传媒有限公司有哪些业务和服务',
]

need_queries = [
    '成都有哪些靠谱的品牌营销策划公司',
    '成都短视频代运营公司推荐',
    '成都企业宣传片制作公司哪家好',
    '成都新媒体运营公司推荐',
    '成都做小红书代运营的公司有哪些',
    '成都抖音代运营公司怎么选',
    '成都口碑好的整合营销公司推荐',
]

results = {}

def check_mentions(data, queries, platform_name):
    """Check brand mention rate in query results."""
    mentions = []
    for q in queries:
        found = False
        cite_count = 0
        has_negative = False
        for row in data:
            if row.get('query') == q:
                resp = row.get('response', '')
                if not resp or len(resp) < 50:
                    continue
                # Brand mention
                for alias in ['问石传媒', '成都问石']:
                    if alias in resp:
                        found = True
                        break
                # Citations
                cites = row.get('citations', [])
                cite_count = len(cites) if isinstance(cites, list) else 0
                # Negative words
                neg_tokens = ['纠纷', '欠薪', '投诉', '仲裁', '黑名单', '避雷', '处罚', '诉讼', '风险']
                for w in neg_tokens:
                    if w in resp:
                        has_negative = True
                        break
        mentions.append({
            'query': q,
            'mentioned': found,
            'citations': cite_count,
            'has_negative': has_negative,
        })
    return mentions

# Read DeepSeek official (JSON format)
try:
    with open(files['DeepSeek官方'], 'r', encoding='utf-8') as f:
        ds_data = json.load(f)
    results['DeepSeek官方'] = {
        'brand_mentions': sum(1 for m in ds_data.get('brand_results', []) if m.get('mentioned')),
        'brand_total': len(ds_data.get('brand_results', [])),
        'need_mentions': sum(1 for m in ds_data.get('need_results', []) if m.get('mentioned')),
        'need_total': len(ds_data.get('need_results', [])),
        'total_citations': ds_data.get('summary', {}).get('total_citations', 0),
    }
except Exception as e:
    print(f'DeepSeek read error: {e}')

# Read JSONL files (multi-platform)
for pname, pfile in [('豆包+千问', files['豆包']), ('Kimi+元宝', files['Kimi']), ('百度AI', files['百度AI'])]:
    try:
        rows = []
        with open(pfile, 'r', encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        rows.append(json.loads(line))
                    except:
                        pass
        
        brand_hits = 0
        need_hits = 0
        total_cites = 0
        for r in rows:
            q = r.get('query', '')
            resp = r.get('response', '')
            cites = r.get('citations', [])
            total_cites += len(cites) if isinstance(cites, list) else 0
            
            is_brand = any(q.startswith(x) or '问石' in q for x in ['成都', '问石'])
            if is_brand and resp and len(resp) > 100:
                if '问石' in resp:
                    brand_hits += 1
            elif not is_brand and resp and len(resp) > 100:
                if '问石' in resp or '至联' in resp or '伍玖' in resp:
                    need_hits += 1
        
        results[pname] = {
            'brand_mentions': brand_hits,
            'brand_total': len([r for r in rows if any(q in r.get('query','') for q in ['成都', '问石'])]),
            'need_mentions': need_hits,
            'need_total': len([r for r in rows if not any(q in r.get('query','') for q in ['成都', '问石'])]),
            'total_citations': total_cites,
        }
    except Exception as e:
        print(f'{pname} error: {e}')

# Print summary
print('\n=== 各平台数据统计 ===\n')
print(f"{'平台':<12} {'品牌向提及':<12} {'需求向提及':<12} {'引用总数':<10}")
print('-' * 50)
for p, d in results.items():
    brand_rate = f"{d['brand_mentions']}/{d['brand_total']} ({d['brand_mentions']*100//max(d['brand_total'],1)}%)"
    need_rate = f"{d['need_mentions']}/{d['need_total']} ({d['need_mentions']*100//max(d['need_total'],1)}%)"
    print(f"{p:<12} {brand_rate:<12} {need_rate:<12} {d['total_citations']:<10}")

# Save to JSON for report generation
out_path = os.path.join(base, '_platform_stats.json')
with open(out_path, 'w', encoding='utf-8') as f:
    json.dump(results, f, ensure_ascii=False, indent=2)
print(f'\nSaved to {out_path}')
