// 逐平台探测红狐端点返回的业务码与总量（只读，消耗少量额度）
import { readFileSync } from "node:fs";

const envTxt = readFileSync("E:/geo/geo-app/redfox-proxy/.env", "utf8");
const key = (envTxt.match(/REDFOX_API_KEY\s*=\s*(.+)/)?.[1] ?? "").trim();
const BASE = "https://redfox.hk";
const kw = process.argv[2] ?? "极氪";

const PLATFORMS = [
  ["B站", "/story/api/bili/data/workSearch", { keyword: kw, page: 1, page_size: 10, order: "time" }],
  ["抖音", "/story/api/dy/data/searchWork", { keyword: kw, page_num: 1, page_size: 10 }],
  ["小红书", "/story/api/xhsUser/searchArticle", { keyword: kw, offset: 0, sort_type: "_0" }],
  ["公众号", "/story/api/gzhData/searchArticle", { keyword: kw, offset: 0, sort_type: "_0" }],
  ["快手", "/story/api/ksAllData/searchWork", { keyword: kw, page: 1, size: 10, sort: "综合" }],
  ["头条", "/story/api/toutiao/searchWork", { keyword: kw, offset: 0 }],
  ["视频号", "/story/api/sphAllData/searchWork", { keyword: kw, page: 1, size: 10, sort: "综合" }],
  ["微博", "/story/api/weibo/ability/searchWork", { searchType: 1, page: "1", keyword: kw, extParam: "", source: "" }],
];

for (const [name, path, body] of PLATFORMS) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const txt = await res.text();
    let j;
    try {
      j = JSON.parse(txt);
    } catch {
      j = { parseError: txt.slice(0, 120) };
    }
    const total = j?.data?.total ?? j?.total;
    const lst = j?.data?.workList ?? j?.data?.list;
    console.log(
      `${name}\tHTTP ${res.status}\tcode=${j?.code}\ttotal=${total}\tlistLen=${Array.isArray(lst) ? lst.length : "n/a"}\t${Date.now() - t0}ms\tmsg=${j?.msg ?? j?.message ?? ""}`
    );
    if (total === undefined && !Array.isArray(lst)) {
      console.log("   keys:", Object.keys(j ?? {}), " dataKeys:", Object.keys(j?.data ?? {}).slice(0, 12));
    }
  } catch (err) {
    console.log(`${name}\tERROR\t${err?.name}: ${err?.message}\t${Date.now() - t0}ms`);
  }
}
