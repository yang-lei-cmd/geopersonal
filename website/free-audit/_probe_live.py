"""Probe live LLMention scan response to confirm all issue/dimension ids."""
import asyncio
import json

import httpx


async def main() -> None:
    url = "https://llmention-geo.com/api/scan"
    async with httpx.AsyncClient(timeout=45, follow_redirects=True) as client:
        r = await client.get(url, params={"domain": "example.com"})
        r.raise_for_status()
        data = r.json()
    print("HTTP", r.status_code, "score", data.get("score"), "grade", data.get("grade"))
    print("checksRun", data.get("checksRun"), "checksPassed", data.get("checksPassed"))
    print("\nISSUES:")
    for i in data.get("issues", []):
        print(" ", i.get("id"), "|", i.get("label") or i.get("title"), "|", (i.get("evidence") or i.get("summary") or "")[:60])
    print("\nDIMENSIONS:")
    for d in data.get("dimensions", []):
        print(" ", d.get("id"), "|", d.get("label"), "| earned", d.get("earned"), "/", d.get("possible"), "weight", d.get("weight"))
    # dump full payload for offline reference
    out = r"E:\geo\website\free-audit\_upstream_sample.json"
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print("\nsaved ->", out)


asyncio.run(main())
