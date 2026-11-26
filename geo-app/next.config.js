module.exports = {
  reactStrictMode: true,
  poweredByHeader: false,
  // 本项目没有 next/image 素材；关闭不需要的远程/本地图片优化攻击面。
  images: { unoptimized: true },
}
