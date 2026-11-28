# 管理后台（web/）

Vite + React 18 + Ant Design 5 的纯静态后台，产物部署到 CloudBase 静态托管 `admin/` 路径。

## 构建与发布

Vite 的 `vite build` 在本机沙箱下会因 esbuild spawn EPERM 失败，实际使用 esbuild CLI：

```powershell
cd E:\geo\web
node_modules\@esbuild\win32-x64\esbuild.exe src\main.jsx --bundle `
  --outfile=dist\assets\app.js --loader:.js=jsx --jsx=automatic `
  --inject:process-shim.js --minify --target=es2020
```

> `dist/index.html` 是手写产物（含 CSP meta），**不要**用 `vite build` 覆盖它——否则 CSP 会丢。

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
