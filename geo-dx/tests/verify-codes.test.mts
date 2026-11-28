// 验证码存储（lib/verify-codes.ts）的契约测试。
//
// 全程不碰 SMTP：这里只 import verify-codes（发信在 lib/mailer，只有 smtpConfigured() 为真
// 才会被 route 调用），并显式清掉 SMTP 环境变量，确保任何路径都不可能真的出网发邮件。
//
// 时间靠 options.now 注入而不是 sleep：10 分钟有效期、60 秒冷却、1 小时全站窗口
// 都必须在一个用例里走完，真等是不可能的。
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 模块在 import 时就用 GEO_DATA_DIR 定位存储文件，所以必须先设环境变量再动态 import
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dx-verify-codes-"));
process.env.GEO_DATA_DIR = tmp;
// 保险：本文件不该有任何路径能发信
delete process.env.GEO_SMTP_USER;
delete process.env.GEO_SMTP_PASS;

const {
  issueCode,
  checkCode,
  discardCode,
  resetVerifyCodes,
  CODE_TTL_MS,
  COOLDOWN_MS,
  EMAIL_MAX_PER_WINDOW,
  GLOBAL_MAX_PER_WINDOW,
} = await import("../lib/verify-codes.ts");

const FILE = path.join(tmp, "verify-codes.json");
/** 固定的「现在」：所有用例都从这里起算，结果可复现 */
const T0 = Date.parse("2026-11-28T00:00:00.000Z");

type Issued = { code: string; expiresAt: string };

/** 收紧类型：失败的用例先 assert.fail（返回 never），之后 TS 才认得出这是成功分支 */
function mustIssue(result: ReturnType<typeof issueCode>): Issued {
  if (!result.ok) assert.fail(`应当发码成功，实际失败：${result.code} ${result.message}`);
  return { code: result.code, expiresAt: result.expiresAt };
}

/** 造一个一定不等于真码的 6 位码（真码可能是 000000，不能硬编码） */
function otherCode(real: string): string {
  return real === "000000" ? "111111" : "000000";
}

function quarantineFiles(): string[] {
  return fs.readdirSync(tmp).filter((name) => name.startsWith("verify-codes.corrupt-"));
}

test("发码：6 位数字、10 分钟有效、落盘只有哈希没有明文", () => {
  resetVerifyCodes();

  const issued = mustIssue(issueCode("  Visitor@QQ.COM ", { now: T0 }));

  assert.match(issued.code, /^\d{6}$/, "验证码必须是 6 位数字");
  assert.equal(
    issued.expiresAt,
    new Date(T0 + CODE_TTL_MS).toISOString(),
    "有效期 10 分钟（expiresAt 是 ISO 时间）",
  );

  const raw = fs.readFileSync(FILE, "utf8");
  const state = JSON.parse(raw) as { entries: Record<string, { hash: string }> };

  assert.deepEqual(
    Object.keys(state.entries),
    ["visitor@qq.com"],
    "邮箱键归一化为小写去空格",
  );
  const expected = crypto.createHash("sha256").update(`${issued.code}visitor@qq.com`).digest("hex");
  assert.equal(state.entries["visitor@qq.com"].hash, expected, "存的是 sha256(code+email)");
  assert.equal(raw.includes(`"code": "${issued.code}"`), false, "文件里不能出现验证码字段名+明文");
});

test("同一邮箱 60 秒冷却：59 秒被拒、61 秒放行", () => {
  resetVerifyCodes();
  mustIssue(issueCode("cool@x.com", { now: T0 }));

  const tooSoon = issueCode("cool@x.com", { now: T0 + COOLDOWN_MS - 1000 });
  assert.equal(tooSoon.ok, false, "冷却期内不能重发");
  if (tooSoon.ok) assert.fail("冷却期内不该发码成功");
  assert.equal(tooSoon.code, "COOLDOWN");
  assert.match(tooSoon.message, /秒后再试/, "要给用户一个明确的等待秒数");

  const later = issueCode("cool@x.com", { now: T0 + COOLDOWN_MS + 1000 });
  assert.equal(later.ok, true, "超过 60 秒可以重发");
});

test("同一邮箱 10 分钟内最多 5 次，第 6 次被拒，窗口滑过后恢复", () => {
  resetVerifyCodes();

  for (let i = 0; i < EMAIL_MAX_PER_WINDOW; i += 1) {
    const issued = issueCode("burst@x.com", { now: T0 + i * (COOLDOWN_MS + 1000) });
    assert.equal(issued.ok, true, `第 ${i + 1} 次应放行`);
  }

  const sixth = issueCode("burst@x.com", { now: T0 + 5 * (COOLDOWN_MS + 1000) });
  assert.equal(sixth.ok, false, "第 6 次应被拒");
  if (sixth.ok) assert.fail("超过窗口上限不该发码成功");
  assert.equal(sixth.code, "TOO_MANY");

  // 第 1 次发码滑出 10 分钟窗口后，额度回来
  const after = issueCode("burst@x.com", { now: T0 + 4 * (COOLDOWN_MS + 1000) + 10 * 60 * 1000 });
  assert.equal(after.ok, true, "窗口滑过去后可以再发");
});

test("错码 5 次作废：前 4 次 WRONG，第 5 次 TOO_MANY，之后连真码也不认", () => {
  resetVerifyCodes();
  const issued = mustIssue(issueCode("wrong@x.com", { now: T0 }));
  const bad = otherCode(issued.code);

  for (let i = 1; i <= 4; i += 1) {
    const result = checkCode("wrong@x.com", bad, { now: T0 });
    assert.equal(result.ok, false, `第 ${i} 次错码应失败`);
    if (result.ok) assert.fail("错码不该通过");
    assert.equal(result.reason, "WRONG", `第 ${i} 次错码应为 WRONG`);
  }

  const fifth = checkCode("wrong@x.com", bad, { now: T0 });
  assert.equal(fifth.ok, false);
  if (fifth.ok) assert.fail("第 5 次错码不该通过");
  assert.equal(fifth.reason, "TOO_MANY", "错满 5 次直接作废");

  const gone = checkCode("wrong@x.com", issued.code, { now: T0 });
  assert.equal(gone.ok, false, "作废后连正确的码也验不过");
  if (gone.ok) assert.fail("作废后不该通过");
  assert.equal(gone.reason, "MISSING", "作废后按「没有这个码」处理");
});

test("超过 10 分钟按过期处理（EXPIRED），不是错码，且只用一次", () => {
  resetVerifyCodes();
  const issued = mustIssue(issueCode("ttl@x.com", { now: T0 }));

  const expired = checkCode("ttl@x.com", issued.code, { now: T0 + CODE_TTL_MS });
  assert.equal(expired.ok, false);
  if (expired.ok) assert.fail("过期码不该通过");
  assert.equal(expired.reason, "EXPIRED", "过期要回 EXPIRED，前端才知道该「重新发送」");

  const again = checkCode("ttl@x.com", issued.code, { now: T0 + CODE_TTL_MS });
  assert.equal(again.ok, false);
  if (again.ok) assert.fail("过期码第二次也不该通过");
  assert.equal(again.reason, "MISSING", "过期条目已被清掉");
});

test("验证码一次性：验过即删", () => {
  resetVerifyCodes();
  const issued = mustIssue(issueCode("once@x.com", { now: T0 }));

  assert.deepEqual(checkCode("once@x.com", issued.code, { now: T0 + 1000 }), { ok: true });

  const reuse = checkCode("once@x.com", issued.code, { now: T0 + 2000 });
  assert.equal(reuse.ok, false, "同一个码不能用第二次");
  if (reuse.ok) assert.fail("复用不该通过");
  assert.equal(reuse.reason, "MISSING");
});

test("大小写与首尾空格归一：同一邮箱共享冷却，也能用另一种写法验过", () => {
  resetVerifyCodes();
  const issued = mustIssue(issueCode("  Mixed@X.COM ", { now: T0 }));

  const clash = issueCode("mixed@x.com", { now: T0 + 1000 });
  assert.equal(clash.ok, false, "换了大小写也还是同一个邮箱，要撞冷却");
  if (clash.ok) assert.fail("同一邮箱不同写法不该绕过冷却");

  assert.deepEqual(
    checkCode(" MIXED@x.com ", issued.code, { now: T0 + 2000 }),
    { ok: true },
    "验码也要归一化，否则永远 MISSING",
  );
});

test("进程重启（内存清空、磁盘保留）后验证码仍可用", () => {
  resetVerifyCodes();
  const issued = mustIssue(issueCode("restart@x.com", { now: T0 }));

  resetVerifyCodes({ keepFile: true }); // 只丢内存：等价于容器重启后 data/ 还在

  assert.deepEqual(
    checkCode("restart@x.com", issued.code, { now: T0 + 3000 }),
    { ok: true },
    "重启不该让客户刚收到的码失效",
  );
});

test("存储文件损坏时隔离留证，并按空库继续", () => {
  resetVerifyCodes();
  fs.writeFileSync(FILE, "{ 这不是 json", "utf8");

  const issued = mustIssue(issueCode("recover@x.com", { now: T0 }));
  assert.equal(quarantineFiles().length, 1, "坏文件应被改名隔离留证");

  assert.deepEqual(checkCode("recover@x.com", issued.code, { now: T0 + 1000 }), { ok: true });

  // 清掉隔离文件，别影响后面的用例
  for (const name of quarantineFiles()) fs.rmSync(path.join(tmp, name), { force: true });
});

test("文件读不动时上抛（不改名、不清空）", () => {
  resetVerifyCodes();
  fs.mkdirSync(FILE); // readFileSync 抛 EISDIR：典型「读不动但不是内容坏」
  try {
    assert.throws(() => issueCode("boom@x.com", { now: T0 }), /读取失败/, "读失败应上抛");
    assert.ok(fs.statSync(FILE).isDirectory(), "读失败不能动现场");
    assert.equal(quarantineFiles().length, 0, "读失败不该把库隔离掉");
  } finally {
    fs.rmSync(FILE, { recursive: true, force: true });
  }
});

test("撤码：发信失败后立刻能重发，但被撤的码不再可用", () => {
  resetVerifyCodes();
  const issued = mustIssue(issueCode("failed@x.com", { now: T0 }));

  discardCode("failed@x.com");

  const stale = checkCode("failed@x.com", issued.code, { now: T0 + 5000 });
  assert.equal(stale.ok, false, "撤掉的码不能再用");
  if (stale.ok) assert.fail("撤掉的码不该通过");
  assert.equal(stale.reason, "MISSING");

  const retry = issueCode("failed@x.com", { now: T0 + 5000 });
  assert.equal(retry.ok, true, "撤码要连冷却一起解掉，否则用户重试会被无理由拒掉 60 秒");
});

test("全站每小时最多 200 次发码，第 201 次被拒", () => {
  resetVerifyCodes();
  // 换一个时间窗起算，避免与前面用例的发码记录纠缠
  const base = T0 + 24 * 60 * 60 * 1000;

  for (let i = 0; i < GLOBAL_MAX_PER_WINDOW; i += 1) {
    const issued = issueCode(`bulk${i}@x.com`, { now: base });
    assert.equal(issued.ok, true, `第 ${i + 1} 个邮箱应放行`);
  }

  const blocked = issueCode("bulk-overflow@x.com", { now: base });
  assert.equal(blocked.ok, false, "全站闸门要拦住第 201 次");
  if (blocked.ok) assert.fail("超过全站上限不该发码成功");
  assert.equal(blocked.code, "GLOBAL_LIMIT");

  const after = issueCode("bulk-overflow@x.com", { now: base + 60 * 60 * 1000 });
  assert.equal(after.ok, true, "一小时后窗口滑过去就能再发");
});
