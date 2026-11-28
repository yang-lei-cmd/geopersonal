/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async rewrites() {
    // 路径式分享链接：/r/<id>/<token> → /result/<id>?t=<token>
    // 有些 IM（微信/企微）转发时会丢掉查询串，路径段不会被丢，所以给出这种更耐转发的形态。
    return [{ source: "/r/:id/:token", destination: "/result/:id?t=:token" }];
  },
  // 本项目没有任何图片素材（报告中只有文字与数字）；关掉图片优化，少一条攻击面。
  images: { unoptimized: true },
  async headers() {
    return [
      {
        // 报告链接把凭据放在 URL 上（?t=）。默认的 Referrer-Policy 会把它
        // 随外链请求带出去（以后页面只要加一个字体/图片就中招），所以全站禁掉 Referer。
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // 点击劫持：报告页含客户数据，不允许被任何站点 iframe 套壳
          { key: "X-Frame-Options", value: "DENY" },
          // 与 X-Frame-Options 同义（老浏览器看前者、新浏览器看这条），
          // 只写这三条指令：不涉及 script/style 加载，不会影响页面渲染。
          // 完整 CSP（script-src/style-src）需要 nonce 改造——本项目页面大量内联 style，
          // 直接上 'self' 会让样式与 Next 的 bootstrap 脚本全崩，留作后续单独做。
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
          },
          // 全站 HTTPS（云托管默认 443），强制浏览器一年内不再降级到 http
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
      {
        // 带凭据的页面与接口一律不缓存：缓存就是第二份副本，且不受 secret 轮换控制。
        source: "/result/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
      {
        // HTML 页面不许被边缘/CDN 长期缓存。
        //
        // Next 对预渲染页（/ 、/start、/admin/login …）默认发
        // `Cache-Control: s-maxage=31536000`（一年），换版后 CDN 会继续给客户旧页面。
        // 这里改成「可缓存、但每次都必须回源校验」，下游禁止再用 s-maxage 判长缓存。
        //
        // 为什么把 /result、/api 也写进否定断言：
        // next.config 的 header 规则按数组顺序应用，命中多条时**后写的覆盖同名 key**
        // （resolve-routes.js 里 `resHeaders[key] = value`），所以不能让这条泛规则
        // 跟上面的 no-store 规则撞在同一个路径上——让每个路径只被一条 Cache-Control 规则命中。
        //
        // /_next/static、/_next/image、/favicon.ico 交给 Next 自己的长缓存（一年、immutable），
        // 这条规则绝不能匹配到它们，否则静态资源会退化成每次回源校验。
        source: "/((?!_next/static|_next/image|favicon.ico|result(?:/|$)|api(?:/|$)).*)",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
      },
    ];
  },
};

export default nextConfig;
