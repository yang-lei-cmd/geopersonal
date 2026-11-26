// ============================================================
// Jaccard 相似度：两条链路「引用域名集合」的重合度
//
// 口径来源：.spec-workflow/geo-app-quality/sop-pipeline-design.md §6.3
//   A = 链路A引用域名集合（URL → host：小写、去端口、去 www. 前缀、去结尾点）
//   B = 链路B同法
//   J = |A∩B| / |A∪B|
//   A∪B 为空 → J = null
//
// 禁止事项（口径写死，不交给模型）：
//   - 禁止把「没测到」写成 0：0 只表示「两侧都给了引用、但完全不重合」。
//     任一侧没有引用（纯生成链路常见的 0 条链接）都是「不可比」→ null → 闸口 skipped，
//     否则会把「这类通道本来不给链接」误判成「两条链路不一致」，还会白白退回补采；
//   - 禁止在本层四舍五入：闸口比较用的是原始浮点；
//   - 禁止把 path / query / fragment / 端口 / www. 计入域名，只看归一化 host。
//
// 本模块全部为纯函数，零依赖：无法解析的 URL 返回 null（而不是抛错）。
// ============================================================

/**
 * 把一条 URL 归一化成 host。
 *
 * 归一化规则：小写 → 去掉结尾的点 → 去掉 `www.` 前缀。
 * 非 http(s) 协议、空串、无法解析的串一律返回 null。
 */
export function hostOf(url: string): string | null {
  if (typeof url !== "string" || url.length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // 相对路径、裸域名、带空格的杂串都走到这里
    return null;
  }

  // 只认 http(s)：ftp/file/data 等协议不是「引用信源」的统计对象
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  // hostname 已不含端口；URL 解析本身会做小写化，这里再兜一次
  let host = parsed.hostname.toLowerCase();

  // 去掉结尾的点（FQDN 写法 example.com.）
  host = host.replace(/\.+$/, "");

  // 去掉一个 www. 前缀（只去一层，www.www.x.com → www.x.com）
  if (host.startsWith("www.")) host = host.slice(4);

  // 形如 http:///path 的 URL 能解析但 hostname 为空，算不可用
  return host.length > 0 ? host : null;
}

/**
 * 把一组 URL 归一化成去重后的域名数组。
 *
 * 保持首次出现顺序，丢弃 null；大小写/端口/www. 差异会被合并成同一个域名。
 */
export function domainSet(urls: Iterable<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const url of urls) {
    const host = hostOf(url);
    if (host === null || seen.has(host)) continue;
    seen.add(host);
    out.push(host);
  }

  return out;
}

/**
 * 计算两个集合的 Jaccard 相似度。
 *
 * 入参是「域名集合」的迭代器（重复项由 Set 吸收）。
 * @returns |A∩B| / |A∪B| 原始浮点；并集为空（两边都空）时返回 null
 */
export function jaccard(a: Iterable<string>, b: Iterable<string>): number | null {
  const setA = new Set(a);
  const setB = new Set(b);

  // 任一侧为空 = 这一侧「没给出引用」，交集/并集算出来的 0 不是「不一致」而是「不可比」。
  // 真实场景：直连纯生成常常一条链接都不给，检索类链路一次给八个域名——
  // 这时算 0 会让闸口判 rejected 并白白退回补采（重跑多少次都一样），
  // 而正确结论是「引用重合度这一项没测到，只能就其能测的部分下判断」。
  if (setA.size === 0 || setB.size === 0) return null;

  let intersection = 0;
  for (const value of setA) {
    if (setB.has(value)) intersection += 1;
  }

  const union = setA.size + setB.size - intersection;
  return intersection / union;
}
