import test from "node:test";
import assert from "node:assert/strict";
test("submission public seam loads", async () => {
  const mod = await import("../lib/submission.ts");
  assert.equal(typeof mod.parseSubmission, "function");
  const valid = { brandName: "某品牌", officialSite: "", phone: "13800138000" };
  for (const key of ["brandName", "officialSite", "phone", "email", "industry"]) assert.equal(mod.parseSubmission({ ...valid, [key]: { bad: true } }).ok, false);
  assert.equal(mod.parseSubmission([]).ok, false);
  assert.equal(mod.parseSubmission({ ...valid, officialSite: "https://user:pass@example.com/?token=SECRET#private" }).value.officialSite, "https://example.com");
  for (const value of ["abc", "NaN", "0", "-1", "Infinity", "2.5"]) assert.equal(mod.rateLimitValue(value), 5);
  assert.equal(mod.rateLimitValue("8"), 8);
});
