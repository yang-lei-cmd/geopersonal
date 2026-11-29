import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// leads 模块在 import 时就确定了 data 目录，所以必须先设环境变量再动态 import
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dx-leads-"));
process.env.GEO_DATA_DIR = tmp;

const { validateLead, createLead, leadsForJob, purgeExpiredLeads, listLeads } = await import("../lib/leads.ts");

const JOB = "dx_20261127000000_abc123";

test("留资校验：邮箱或手机至少一项，格式不对要拦住", () => {
  const bad = validateLead({ jobId: JOB, name: "", email: "not-an-email", privacyAcknowledged: true });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.ok(bad.errors.some((e) => e.includes("姓名")));
    assert.ok(bad.errors.some((e) => e.includes("邮箱格式")));
  }

  // 两者都空 → 明确要求填一项
  const neither = validateLead({ jobId: JOB, name: "张三", privacyAcknowledged: true });
  assert.equal(neither.ok, false);
  if (!neither.ok) assert.ok(neither.errors.some((e) => e.includes("至少一项")));

  // 手机号格式不对
  const badPhone = validateLead({ jobId: JOB, name: "张三", phone: "12345", privacyAcknowledged: true });
  assert.equal(badPhone.ok, false);

  const longQuestion = validateLead({
    jobId: JOB,
    name: "张三",
    email: "a@b.com",
    question: "x".repeat(1001),
    privacyAcknowledged: true,
  });
  assert.equal(longQuestion.ok, false);

  const badJob = validateLead({ jobId: "junk", name: "张三", email: "a@b.com", privacyAcknowledged: true });
  assert.equal(badJob.ok, false);
});

test("留资校验：必须明示同意隐私政策（缺字段/字符串/假值都不接受）", () => {
  const missing = validateLead({ jobId: JOB, name: "张三", email: "a@b.com" });
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.ok(missing.errors.some((e) => e.includes("隐私政策")));

  const asString = validateLead({ jobId: JOB, name: "张三", email: "a@b.com", privacyAcknowledged: "true" });
  assert.equal(asString.ok, false);

  const asFalse = validateLead({ jobId: JOB, name: "张三", email: "a@b.com", privacyAcknowledged: false });
  assert.equal(asFalse.ok, false);

  const ok = validateLead({ jobId: JOB, name: "张三", email: "a@b.com", privacyAcknowledged: true });
  assert.equal(ok.ok, true);
});

test("留资校验：只填手机号也合法（去空格/短横线）", () => {
  const ok = validateLead({ jobId: JOB, name: "张三", phone: "138 0013 8000", privacyAcknowledged: true });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.phone, "13800138000");
    assert.equal(ok.value.email, "");
  }
});

test("留资校验：合法输入通过并去掉首尾空格", () => {
  const ok = validateLead({
    jobId: JOB,
    name: "  张三 ",
    email: " zhang@company.com ",
    question: " 先修哪项？ ",
    privacyAcknowledged: true,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.name, "张三");
    assert.equal(ok.value.email, "zhang@company.com");
    assert.equal(ok.value.phone, "");
    assert.equal(ok.value.question, "先修哪项？");
  }
});

test("创建留资后能按 jobId 查到；选填项留空也合法", () => {
  const lead = createLead({ jobId: JOB, name: "李四", email: "li@x.com", phone: "", question: "" });
  assert.match(lead.id, /^lead_\d{14}_[a-z0-9]{6}$/);
  const found = leadsForJob(JOB);
  assert.equal(found.length, 1);
  assert.equal(found[0].email, "li@x.com");
  // 别的作业查不到
  assert.equal(leadsForJob("dx_20261127000000_zzz999").length, 0);
});

test("TTL 过期清掉，未过期保留", () => {
  const now = Date.now();
  const fresh = createLead({ jobId: "dx_20261127000001_fresh1", name: "新", email: "n@x.com", phone: "", question: "" });
  assert.ok(fresh.createdAt);

  // 伪造一条 100 天前的记录
  const leads = listLeads();
  const old = {
    id: "lead_old",
    jobId: "dx_20261127000002_old001",
    name: "旧",
    email: "o@x.com",
    question: "",
    createdAt: new Date(now - 100 * 24 * 60 * 60 * 1000).toISOString(),
  };
  const file = path.join(tmp, "leads.json");
  fs.writeFileSync(file, JSON.stringify([...leads, old]), "utf8");

  const removed = purgeExpiredLeads(now);
  assert.equal(removed, 1);
  assert.equal(listLeads().some((lead) => lead.id === "lead_old"), false);
  assert.equal(listLeads().some((lead) => lead.id === fresh.id), true);
});

// ============================================================
// 读取的失败语义（P1-5 的同源缺陷：store.ts 修了，leads.ts 没修）
//
// 旧实现把「读不动」和「内容坏」塞进同一个 catch：一次瞬时读失败就会把
// 正常库改名隔离，改名再失败还会用 "[]" 覆盖主文件 —— 一次抖动清空全部留资。
// 而 TTL 清扫现在挂在 HTTP 读路径上，这个洞的触发面比以前更大。
// ============================================================

const LEADS_FILE = path.join(tmp, "leads.json");

function snapshot(): string | null {
  return fs.existsSync(LEADS_FILE) ? fs.readFileSync(LEADS_FILE, "utf8") : null;
}
function restore(backup: string | null): void {
  if (backup === null) fs.rmSync(LEADS_FILE, { force: true });
  else fs.writeFileSync(LEADS_FILE, backup, "utf8");
}

test("leads.json 带 BOM 也要能读（Windows 记事本/PS5 会写 BOM）", () => {
  const backup = snapshot();
  try {
    const one = {
      id: "lead_bom",
      jobId: JOB,
      name: "带BOM",
      email: "b@x.com",
      question: "",
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(LEADS_FILE, "\uFEFF" + JSON.stringify([one]), "utf8");
    const leads = listLeads();
    assert.equal(leads.some((lead) => lead.id === "lead_bom"), true, "带 BOM 的合法文件不该被当成坏文件");
    const quarantined = fs.readdirSync(tmp).filter((name) => name.startsWith("leads.corrupt-"));
    assert.equal(quarantined.length, 0, "合法的 BOM 文件不该被隔离");
  } finally {
    restore(backup);
  }
});

test("leads.json 读不动时抛错，且不隔离、不写空", () => {
  const backup = snapshot();
  fs.rmSync(LEADS_FILE, { force: true });
  fs.mkdirSync(LEADS_FILE); // readFileSync 抛 EISDIR：典型「读不动但不是内容坏」
  try {
    assert.throws(() => listLeads(), /读取失败/, "读失败应上抛，不能静默返回空数组");
    assert.ok(fs.statSync(LEADS_FILE).isDirectory(), "读失败不能碰现场");
    const quarantined = fs.readdirSync(tmp).filter((name) => name.startsWith("leads.corrupt-"));
    assert.equal(quarantined.length, 0, "读失败不该把库隔离掉");
  } finally {
    fs.rmSync(LEADS_FILE, { recursive: true, force: true });
    restore(backup);
  }
});

test("leads.json 内容真的坏了才隔离，并返回空库", () => {
  const backup = snapshot();
  try {
    fs.writeFileSync(LEADS_FILE, "{ 这不是 json", "utf8");
    const leads = listLeads();
    assert.deepEqual(leads, [], "内容坏 → 隔离后按空库处理");
    const quarantined = fs.readdirSync(tmp).filter((name) => name.startsWith("leads.corrupt-"));
    assert.equal(quarantined.length, 1, "坏文件应被隔离留证");
    for (const name of quarantined) fs.rmSync(path.join(tmp, name), { force: true });
  } finally {
    restore(backup);
  }
});
