// 邮箱校验（lib/email-verify.ts + /api/verify-email）的契约测试。
//
// 两条不能破的底线：
//   1) 默认档**不查 DNS**：国内 QQ/163 用户占绝大多数，默认就该放行；
//   2) 任何分支都不能真的出网——strict 分支的 DNS 用注入的 checkMx 打桩。
// 令牌部分要证明四种失效场景：改一位 hmac、改 exp、换邮箱、过期（过期用 ttl=-1 造）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 校验记录会落到 data/ 目录：测试必须隔离，否则会在仓库里写 verified-emails.json，
// 而且上一轮跑剩的记录会让「校验过就算用掉」在下一轮直接 409。
process.env.GEO_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dx-verify-"));

// strict 开关在**调用时**读环境（不是 import 时），但为了不受外部环境干扰，先清干净
delete process.env.GEO_VERIFY_STRICT;
process.env.GEO_VERIFY_SECRET = "email-verify-test-secret";
delete process.env.GEO_RESULT_SECRET;

const {
  normalizeEmail,
  isValidEmail,
  isFreeMailDomain,
  FREE_MAIL_DOMAINS,
  checkMx,
  signEmailToken,
  verifyEmailToken,
  verifyEmailForFreeCheck,
  strictVerifyEnabled,
} = await import("../lib/email-verify");

/** 临时改环境变量，结束时恢复（strict 分支只在这里打开） */
async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// ------------------------------------------------------------
// 归一化 / 格式 / 免费域名
// ------------------------------------------------------------

test("normalizeEmail：trim + 小写，非字符串归一为空串", () => {
  assert.equal(normalizeEmail("  Foo@Bar.COM "), "foo@bar.com");
  assert.equal(normalizeEmail("user@corp.example.cn"), "user@corp.example.cn");
  assert.equal(normalizeEmail(undefined), "");
  assert.equal(normalizeEmail(null), "");
  assert.equal(normalizeEmail(12345), "", "数字不能被 String() 成假地址");
  assert.equal(normalizeEmail({ email: "a@b.com" }), "");
});

test("isValidEmail：至少 local@domain.tld，宽松正则能过的垃圾这里必须拒", () => {
  for (const good of [
    "a@b.com",
    "first.last+tag@sub.example.co",
    "USER@Example.COM",
    "x_y-z@my-company.com.cn",
  ]) {
    assert.equal(isValidEmail(good), true, `应通过：${good}`);
  }

  for (const bad of [
    "",
    "a",
    "a@b",
    "a@b.c", // TLD 只有 1 位
    "@b.com",
    "a@",
    "a@@b.com",
    "a b@c.com",
    "a.@b.com",
    "a..b@c.com",
    "a@b..com",
    "a@-b.com",
    "a@b_c.com",
    "a@.com",
    "a@b.com.", // 末尾点
  ]) {
    assert.equal(isValidEmail(bad), false, `应拒绝：${bad}`);
  }
});

test("isFreeMailDomain：含子域 mail.qq.com，但不误伤 qq.com.cn", () => {
  assert.equal(isFreeMailDomain("a@qq.com"), true);
  assert.equal(isFreeMailDomain("a@mail.qq.com"), true, "子域也算免费邮箱");
  assert.equal(isFreeMailDomain("a@QQ.COM"), true, "大小写不敏感");
  assert.equal(isFreeMailDomain("a@163.com"), true);
  assert.equal(isFreeMailDomain("a@gmx.com"), false, "不在表里的域名不拦");
  assert.equal(isFreeMailDomain("a@qq.com.cn"), false, "qq.com.cn 是另一个域名，不能被子域规则误伤");
  assert.equal(isFreeMailDomain("a@corp.example.cn"), false);
  assert.equal(isFreeMailDomain("not-an-email"), false);
  assert.equal(FREE_MAIL_DOMAINS.includes("qq.com"), true);
  assert.equal(FREE_MAIL_DOMAINS.includes("proton.me"), true);
});

test("checkMx：形状不对直接 false，不出网（测试环境不依赖 DNS）", async () => {
  assert.equal(await checkMx(""), false);
  assert.equal(await checkMx("localhost"), false, "没有点号的域名不查");
  assert.equal(await checkMx("not a domain"), false);
});

// ------------------------------------------------------------
// 令牌
// ------------------------------------------------------------

test("令牌往返：结构是 base64url(email).exp.hmac，自己能验过，大小写写法也能验回", () => {
  const email = "user@corp.example.cn";
  const { token, expiresAt } = signEmailToken(email);
  const parts = token.split(".");

  assert.equal(parts.length, 3);
  assert.equal(Buffer.from(parts[0], "base64url").toString("utf8"), email);
  assert.equal(parts[2].length, 22, "hmac 截 22 位 base64url");
  assert.ok(Number(parts[1]) > Date.now(), "exp 在未来");
  assert.equal(new Date(expiresAt).getTime(), Number(parts[1]), "expiresAt 必须与 exp 一致");
  assert.equal(verifyEmailToken(email, token), true);
  assert.equal(verifyEmailToken("USER@Corp.Example.CN", token), true, "归一化后同一地址");
});

test("篡改令牌一律失效：改 hmac、改 exp、换邮箱、截断、乱给", () => {
  const email = "user@corp.example.cn";
  const { token } = signEmailToken(email);
  const [payload, exp, hmac] = token.split(".");
  const flip = (value: string): string => value.slice(0, -1) + (value.endsWith("A") ? "B" : "A");

  assert.equal(verifyEmailToken(email, `${payload}.${exp}.${flip(hmac)}`), false, "改一位 hmac 即失效");
  assert.equal(verifyEmailToken(email, `${payload}.${Number(exp) + 1000}.${hmac}`), false, "改 exp 等于改签名内容");
  assert.equal(
    verifyEmailToken(email, `${Buffer.from("other@corp.example.cn", "utf8").toString("base64url")}.${exp}.${hmac}`),
    false,
    "换 payload 但 hmac 对不上",
  );
  assert.equal(verifyEmailToken("other@corp.example.cn", token), false, "令牌只对签它的邮箱有效");
  assert.equal(verifyEmailToken(email, token.slice(0, -1)), false);
  assert.equal(verifyEmailToken(email, `${payload}.${exp}`), false, "两段不算令牌");
  assert.equal(verifyEmailToken(email, "not-a-token"), false);
  assert.equal(verifyEmailToken(email, null), false);
  assert.equal(verifyEmailToken(email, 42), false);
});

test("过期令牌失效（ttl 传 -1）", () => {
  const email = "user@corp.example.cn";
  const { token, expiresAt } = signEmailToken(email, -1);
  assert.ok(new Date(expiresAt).getTime() < Date.now(), "exp 已过去");
  assert.equal(verifyEmailToken(email, token), false, "过期即使 hmac 正确也必须 false");
});

// ------------------------------------------------------------
// 主入口：默认宽松 / strict 加严
// ------------------------------------------------------------

test("格式不过 → INVALID_EMAIL，且不签令牌", async () => {
  await withEnv({ GEO_VERIFY_STRICT: undefined }, async () => {
    const result = await verifyEmailForFreeCheck("not-an-email");
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "INVALID_EMAIL");
      assert.ok(!("token" in result), "失败结果里不能带令牌");
    }
  });
});

test("默认宽松：QQ 邮箱放行、不查 MX、method=basic", async () => {
  await withEnv({ GEO_VERIFY_STRICT: undefined }, async () => {
    assert.equal(strictVerifyEnabled(), false);
    let mxQueried = false;
    const result = await verifyEmailForFreeCheck(" 12345@QQ.com ", {
      checkMx: async () => {
        mxQueried = true;
        return false; // 即使 DNS 说收不到，默认档也不该拒
      },
    });

    assert.equal(mxQueried, false, "默认档根本不查 DNS（没有域名也能用）");
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.email, "12345@qq.com", "返回归一化后的地址");
      assert.equal(result.method, "basic");
      assert.equal(verifyEmailToken(result.email, result.token), true);
      assert.ok(new Date(result.expiresAt).getTime() > Date.now());
    }
  });
});

test("strict：免费邮箱被拒 FREE_MAIL_DOMAIN，且在 MX 之前就拦住", async () => {
  await withEnv({ GEO_VERIFY_STRICT: "1" }, async () => {
    let mxQueried = false;
    const result = await verifyEmailForFreeCheck("12345@qq.com", {
      checkMx: async () => {
        mxQueried = true;
        return true;
      },
    });

    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "FREE_MAIL_DOMAIN");
    assert.equal(mxQueried, false, "免费域名不该再浪费一次 DNS 查询");
  });
});

test("strict：MX 查不到 → NO_MX（checkMx 打桩，不真的查 DNS）", async () => {
  await withEnv({ GEO_VERIFY_STRICT: "1" }, async () => {
    const queried: string[] = [];
    const result = await verifyEmailForFreeCheck("person@no-mx.example.cn", {
      checkMx: async (domain) => {
        queried.push(domain);
        return false;
      },
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, "NO_MX");
      assert.match(result.message, /收不到邮件/, "文案要说清是这个域名收不到信");
    }
    assert.deepEqual(queried, ["no-mx.example.cn"], "查询的是域名，不是整个邮箱");
  });
});

test("strict：域名有 MX 才签令牌，method=strict", async () => {
  await withEnv({ GEO_VERIFY_STRICT: "1" }, async () => {
    const result = await verifyEmailForFreeCheck("ceo@corp.example.cn", { checkMx: async () => true });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.method, "strict");
      assert.equal(result.email, "ceo@corp.example.cn");
      assert.equal(verifyEmailToken(result.email, result.token), true);
    }
  });
});

// ------------------------------------------------------------
// HTTP 契约（route handler 直接调用，与 tests/health-route.test.mts 同法）
// ------------------------------------------------------------

test("POST /api/verify-email：成功 200 且带 method；非法 JSON 400；格式错 400", async () => {
  await withEnv({ GEO_VERIFY_STRICT: undefined }, async () => {
    const { resetLimits } = await import("../lib/rate-limit");
    resetLimits();
    const { POST } = await import("../app/api/verify-email/route");
    const ip = { "x-real-ip": "10.20.30.1" };

    const okRes = await POST(
      new Request("http://localhost/api/verify-email", {
        method: "POST",
        headers: { ...ip, "content-type": "application/json" },
        body: JSON.stringify({ email: "Visitor@QQ.com" }),
      }),
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("cache-control"), "no-store");
    const okBody = (await okRes.json()) as { ok: boolean; email: string; token: string; method: string };
    assert.equal(okBody.ok, true);
    assert.equal(okBody.email, "visitor@qq.com");
    assert.equal(okBody.method, "basic");
    assert.equal(verifyEmailToken(okBody.email, okBody.token), true);

    const badJson = await POST(
      new Request("http://localhost/api/verify-email", {
        method: "POST",
        headers: { ...ip, "content-type": "application/json" },
        body: "{oops",
      }),
    );
    assert.equal(badJson.status, 400);
    assert.equal(((await badJson.json()) as { code: string }).code, "INVALID_JSON");

    const badEmail = await POST(
      new Request("http://localhost/api/verify-email", {
        method: "POST",
        headers: { ...ip, "content-type": "application/json" },
        body: JSON.stringify({ email: "nope" }),
      }),
    );
    assert.equal(badEmail.status, 400);
    const badBody = (await badEmail.json()) as { ok: boolean; code: string; message: string };
    assert.equal(badBody.ok, false);
    assert.equal(badBody.code, "INVALID_EMAIL");
    assert.equal(typeof badBody.message, "string");
  });
});

test("POST /api/verify-email：同 IP 超过 10 次/10 分钟 → 429 RATE_LIMITED", async () => {
  await withEnv({ GEO_VERIFY_STRICT: undefined }, async () => {
    const { resetLimits } = await import("../lib/rate-limit");
    resetLimits();
    const { POST } = await import("../app/api/verify-email/route");
    const ip = { "x-real-ip": "10.20.30.99" };
    const make = (index: number): Request =>
      new Request("http://localhost/api/verify-email", {
        method: "POST",
        headers: { ...ip, "content-type": "application/json" },
        body: JSON.stringify({ email: `visitor${index}@corp.example.cn` }),
      });

    for (let i = 0; i < 10; i += 1) {
      const res = await POST(make(i));
      assert.equal(res.status, 200, `第 ${i + 1} 次应放行`);
    }

    const blocked = await POST(make(10));
    assert.equal(blocked.status, 429);
    assert.equal(((await blocked.json()) as { code: string }).code, "RATE_LIMITED");
    assert.ok(Number(blocked.headers.get("retry-after")) > 0, "要告诉前端多久后重试");
  });
});
