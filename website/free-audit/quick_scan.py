#!/usr/bin/env python3
"""Quick scan script - run with: python quick_scan.py [domain1] [domain2] ..."""
import httpx
import sys

def scan(domain):
    try:
        r = httpx.get(f'http://localhost:8765/api/scan?domain={domain}', timeout=15)
        j = r.json()
        score = j.get('score', '?')
        grade = j.get('grade', '?')
        return score, grade
    except Exception as e:
        return 'ERROR', str(e)

if __name__ == '__main__':
    domains = sys.argv[1:] if len(sys.argv) > 1 else ['spobio.com', 'spobel.com', 'xunlingai.com', 'baidu.com']
    
    print('=' * 50)
    print('GEO Scan Report')
    print('=' * 50)
    
    for d in domains:
        score, grade = scan(d)
        status = 'OK' if isinstance(score, int) and score >= 50 else 'FAIL'
        print(f'{status} {d}: {score}/100 (Grade:{grade})')
    
    print('=' * 50)
    
    # Detailed report for xunlingai
    print('\n=== XunlingAI Detail ===')
    r = httpx.get('http://localhost:8765/api/scan?domain=xunlingai.com', timeout=15)
    j = r.json()
    print(f'Score: {j["score"]}/100 (Grade:{j["grade"]})')
    print(f'Checks passed: {j["checksPassed"]}/{j["checksRun"]}')
    print('\nTop Issues:')
    for i in j['issues'][:5]:
        print(f'  - {i["title"]}')
