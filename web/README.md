# 管理后台（web/）

Vite + React 18 + Ant Design 5 的纯静态后台，产物部署到 CloudBase 静态托管 `admin/` 路径。

## 构建与发布

推荐一条命令（构建 + 内容哈希 cache-busting）：

```powershell
cd E:\geo\web
npm run build:dist
```

`scripts/build.mjs` 做的事（零新依赖，Node ESM）：

1. 用 esbuild CLI（`node_modules\@esbuild\win32-x64\esbuild.exe`，参数与下面的手工命令逐字一致）把 `src/main.jsx` 打到暂存区 `.build-tmp\app.js`；
   暂存区放在 `dist` 之外，是因为 esbuild 会额外输出同名兄弟文件 `.css`——直接写 `dist\assets\app.js.tmp` 会在部署包里留下 `app.js.css` 之类的中间产物。
2. 取构建产物 sha256 的前 10 位作为短哈希。
3. 改写 `dist/index.html`：只把 `assets/app.js` 的引用换成 `assets/app.js?v=<短哈希>`（正则只认 `assets/app.js`，不碰 `app.css`，不碰 CSP meta；脚本内还会校验改写前后 CSP meta 完全一致，不一致就中止）。
4. `dist/assets/app.js` 已存在且哈希相同 → 跳过替换（**幂等**，重复构建不改文件）；否则用同目录 `rename` 原子替换，不会留下半截文件。只有源样式真的变了才顺带同步 `app.css`。
5. 打印最终 `app.js` 字节数、短哈希、`index.html` 里的实际引用。

回到旧的手工命令（等价，不含 cache-busting，不推荐）：

```powershell
node_modules\@esbuild\win32-x64\esbuild.exe src\main.jsx --bundle `
  --outfile=dist\assets\app.js --loader:.js=jsx --jsx=automatic `
  --inject:process-shim.js --minify --target=es2020
```

> `dist/index.html` 是手写产物（含 CSP meta），**不要**用 `vite build` 覆盖它——否则 CSP 会丢。`?v=` 由脚本按构建内容写入，不要手改。

### `?v=` 能解决什么、不能解决什么

`?v=` 是内容哈希，唯一目的是让 **app.js** 在 300s 缓存下也能立刻失效：内容没变 → URL 不变（命中缓存，快）；内容变了 → URL 变（CDN 视为新资源，直接取新版）。

它**不能**解决 `index.html` 自身的缓存：index.html 仍被 CDN 缓存 300s，所以在「发版后到缓存过期」这段窗口里，用户拿到的可能是**旧 index.html**（引用旧 `?v=` 的旧 JS，功能没更新，但不会崩），或刚播完新 index.html 时旧 JS 尚未从边缘节点淘汰。要缩短这个窗口只能靠 index.html 侧的手段：

- 给它配置更短的 TTL / no-store（静态托管侧缓存规则），或
- 发版后对 `admin/index.html`（以及整站）执行一次缓存刷新（`manageGateway purgeCache` / 控制台刷新 CDN），

即：**JS 靠内容哈希，HTML 靠短缓存 + 发版后刷新**，两者缺一不可。

发布：`manageHosting upload localPath=E:\geo\web\dist cloudPath=admin`。

## 角色 → 页面（与后端 ACTION 表一致）

| 页面 | admin | editor | viewer |
|---|---|---|---|
| 用户管理 | ✅ | — | — |
| 内容管理 | ✅ 读写 | ✅ 读写（仅自己创建的可改） | 只读 |
| 线索管理 | ✅ 含明文揭示 | 只读（打码） | 只读（打码） |
| 诊断记录 | ✅ | ✅ | ✅ |
| 导入导出 | ✅ | ✅ | — |
| 操作日志 | ✅ | — | — |

后端读动作：`content_list / lead_list / lead_export / job_list / job_detail`（viewer 起）；
写动作：`content_* / import_csv / export_csv / export_job_*`（editor 起）；
`user_* / log_list / lead_reveal` 仅 admin；`revoke_sessions` 任意登录用户（只能操作自己）。

## 关键约定

- 会话存 sessionStorage（关标签即失效）；`logout()` 会调 `revoke_sessions` 让服务端 `token_epoch+1`，其它标签页经 BroadcastChannel 按 uid 广播下线。
- 时间统一走各页 `fmt()`（本地时区 + 兼容 6 位微秒）。
- 列表筛选「点查询才生效」：`applied` ref 保存已提交条件，翻页不会带上未提交的输入。
- 前端不做打码，只渲染后端返回的 `*_masked` 字段。
