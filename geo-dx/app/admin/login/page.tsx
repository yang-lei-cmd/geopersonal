"use client";

// ============================================================
// 管理后台登录页
//
// 只做一件事：把一枚运维口令发给服务端校验，换一个带 httpOnly cookie 的会话。
// 凭据来自服务端环境变量 GEO_ADMIN_TOKEN，页面不知道它、也不该知道——
// 这里既没有默认口令，也没有「记住我」，输入框永远不会被填充成它自己。
//
// 失败文案由服务端给（401 凭据不对 / 429 尝试太频繁），前端不自己编：
// 编出来的「用户名或密码错误」会把「被限流」说成「输错了」，让人一直重试。
// ============================================================
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";

export default function AdminLoginPage(): React.ReactElement {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const submit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault();
      if (token.trim().length === 0) {
        setErrors(["请先填写凭据"]);
        return;
      }
      setBusy(true);
      setErrors([]);
      try {
        const res = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
        // 服务端可能返回非 JSON（例如网关层报错），读不动就按 HTTP 状态说话
        const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
        if (!res.ok) {
          setErrors([typeof data?.error === "string" ? data.error : `登录失败（HTTP ${res.status}）`]);
          return;
        }
        router.replace("/admin");
      } catch {
        setErrors(["网络错误，请稍后重试"]);
      } finally {
        setBusy(false);
      }
    },
    [router, token],
  );

  return (
    <main className="shell">
      <div className="login-wrap">
        <div className="card">
          <h1>管理后台</h1>
          <p className="muted" style={{ margin: "4px 0 20px" }}>
            凭据在服务端配置（环境变量 <code className="mono">GEO_ADMIN_TOKEN</code>），这里只做校验，
            既不会显示也不会在前端保存。
          </p>

          <form onSubmit={submit} noValidate>
            <div className="field">
              <label htmlFor="admin-token">管理凭据</label>
              <input
                id="admin-token"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="粘贴 GEO_ADMIN_TOKEN 的值"
              />
            </div>

            {errors.length > 0 && (
              <ul className="err" role="alert">
                {errors.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            )}

            <button type="submit" disabled={busy}>
              {busy ? "验证中…" : "进入"}
            </button>
          </form>

          <p className="muted" style={{ marginTop: 16 }}>
            没有凭据？这一页对未配置的部署是关闭的。 <Link href="/">返回填写页</Link>
          </p>
        </div>
      </div>
    </main>
  );
}
