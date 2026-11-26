import httpx, json

# Test competitor domains
domains = ['geolix.ai', 'seenfor.ai', 'xqdgeo.com', 'zhituishidai.com', 'pontai.cloud']
print("=== Competitor GEO Scores ===")
for d in domains:
    try:
        r = httpx.get(f"https://llmention-geo.com/api/scan?domain={d}", timeout=15)
        if r.status_code == 200:
            data = r.json()
            score = data.get("score", "?")
            grade = data.get("grade", "?")
            print(f"{d:30s} Score: {score:3d}/100  Grade: {grade}")
        else:
            print(f"{d:30s} Error: HTTP {r.status_code}")
    except Exception as e:
        print(f"{d:30s} Error: {e}")

print()
print("=== XunlingAI Detail ===")
r = httpx.get("https://llmention-geo.com/api/scan?domain=xunlingai.com", timeout=15)
data = r.json()
print(f"Score: {data['score']}/100, Grade: {data['grade']}")
print(f"Checks passed: {data.get('checksPassed')}/{data.get('checksRun')}")
print(f"Status: {data.get('status')}")
print()
print("Dimensions:")
for dim in data.get("dimensions", []):
    earned = dim.get("earned", 0)
    possible = dim.get("possible", dim.get("weight", 100))
    pct = round(earned / possible * 100) if possible > 0 else 0
    label = dim.get("label", dim.get("id", ""))
    weight = dim.get("weight", 0)
    print(f"  {label:30s} {earned:3d}/{possible:3d} ({pct:3d}%) weight={weight}%")
