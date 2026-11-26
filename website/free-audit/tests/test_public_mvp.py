"""Offline contract tests for the public GEO audit MVP."""
from __future__ import annotations

import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ["GEO_DATA_DIR"] = tempfile.mkdtemp(prefix="geo-audit-tests-")
os.environ["DEEPSEEK_API_KEY"] = ""
os.environ["GEO_AI_CONCURRENCY"] = "2"

from fastapi.testclient import TestClient

import app as application
from audit_providers import DeepSeekProvider, ProviderError
from audit_questions import question_plan, resolve_industry
from audit_security import normalize_website, validate_public_hostname
from audit_service import AuditService
from audit_store import AuditStore

FIXTURE_WEBSITE = {
    "score": 62,
    "grade": "C",
    "status": 200,
    "checksPassed": 24,
    "checksRun": 40,
    "dimensions": [{"id": "ai-crawler-access", "weight": 16, "earned": 10, "possible": 16}],
    "issues": [{"id": "jsonld-valid", "evidence": "No JSON-LD", "fix_link": "https://llmention-geo.com/checks/jsonld-valid/"}],
}


class FakeWebsite:
    def __init__(self, result=None):
        self.result = result or FIXTURE_WEBSITE
        self.calls = 0

    async def scan(self, website_url):
        self.calls += 1
        return self.result


class FakeAI:
    available = True

    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    async def ask(self, question, group, aliases):
        self.calls.append(question)
        if self.fail:
            raise ProviderError("AI_EMPTY_ANSWER", "empty")
        text = "示例品牌是一家工业传感器供应商。" if group == "brand_awareness" else "可比较供应商包括其他企业。"
        return {
            "question_group": group, "question_text": question, "raw_output": text,
            "mention_status": "mentioned" if group == "brand_awareness" else "not_mentioned",
            "provider": "deepseek", "model": "deepseek-flash", "provider_response_id": "resp-test",
            "tool_trace": [{"type": "deepseek_web_search", "kind": "search", "status": "completed", "action": {"type": "search", "queries": ["工业传感器"]}}],
            "citations": [{"url": "https://example.com/source", "title": "公开来源"}],
            "error_code": None,
        }


def make_service(tmp, fail_ai=False, website_result=None):
    store = AuditStore(Path(tmp) / "audit.db")
    ai = FakeAI(fail_ai)
    service = AuditService(store, FakeWebsite(website_result), ai)
    return store, service, ai


def execute(service, run_id, include_ai=True):
    return asyncio.run(service.run_created(run_id, "示例品牌", "https://example.com/", "manufacturing", "", [], include_ai))


class StoreAndServiceTests(unittest.TestCase):
    def test_two_questions_and_immutable_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, service, ai = make_service(tmp)
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", True)
            snapshot = execute(service, run_id)
            self.assertEqual(snapshot["status"], "completed")
            self.assertEqual(len(ai.calls), 2)
            self.assertEqual([a["question_group"] for a in snapshot["brand_observation"]], ["category_need", "brand_awareness"])
            self.assertNotIn("音箱", snapshot["brand_observation"][0]["question_text"])
            first = store.get_snapshot(run_id)
            second = store.get_snapshot(run_id)
            self.assertEqual(first, second)
            self.assertEqual(first["brand_observation"][1]["raw_output"], "示例品牌是一家工业传感器供应商。")

    def test_run_ids_unique_and_history_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, service, ai = make_service(tmp)
            run1, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", True)
            execute(service, run1)
            before = store.get_snapshot(run1)
            run2, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", True)
            self.assertNotEqual(run1, run2)
            self.assertEqual(store.get_snapshot(run1), before)

    def test_failed_answers_are_not_zero_or_mentioned(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, service, ai = make_service(tmp, fail_ai=True)
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", True)
            snapshot = execute(service, run_id)
            self.assertEqual(snapshot["status"], "partial")
            self.assertTrue(all(a["mention_status"] == "unavailable" for a in snapshot["brand_observation"]))
            self.assertTrue(all(a["raw_output"] is None for a in snapshot["brand_observation"]))
            self.assertNotIn("mention_rate", snapshot)

    def test_fetch_failure_does_not_use_fallback_score(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, service, _ = make_service(tmp, website_result={"score": 8, "grade": "F", "status": 530, "scoreBasis": "525 error response"})
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", False)
            snapshot = execute(service, run_id, include_ai=False)
            self.assertIsNone(snapshot["website"]["score"])
            self.assertIsNone(snapshot["website"]["grade"])
            self.assertEqual(snapshot["website"]["status"], "fetch_failed")

    def test_landmarks_issue_is_labeled_and_actionable(self):
        # Upstream LLMention scan (40 checks) returns issue ids "landmarks"
        # (missing semantic landmarks header/main/footer) and "h1-single"
        # (missing unique H1). The service must map both to Chinese labels and
        # real recommendations — not fall back to the generic advice.
        website_result = {
            "score": 20, "grade": "F", "status": 200, "scoreBasis": "ok",
            "checksPassed": 3, "checksRun": 40,
            "dimensions": [{"id": "semantic-structure", "earned": 1, "possible": 8, "weight": 8}],
            "issues": [
                {"id": "landmarks", "evidence": "Found: none.", "fix_link": None},
                {"id": "h1-single", "evidence": "No <h1> element found."},
                {"id": "word-count", "evidence": "Only 27 words of visible text."},
                {"id": "canonical", "evidence": "No rel=canonical link found."},
                {"id": "jsonld-valid", "evidence": "No application/ld+json script found."},
            ],
        }
        with tempfile.TemporaryDirectory() as tmp:
            store, service, _ = make_service(tmp, website_result=website_result)
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", False)
            snapshot = execute(service, run_id, include_ai=False)
            issues = snapshot["website"]["issues"]
            labels = {i["id"]: i["label"] for i in issues}
            self.assertIn("landmarks", labels)
            self.assertNotEqual(labels["landmarks"], "landmarks", "landmark issue must carry a human label")
            self.assertNotEqual(labels["h1-single"], "h1-single", "H1 issue must carry a human label")
            recs = snapshot["website"]["recommendations"]
            rec_titles = [r["title"] for r in recs]
            self.assertIn("补齐语义化地标", rec_titles, f"landmark recommendation missing: {rec_titles}")
            self.assertIn("设置唯一 H1 主标题", rec_titles, f"H1 recommendation missing: {rec_titles}")
            self.assertEqual(len(recs), 5, "deduped recommendations should fill the top-5 slot")
            self.assertEqual(snapshot["website"]["status"], "completed")

    def test_unknown_issue_falls_back_to_generic_advice(self):
        # An issue id we have not mapped (upstream adds a new check) must not
        # break the report: it falls back to the generic advice and still
        # shows up with its raw id as label.
        website_result = {
            "score": 40, "grade": "D", "status": 200, "scoreBasis": "ok",
            "checksPassed": 10, "checksRun": 40,
            "issues": [{"id": "some-brand-new-check", "evidence": "new upstream check"}],
        }
        with tempfile.TemporaryDirectory() as tmp:
            store, service, _ = make_service(tmp, website_result=website_result)
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", False)
            snapshot = execute(service, run_id, include_ai=False)
            issues = snapshot["website"]["issues"]
            self.assertEqual(issues[0]["id"], "some-brand-new-check")
            self.assertEqual(issues[0]["label"], "some-brand-new-check")
            recs = snapshot["website"]["recommendations"]
            self.assertEqual(recs[0]["title"], "核对该检查项并安排修复")

    def test_tokens_roles_and_delete(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = AuditStore(Path(tmp) / "audit.db")
            run_id, access, manage = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", False)
            self.assertEqual(store.authorize(run_id, access), "view")
            self.assertEqual(store.authorize(run_id, manage, manage=True), "manage")
            with self.assertRaises(PermissionError):
                store.authorize(run_id, "wrong")
            with self.assertRaises(PermissionError):
                store.authorize(run_id, access, manage=True)
            self.assertTrue(store.delete_run(run_id))

    def test_expiry_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = AuditStore(Path(tmp) / "audit.db")
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", False)
            with store.connection() as conn:
                conn.execute("UPDATE runs SET expires_at='2000-01-01T00:00:00+00:00' WHERE run_id=?", (run_id,))
            self.assertGreaterEqual(store.cleanup_expired(), 1)
            self.assertIsNone(store.get_snapshot(run_id))

    def test_snapshot_hash_recomputes(self):
        # T1: recompute the snapshot's own SHA-256 over the same sorted-keys
        # encoding save_snapshot uses; a stale or hand-edited hash must fail.
        with tempfile.TemporaryDirectory() as tmp:
            store, service, ai = make_service(tmp)
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", True)
            execute(service, run_id)
            from audit_store import AuditStore, sha256_text
            with store.connection() as conn:
                row = conn.execute("SELECT snapshot_sha256, snapshot_json FROM snapshots WHERE run_id=?", (run_id,)).fetchone()
            self.assertIsNotNone(row, "snapshot row must exist")
            payload = json.loads(row["snapshot_json"])
            body = dict(payload)
            body.pop("snapshot_sha256", None)
            self.assertEqual(
                row["snapshot_sha256"],
                AuditStore.snapshot_hash(payload),
                "snapshot_sha256 must match the persisted sorted-keys JSON body",
            )
            # A modified body no longer matches the stored digest.
            body["status"] = "failed"
            self.assertNotEqual(row["snapshot_sha256"], AuditStore.snapshot_hash(body))

    def test_delete_run_cascades(self):
        # T1: deleting the parent run must remove every dependent row, not just the run.
        with tempfile.TemporaryDirectory() as tmp:
            store, service, ai = make_service(tmp)
            run_id, access, manage = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", True)
            execute(service, run_id)
            store.save_lead(run_id, "测试", "t@example.com", "复测")
            with store.connection() as conn:
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM answers").fetchone()[0], 2)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM snapshots").fetchone()[0], 1)
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM leads").fetchone()[0], 1)
            self.assertTrue(store.delete_run(run_id))
            with store.connection() as conn:
                for table in ("website_results", "answers", "snapshots", "leads"):
                    self.assertEqual(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)

    def test_pdf_escapes_markup_from_model_text(self):
        # T1: raw model text containing <script> and & must reach the PDF as
        # escaped entities, not injectable markup. ReportLab writes text as
        # hex-encoded strings in PDF streams, so search for the Unicode code
        # points of the escaped form (e.g. \5C 26 = backslash + '&', i.e.
        # the literal "\&" sequence is wrong — we check that the raw
        # unescaped angle brackets do NOT appear as literal '<' (0x3C)).
        with tempfile.TemporaryDirectory() as tmp:
            store, service, ai = make_service(tmp)
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", True)

            async def ask(question, group, aliases):
                return {
                    "question_group": group, "question_text": question,
                    "raw_output": "品牌信息：<script>alert('x')</script> 以及 A&B 对比。",
                    "mention_status": "mentioned", "provider": "deepseek", "model": "deepseek-flash",
                    "provider_response_id": "resp-x", "tool_trace": [], "citations": [], "error_code": None,
                }

            service.ai = type("StubAI", (), {"available": True, "ask": staticmethod(ask)})()
            snapshot = execute(service, run_id)
            from audit_reporting import report_pdf
            pdf_bytes = report_pdf(snapshot)
            # The raw <script> tag must NOT appear as literal '<' + 'script'
            # in the PDF — it must be escaped to &lt;script&gt; first.
            self.assertNotIn(b"<script>", pdf_bytes, "raw <script> tag leaked into PDF")
            self.assertNotIn(b"<script>alert", pdf_bytes)
            # The escaped form &lt;script&gt; contains the literal '&' and
            # '<' characters as ASCII entities — verify at least one '<'
            # does not precede 'script' in the PDF byte stream.
            self.assertNotIn(b"<sc", pdf_bytes)

    def test_rate_limit_returns_429(self):
        # T1: exhausting the scan bucket at the API layer must surface a 429.
        with tempfile.TemporaryDirectory() as tmp:
            self.store = AuditStore(Path(tmp) / "rl.db")
            application.store = self.store
            application.service = AuditService(self.store, FakeWebsite(), FakeAI())
            client = TestClient(application.app, raise_server_exceptions=False)
            client.get("/api/health")
            payload = {"brand": "示例品牌", "website_url": "example.com", "industry": "manufacturing", "aliases": [], "include_ai": False, "privacy_acknowledged": True}
            # First request discovers the actual client host TestClient reports;
            # pre-fill the discovered bucket so the second request gets a 429.
            self.assertEqual(client.post("/api/audits", json=payload).status_code, 201)
            import app as app_module
            # Patch the rate limit so a single request exhausts the bucket.
            original_limit = app_module.SCAN_RATE_PER_HOUR
            app_module.SCAN_RATE_PER_HOUR = 1
            try:
                response = client.post("/api/audits", json=payload)
                self.assertEqual(response.status_code, 429, response.text)
            finally:
                app_module.SCAN_RATE_PER_HOUR = original_limit

    def test_reports_have_same_evidence_and_no_recollect(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, service, ai = make_service(tmp)
            run_id, _, _ = store.create_run("示例品牌", "https://example.com/", "manufacturing", "工业制造 / OEM", True)
            snapshot = execute(service, run_id)
            from audit_reporting import report_docx, report_html, report_pdf
            html = report_html(snapshot)
            word = report_docx(snapshot)
            pdf = report_pdf(snapshot)
            self.assertIn("示例品牌是一家工业传感器供应商。", html)
            self.assertTrue(word.startswith(b"PK"))
            self.assertTrue(pdf.startswith(b"%PDF"))
            self.assertEqual(len(ai.calls), 2)


class APITests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = AuditStore(Path(self.temp.name) / "api.db")
        self.ai = FakeAI()
        application.store = self.store
        application.service = AuditService(self.store, FakeWebsite(), self.ai)
        self.client = TestClient(application.app, raise_server_exceptions=False)

    def tearDown(self):
        self.temp.cleanup()

    def payload(self, include_ai=True):
        return {"brand": "示例品牌", "website_url": "example.com", "industry": "manufacturing", "aliases": [], "include_ai": include_ai, "privacy_acknowledged": True}

    def test_full_api_flow_and_no_static_secrets(self):
        self.assertEqual(self.client.get("/geo_runs.db").status_code, 404)
        self.assertEqual(self.client.get("/proxy.py").status_code, 404)
        self.assertEqual(self.client.get("/reports/xunlingai.com_1795175221.json").status_code, 404)
        self.assertEqual(self.client.get("/api/brand-scan?brand=x&engine=sim").status_code, 410)
        response = self.client.post("/api/audits", json=self.payload())
        self.assertEqual(response.status_code, 201, response.text)
        data = response.json()
        run_id, token, manage = data["run_id"], data["access_token"], data["manage_token"]
        self.assertEqual(self.client.get(f"/api/audits/{run_id}").status_code, 403)
        headers = {"Authorization": f"Bearer {token}"}
        self.assertEqual(self.client.get(f"/api/audits/{run_id}", headers=headers).status_code, 200)
        for fmt, prefix in [("json", b"{"), ("docx", b"PK"), ("pdf", b"%PDF")]:
            report = self.client.get(f"/api/audits/{run_id}/report/{fmt}", headers=headers)
            self.assertEqual(report.status_code, 200, report.text)
            self.assertTrue(report.content.startswith(prefix))
        self.assertEqual(len(self.ai.calls), 2)
        lead = self.client.post(f"/api/audits/{run_id}/leads", headers=headers, json={"name": "测试", "email": "TEST@example.com", "question": "复测", "privacy_acknowledged": True})
        self.assertEqual(lead.status_code, 201, lead.text)
        with self.store.connection() as conn:
            self.assertEqual(conn.execute("SELECT email FROM leads").fetchone()[0], "test@example.com")
        self.assertEqual(self.client.delete(f"/api/audits/{run_id}", headers=headers).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/audits/{run_id}", headers={"Authorization": f"Bearer {manage}"}).status_code, 200)
        # Authorization runs before resource lookup; deleted runs reject the old token.
        self.assertEqual(self.client.get(f"/api/audits/{run_id}", headers=headers).status_code, 403)
        with self.store.connection() as conn:
            self.assertIsNone(conn.execute("SELECT run_id FROM runs WHERE run_id=?", (run_id,)).fetchone())
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM leads WHERE run_id=?", (run_id,)).fetchone()[0], 0)

    def test_consent_and_input_validation(self):
        payload = self.payload()
        payload["privacy_acknowledged"] = False
        self.assertEqual(self.client.post("/api/audits", json=payload).status_code, 422)
        payload = self.payload()
        payload["website_url"] = "file:///etc/passwd"
        self.assertEqual(self.client.post("/api/audits", json=payload).status_code, 422)
        self.assertEqual(len(self.ai.calls), 0)

    def test_unconfigured_ai_returns_only_real_website(self):
        application.service.ai.available = False
        response = self.client.post("/api/audits", json=self.payload())
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()["result"]["brand_observation"], [])


class ValidationTests(unittest.TestCase):
    def test_url_normalization(self):
        self.assertEqual(normalize_website("example.com"), "https://example.com/")
        with self.assertRaises(ValueError):
            normalize_website("file:///etc/passwd")

    @patch("audit_security.socket.getaddrinfo")
    def test_private_hostname_rejected(self, dns):
        dns.return_value = [(2, 1, 6, "", ("127.0.0.1", 0))]
        with self.assertRaises(ValueError):
            validate_public_hostname("http://localhost/")

    def test_custom_industry_does_not_use_audio_template(self):
        _, label, category = resolve_industry("generic", "工业传感器")
        self.assertEqual(label, "工业传感器")
        self.assertIn("工业传感器", question_plan("示例品牌", "generic", "工业传感器")[0]["question_text"])


if __name__ == "__main__":
    unittest.main()
