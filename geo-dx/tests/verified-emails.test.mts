// 邮箱校验记录的本地存储契约：
//   - 记录能原样读回（含脱敏字段），id 形状固定；
//   - 列表按 createdAt 倒序；
//   - 提交体检后能回填 jobId（找不到就静默）；
//   - 超过上限丢最旧的（上限可注入，避免造 5001 条）；
//   - 坏文件隔离留证，读不动一律上抛。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 模块在 import 时就确定了 data 目录，所以必须先设环境变量再动态 import
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dx-verified-"));
process.env.GEO_DATA_DIR = tmp;

const {
  recordVerifiedEmail,
  listVerifiedEmails,
  markVerifiedEmailSubmitted,
  maskEmail,
  isEmailUsedLocally,
  isEmailBoundLocally,
  isEmailExempt,
  bindEmailToJob,
} = await import(
  "../lib/verified-emails.ts"
);

const FILE = path.join(tmp, "verified-emails.json");

function quarantineFiles(): string[] {
  return fs.readdirSync(tmp).filter((name) => name.startsWith("verified-emails.corrupt-"));
}

test("记录一条邮箱校验后能读回，id 形状与脱敏字段都对", () => {
  const record = recordVerifiedEmail({ email: "  Zhang@Company.COM ", ip: "203.0.113.7" });

  assert.match(record.id, /^vmail_\d{14}_[a-z0-9]{6}$/, "id 形如 vmail_<14位时间戳>_<6位随机>");
  assert.equal(record.email, "zhang@company.com", "邮箱归一化为小写去空格");
  assert.equal(record.emailMasked, "z***@company.com", "同时存一份脱敏形态");
  assert.equal(record.jobId, "", "校验时还没有 jobId");

  const all = listVerifiedEmails();
  assert.equal(all.length, 1);
  assert.equal(all[0].id, record.id);
  assert.equal(all[0].ip, "203.0.113.7");
  assert.equal(maskEmail("zhang@company.com"), "z***@company.com");
  assert.equal(maskEmail("not-an-email"), "(invalid)", "畸形输入不能回显原值");
});

test("列表按 createdAt 倒序（最新在前）", () => {
  fs.rmSync(FILE, { force: true });
  const older = {
    id: "vmail_20260101000000_aaa111",
    email: "old@x.com",
    ip: "",
    jobId: "",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const newer = {
    id: "vmail_20260102000000_bbb222",
    email: "new@x.com",
    ip: "",
    jobId: "",
    createdAt: "2026-01-02T00:00:00.000Z",
  };
  fs.writeFileSync(FILE, JSON.stringify([older, newer]), "utf8");

  const all = listVerifiedEmails();
  assert.deepEqual(
    all.map((record) => record.email),
    ["new@x.com", "old@x.com"],
  );
});

test("提交体检后能补上 jobId；找不到时静默", () => {
  const record = recordVerifiedEmail({ email: "mark@x.com", ip: "" });
  const jobId = "dx_20261128000000_abc123";

  markVerifiedEmailSubmitted(record.id, jobId);
  assert.equal(listVerifiedEmails().find((row) => row.id === record.id)?.jobId, jobId);

  // 幂等：重复回填不新增行
  markVerifiedEmailSubmitted(record.id, jobId);
  assert.equal(listVerifiedEmails().filter((row) => row.id === record.id).length, 1);

  // 找不到就静默：不抛、不改动任何行
  const before = listVerifiedEmails().length;
  assert.doesNotThrow(() => markVerifiedEmailSubmitted("vmail_20260101000000_zzz999", jobId));
  assert.equal(listVerifiedEmails().length, before);
});

test("校验过就算用掉；绑定作业只是补 jobId（两个判定必须分开）", async () => {
  const email = "Once@X.com";
  assert.equal(isEmailUsedLocally(email), false, "还没校验过");

  const record = recordVerifiedEmail({ email });
  assert.equal(isEmailUsedLocally(email), true, "校验通过即算用掉免费体检");
  assert.equal(isEmailBoundLocally(email), false, "还没提交体检，不算已绑定作业");

  await bindEmailToJob(email, "dx_20261128000000_once01");
  assert.equal(isEmailBoundLocally(email), true, "提交后绑定作业");
  assert.equal(
    listVerifiedEmails().find((row) => row.id === record.id)?.jobId,
    "dx_20261128000000_once01",
    "应回填到已有的那条校验记录，而不是新增一条",
  );

  // 大小写 / 首尾空格都要归一，否则 'ONCE@X.COM' 就能再白嫖一次
  assert.equal(isEmailUsedLocally("  once@x.com "), true);
  assert.equal(isEmailBoundLocally("  once@x.com "), true);
});

test("白名单邮箱不受「一个邮箱只能用一次」限制（列表来自环境变量）", () => {
  const saved = process.env.GEO_EMAIL_WHITELIST;
  try {
    const email = "vip@corp.example.cn";
    const record = recordVerifiedEmail({ email, jobId: "dx_20261128000000_vip001" });
    assert.equal(isEmailUsedLocally(email), true, "默认算用过");
    assert.equal(isEmailBoundLocally(email), true, "默认算已绑定");

    process.env.GEO_EMAIL_WHITELIST = `  ${email.toUpperCase()} , other@x.com `;
    assert.equal(isEmailExempt(email), true, "名单大小写/空格不敏感");
    assert.equal(isEmailExempt("nobody@x.com"), false);
    assert.equal(isEmailUsedLocally(email), false, "白名单内不算用过");
    assert.equal(isEmailBoundLocally(email), false, "白名单内不算已绑定");

    // 清掉环境变量后恢复限制
    delete process.env.GEO_EMAIL_WHITELIST;
    assert.equal(isEmailUsedLocally(email), true);
    assert.ok(record.id.startsWith("vmail_"));
  } finally {
    if (saved === undefined) delete process.env.GEO_EMAIL_WHITELIST;
    else process.env.GEO_EMAIL_WHITELIST = saved;
  }
});

test("超过上限时丢最旧的（上限可注入）", () => {
  const first = recordVerifiedEmail({ email: "a@x.com" }, { max: 3 });
  const second = recordVerifiedEmail({ email: "b@x.com" }, { max: 3 });
  const third = recordVerifiedEmail({ email: "c@x.com" }, { max: 3 });
  const fourth = recordVerifiedEmail({ email: "d@x.com" }, { max: 3 });

  const all = listVerifiedEmails();
  assert.equal(all.length, 3, "上限 3 就只留 3 条");
  assert.equal(all.some((row) => row.id === first.id), false, "最旧的一条被截断");
  assert.deepEqual(
    new Set(all.map((row) => row.id)),
    new Set([second.id, third.id, fourth.id]),
  );
});

test("带 BOM 的合法文件也要能读（Windows 记事本/PS5 会写 BOM）", () => {
  const backup = fs.readFileSync(FILE, "utf8");
  try {
    const one = {
      id: "vmail_20260103000000_ccc333",
      email: "bom@x.com",
      ip: "",
      jobId: "",
      createdAt: "2026-01-03T00:00:00.000Z",
    };
    fs.writeFileSync(FILE, "\uFEFF" + JSON.stringify([one]), "utf8");
    assert.equal(listVerifiedEmails().some((row) => row.id === "vmail_20260103000000_ccc333"), true);
    assert.equal(quarantineFiles().length, 0, "合法的 BOM 文件不该被隔离");
  } finally {
    fs.writeFileSync(FILE, backup, "utf8");
  }
});

test("内容真的坏了才隔离，并按空库处理", () => {
  const backup = fs.readFileSync(FILE, "utf8");
  try {
    fs.writeFileSync(FILE, "{ 这不是 json", "utf8");
    assert.deepEqual(listVerifiedEmails(), [], "坏内容 → 隔离后按空库处理");

    const quarantined = quarantineFiles();
    assert.equal(quarantined.length, 1, "坏文件应被隔离留证");

    // 隔离后仍能正常写入
    const recovered = recordVerifiedEmail({ email: "after@x.com" });
    assert.equal(listVerifiedEmails()[0]?.id, recovered.id);
  } finally {
    for (const name of quarantineFiles()) fs.rmSync(path.join(tmp, name), { force: true });
    fs.writeFileSync(FILE, backup, "utf8");
  }
});

test("文件读不动时抛错，且不隔离、不写空", () => {
  const backup = fs.readFileSync(FILE, "utf8");
  fs.rmSync(FILE, { force: true });
  fs.mkdirSync(FILE); // readFileSync 抛 EISDIR：典型「读不动但不是内容坏」
  try {
    assert.throws(() => listVerifiedEmails(), /读取失败/, "读失败应上抛，不能静默返回空数组");
    assert.ok(fs.statSync(FILE).isDirectory(), "读失败不能碰现场");
    assert.equal(quarantineFiles().length, 0, "读失败不该把库隔离掉");
  } finally {
    fs.rmSync(FILE, { recursive: true, force: true });
    fs.writeFileSync(FILE, backup, "utf8");
  }
});
