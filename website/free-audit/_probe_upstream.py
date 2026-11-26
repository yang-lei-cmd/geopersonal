"""Probe upstream LLMention scan response shape (issues/dimensions ids)."""
import json
import sqlite3

conn = sqlite3.connect(r"E:\geo\website\free-audit\data\audit.db")
rows = conn.execute("SELECT result_json FROM website_results").fetchall()

ids = set()
dims = set()
for r in rows:
    d = json.loads(r[0])
    for i in d.get("issues", []):
        ids.add(i.get("id"))
    for dim in d.get("dimensions", []):
        dims.add((dim.get("id"), dim.get("label")))

print("ISSUE IDS (%d):" % len(ids))
for s in sorted(x for x in ids if x):
    print(" ", s)

print("\nDIMENSIONS (%d):" % len(dims))
for s in sorted(dims, key=lambda t: str(t[0])):
    print(" ", s[0], "|", s[1])

known = {
    "robots-present", "robots-sitemap", "home-200", "sitemap-valid", "content-signal",
    "jsonld-valid", "jsonld-entity", "jsonld-content", "word-count", "sections",
    "extractables", "statistics", "quotations", "authority-citations", "canonical",
    "qa-headings", "faq", "answer-first", "about-contact", "author", "sameas",
    "h1-single", "no-js-dependency", "title", "description", "opengraph", "html-lang",
    "llms-txt", "ai-context-robots", "markdown-alternate", "date-machine",
    "copyright-year", "lang-region", "viewport", "robots-ai-allowed",
}
print("\nMISSING ISSUE LABELS:", sorted(x for x in ids if x and x not in known))

known_dims = {
    "ai-crawler-access", "machine-readability", "content-depth", "citability",
    "answer-readiness", "trust-authority", "semantic-structure", "metadata",
    "llms-txt", "freshness", "multilingual", "delivery",
}
print("MISSING DIMENSION LABELS:", sorted(str(x[0]) for x in dims if x[0] and x[0] not in known_dims))

# sample one issue's full shape
if rows:
    d = json.loads(rows[0][0])
    if d.get("issues"):
        print("\nSAMPLE ISSUE:", json.dumps(d["issues"][0], ensure_ascii=False))
    if d.get("dimensions"):
        print("SAMPLE DIM:", json.dumps(d["dimensions"][0], ensure_ascii=False))
