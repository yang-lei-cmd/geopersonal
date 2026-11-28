// ============================================================
// next.config.mjs 的 Cache-Control 契约
//
// 线上事故的形状：Next 对预渲染页默认发 `Cache-Control: s-maxage=31536000`（一年），
// 换版后 CDN / 边缘节点继续拿缓存里的旧页面，客户看不到新版本。修法是在 next.config
// 的 headers() 里给 HTML 页面补一条「每次回源校验」，同时**不能**碰静态资源的长缓存。
//
// 这里不起服务器，只把 next.config.mjs 导出的 headers() 拿出来断言，原因有二：
//   1) 这层配置的回归是「悄悄退回一年缓存」，跑一遍 build+curl 才能发现，太慢；
//   2) 真正容易写错的是**规则重叠**：Next 按数组顺序应用命中的规则，同名 key 后写覆盖
//      先写（server/lib/router-utils/resolve-routes.js 里 `resHeaders[key] = value`），
//      所以一条 catch-all 完全可能把 /result/*、/api/* 的 no-store 盖掉。
// ============================================================
import assert from "node:assert/strict";
import test from "node:test";

interface HeaderRule {
  key: string;
  value: string;
}

interface HeaderRoute {
  source: string;
  headers: HeaderRule[];
}

interface NextConfigLike {
  headers: () => Promise<HeaderRoute[]>;
}

// 项目既有约定：项目模块用动态 import（.mjs/.ts 入口在 tsx 下走静态 import 会失败）。
// headers 在 NextConfig 类型里是可选的，这里显式兜一层（顺带让 .mts 也进 tsc 后不留错）。
const nextConfig = (await import("../next.config.mjs")).default as {
  headers?: () => Promise<HeaderRoute[]>;
};
const routes: HeaderRoute[] = (await nextConfig.headers?.()) ?? [];

const CACHE_CONTROL = "cache-control";
const HTML_CACHE_CONTROL = "public, max-age=0, must-revalidate";

/**
 * 把 header 规则的 source 编译成正则。
 *
 * Next 用 path-to-regexp 编译 source，本项目只用到两种形状，用替换就能等价还原：
 *   1) 字面路径 + `:path*` / `:path`   —— /result/:path*、/api/:path*、/:path*
 *   2) 一条带否定前瞻的 catch-all     —— /((?!_next/static|...).*)
 * 实测与 next build 产出的 routes-manifest.headers[].regex 一致（见交付说明）。
 */
function compileSource(source: string): RegExp {
  const pattern = source.replace(/\/:path\*/g, "(?:/.*)?").replace(/\/:path/g, "/[^/]+");
  return new RegExp(`^${pattern}/?$`);
}

function matchingRoutes(pathname: string): HeaderRoute[] {
  return routes.filter((route) => compileSource(route.source).test(pathname));
}

/**
 * 还原浏览器/CDN 实际看到的值。
 * 按数组顺序累积，同名 key 后写覆盖先写 —— 与 Next 的运行时行为一致。
 * 返回 undefined 表示「没有任何规则设置它」，也就是交给 Next 自己的默认值。
 */
function effectiveHeader(pathname: string, key: string): string | undefined {
  let value: string | undefined;
  for (const route of matchingRoutes(pathname)) {
    for (const header of route.headers) {
      if (header.key.toLowerCase() === key.toLowerCase()) value = header.value;
    }
  }
  return value;
}

/** 命中的规则里，真正设置 Cache-Control 的那些（用来断言「不重叠」）。 */
function cacheControlRoutes(pathname: string): HeaderRoute[] {
  return matchingRoutes(pathname).filter((route) =>
    route.headers.some((header) => header.key.toLowerCase() === CACHE_CONTROL),
  );
}

test("存在且只有一条规则负责 HTML 页面的 Cache-Control", () => {
  const hit = cacheControlRoutes("/start");
  assert.equal(hit.length, 1, `/start 应恰好被一条 Cache-Control 规则命中，实际 ${hit.length} 条`);
  const rule = hit[0]!;
  const value = rule.headers.find((header) => header.key.toLowerCase() === CACHE_CONTROL)!.value;
  assert.equal(value, HTML_CACHE_CONTROL);
});

test("预渲染 HTML 页不再带 s-maxage=31536000（线上事故的那个值）", () => {
  for (const pathname of ["/", "/start", "/admin/login"]) {
    const value = effectiveHeader(pathname, CACHE_CONTROL);
    assert.equal(value, HTML_CACHE_CONTROL, pathname);
    assert.ok(!value!.includes("s-maxage=31536000"), `${pathname} 仍然是一年的边缘缓存`);
    // 连 s-maxage 都不许出现：CDN 只要看到它就会自己判长缓存，max-age=0 救不回来。
    assert.ok(!value!.includes("s-maxage"), `${pathname} 不应出现 s-maxage`);
    assert.ok(value!.includes("must-revalidate"), `${pathname} 必须回源校验`);
  }
});

test("规则里的正则实测：/start 匹配，/_next/static 与 /_next/image、/favicon.ico 不匹配", () => {
  const rule = cacheControlRoutes("/start")[0]!;
  const matcher = compileSource(rule.source);

  // HTML 入口：必须被覆盖
  for (const pathname of ["/", "/start", "/admin/login", "/admin/leads"]) {
    assert.equal(matcher.test(pathname), true, `${pathname} 应被 HTML 缓存规则匹配`);
  }

  // 静态资源：绝不能碰，否则 Next 默认的「一年 immutable」会退化成每次回源校验
  for (const pathname of [
    "/_next/static/chunks/x.js",
    "/_next/static/css/app.css",
    "/_next/image",
    "/favicon.ico",
  ]) {
    assert.equal(matcher.test(pathname), false, `${pathname} 不应被 HTML 缓存规则匹配`);
  }
});

test("静态资源仍然没有任何规则改 Cache-Control（保住 Next 默认长缓存）", () => {
  for (const pathname of ["/_next/static/chunks/x.js", "/_next/static/css/app.css", "/favicon.ico"]) {
    assert.equal(effectiveHeader(pathname, CACHE_CONTROL), undefined, `${pathname} 的缓存策略被改动了`);
  }
});

test("带凭据的报告页仍是 no-store，且没有被泛规则盖掉", () => {
  const pathname = "/result/dx_20260101000000_aaaaaa";
  assert.equal(effectiveHeader(pathname, CACHE_CONTROL), "no-store");

  // 不重叠：只能有一条规则设置 Cache-Control，否则「后写覆盖」会让结果取决于数组顺序
  assert.equal(cacheControlRoutes(pathname).length, 1);

  const htmlRule = cacheControlRoutes("/start")[0]!;
  assert.equal(compileSource(htmlRule.source).test(pathname), false, "HTML 泛规则不得匹配 /result/*");
});

test("接口仍是 no-store，且没有被泛规则盖掉", () => {
  for (const pathname of ["/api/health", "/api/diagnose", "/api/result/dx_1"]) {
    assert.equal(effectiveHeader(pathname, CACHE_CONTROL), "no-store", pathname);
    assert.equal(cacheControlRoutes(pathname).length, 1, `${pathname} 被多条规则命中`);
  }

  const htmlRule = cacheControlRoutes("/start")[0]!;
  assert.equal(compileSource(htmlRule.source).test("/api/health"), false, "HTML 泛规则不得匹配 /api/*");
});

test("全站安全头没有被这条缓存规则挤掉", () => {
  for (const pathname of ["/", "/start", "/admin/login", "/api/health"]) {
    assert.equal(effectiveHeader(pathname, "Referrer-Policy"), "no-referrer", pathname);
    assert.equal(effectiveHeader(pathname, "X-Content-Type-Options"), "nosniff", pathname);
  }
});

// ============================================================
// 点击劫持与传输层：报告页含客户数据，不许被任何站点 iframe 套壳；
// 凭据在 URL 上，必须强制 HTTPS。
// 这三条是本轮补的，钉住它们防止被人当"没用的头"删掉。
// ============================================================
test("全站禁止被 iframe 套壳：X-Frame-Options + CSP frame-ancestors 同时存在", () => {
  for (const pathname of ["/", "/result/dx_20260101000000_aaaaaa", "/admin", "/api/health"]) {
    assert.equal(effectiveHeader(pathname, "X-Frame-Options"), "DENY", pathname);
    const csp = effectiveHeader(pathname, "Content-Security-Policy");
    assert.ok(csp, `${pathname} 缺 CSP`);
    assert.match(String(csp), /frame-ancestors 'none'/, pathname);
    // 只写 frame/base/object 三条：不许出现 script-src/style-src，
    // 否则要求页面已经做了 nonce 改造（本项目尚未做，写了会白屏）。
    assert.doesNotMatch(String(csp), /script-src|style-src/, pathname);
  }
});

test("全站强制 HTTPS：HSTS 带 max-age 与 includeSubDomains", () => {
  const hsts = effectiveHeader("/result/dx_20260101000000_aaaaaa", "Strict-Transport-Security");
  assert.ok(hsts, "缺 HSTS");
  assert.match(String(hsts), /max-age=31536000/);
  assert.match(String(hsts), /includeSubDomains/);
});
