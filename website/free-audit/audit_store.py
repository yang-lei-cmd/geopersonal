"""Small SQLite persistence boundary for runs, immutable snapshots and leads."""
from __future__ import annotations

import hashlib
import json
import secrets
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator

from audit_config import DB_PATH, LEAD_TTL_DAYS, PRIVACY_VERSION, REPORT_TTL_DAYS


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(value: datetime | None = None) -> str:
    return (value or utcnow()).isoformat()


def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class AuditStore:
    def __init__(self, path: Path | str = DB_PATH) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self.init_db()

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=10000")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_db(self) -> None:
        with self.connection() as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.executescript("""
            CREATE TABLE IF NOT EXISTS runs (
                run_id TEXT PRIMARY KEY,
                brand TEXT NOT NULL,
                website_url TEXT NOT NULL,
                industry_key TEXT NOT NULL,
                industry_label TEXT NOT NULL,
                status TEXT NOT NULL,
                access_token_hash TEXT NOT NULL,
                manage_token_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                finished_at TEXT,
                expires_at TEXT NOT NULL,
                request_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS website_results (
                run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
                result_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS answers (
                answer_id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                question_group TEXT NOT NULL,
                question_text TEXT NOT NULL,
                raw_output TEXT,
                output_sha256 TEXT,
                mention_status TEXT NOT NULL,
                provider TEXT,
                model TEXT,
                provider_response_id TEXT,
                tool_trace_json TEXT NOT NULL,
                citations_json TEXT NOT NULL,
                error_code TEXT,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS ix_answers_run ON answers(run_id);
            CREATE TABLE IF NOT EXISTS snapshots (
                run_id TEXT PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
                snapshot_json TEXT NOT NULL,
                snapshot_sha256 TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS leads (
                lead_id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                email TEXT NOT NULL,
                question TEXT,
                consent_at TEXT NOT NULL,
                privacy_version TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                UNIQUE(run_id, email)
            );
            CREATE TABLE IF NOT EXISTS usage_counters (
                scope TEXT NOT NULL,
                window_start TEXT NOT NULL,
                count INTEGER NOT NULL,
                PRIMARY KEY(scope, window_start)
            );
            """)

    def create_run(self, brand: str, website_url: str, industry_key: str,
                   industry_label: str, include_ai: bool) -> tuple[str, str, str]:
        run_id = uuid.uuid4().hex
        access_token = secrets.token_urlsafe(32)
        manage_token = secrets.token_urlsafe(32)
        created = utcnow()
        request = {"brand": brand, "website_url": website_url, "include_ai": include_ai}
        with self.connection() as conn:
            conn.execute(
                "INSERT INTO runs(run_id,brand,website_url,industry_key,industry_label,status,"
                "access_token_hash,manage_token_hash,created_at,expires_at,request_json) "
                "VALUES(?,?,?,?,?,'running',?,?,?,?,?)",
                (run_id, brand, website_url, industry_key, industry_label,
                 sha256_text(access_token), sha256_text(manage_token), iso(created),
                 iso(created + timedelta(days=REPORT_TTL_DAYS)), json.dumps(request, ensure_ascii=False)),
            )
        return run_id, access_token, manage_token

    def save_website(self, run_id: str, result: dict[str, Any]) -> None:
        with self.connection() as conn:
            conn.execute("INSERT OR REPLACE INTO website_results(run_id,result_json) VALUES(?,?)",
                         (run_id, json.dumps(result, ensure_ascii=False)))

    def save_answer(self, run_id: str, answer: dict[str, Any]) -> str:
        answer_id = uuid.uuid4().hex
        output = answer.get("raw_output")
        with self.connection() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO answers(answer_id,run_id,question_group,question_text,raw_output,"
                "output_sha256,mention_status,provider,model,provider_response_id,tool_trace_json,"
                "citations_json,error_code,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (answer_id, run_id, answer["question_group"], answer["question_text"], output,
                 sha256_text(output) if output else None, answer["mention_status"],
                 answer.get("provider"), answer.get("model"), answer.get("provider_response_id"),
                 json.dumps(answer.get("tool_trace", []), ensure_ascii=False),
                 json.dumps(answer.get("citations", []), ensure_ascii=False),
                 answer.get("error_code"), iso()),
            )
        return answer_id

    def finish_run(self, run_id: str, status: str) -> None:
        with self.connection() as conn:
            conn.execute("UPDATE runs SET status=?,finished_at=? WHERE run_id=?", (status, iso(), run_id))

    def _run(self, conn: sqlite3.Connection, run_id: str) -> sqlite3.Row | None:
        return conn.execute("SELECT * FROM runs WHERE run_id=?", (run_id,)).fetchone()

    def token_role(self, run_id: str, token: str) -> str | None:
        if not token:
            return None
        with self.connection() as conn:
            row = self._run(conn, run_id)
            if row is None:
                return None
            if datetime.fromisoformat(row["expires_at"]) <= utcnow():
                return "expired"
            token_hash = sha256_text(token)
            if secrets.compare_digest(token_hash, row["manage_token_hash"]):
                return "manage"
            if secrets.compare_digest(token_hash, row["access_token_hash"]):
                return "view"
            return None

    def authorize(self, run_id: str, token: str, manage: bool = False) -> str:
        role = self.token_role(run_id, token)
        if role == "manage" or (role == "view" and not manage):
            return role
        if role == "expired":
            raise PermissionError("expired")
        raise PermissionError("denied")

    def save_snapshot(self, run_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        body = dict(snapshot)
        body.pop("snapshot_sha256", None)
        snapshot_sha = sha256_text(json.dumps(body, ensure_ascii=False, sort_keys=True))
        snapshot["snapshot_sha256"] = snapshot_sha
        with self.connection() as conn:
            conn.execute("INSERT OR REPLACE INTO snapshots(run_id,snapshot_json,snapshot_sha256,created_at) VALUES(?,?,?,?)",
                         (run_id, json.dumps(snapshot, ensure_ascii=False, sort_keys=True), snapshot_sha, iso()))
        return snapshot

    def get_snapshot(self, run_id: str) -> dict[str, Any] | None:
        with self.connection() as conn:
            row = conn.execute("SELECT snapshot_json FROM snapshots WHERE run_id=?", (run_id,)).fetchone()
            return json.loads(row["snapshot_json"]) if row else None

    def build_snapshot(self, run_id: str, schema_version: str, question_set_version: str,
                       limitations: list[str]) -> dict[str, Any]:
        with self.connection() as conn:
            run = self._run(conn, run_id)
            if run is None:
                raise KeyError(run_id)
            website = conn.execute("SELECT result_json FROM website_results WHERE run_id=?", (run_id,)).fetchone()
            answers = conn.execute("SELECT * FROM answers WHERE run_id=? ORDER BY created_at,answer_id", (run_id,)).fetchall()
            snapshot = {
                "schema_version": schema_version,
                "run_id": run_id,
                "status": run["status"],
                "created_at": run["created_at"],
                "finished_at": run["finished_at"],
                "expires_at": run["expires_at"],
                "subject": {"brand": run["brand"], "website_url": run["website_url"],
                            "industry_key": run["industry_key"], "industry_label": run["industry_label"]},
                "question_set_version": question_set_version,
                "website": json.loads(website["result_json"]) if website else None,
                "brand_observation": [
                    {"answer_id": answer["answer_id"], "question_group": answer["question_group"],
                     "question_text": answer["question_text"], "raw_output": answer["raw_output"],
                     "output_sha256": answer["output_sha256"], "mention_status": answer["mention_status"],
                     "provider": answer["provider"], "model": answer["model"],
                     "provider_response_id": answer["provider_response_id"],
                     "tool_trace": json.loads(answer["tool_trace_json"]),
                     "citations": json.loads(answer["citations_json"]),
                     "error_code": answer["error_code"], "created_at": answer["created_at"]}
                    for answer in answers
                ],
                "limitations": limitations,
            }
            return snapshot

    @staticmethod
    def snapshot_hash(snapshot: dict[str, Any]) -> str:
        body = dict(snapshot)
        body.pop("snapshot_sha256", None)
        return sha256_text(json.dumps(body, ensure_ascii=False, sort_keys=True))

    def save_lead(self, run_id: str, name: str, email: str, question: str) -> str:
        lead_id = uuid.uuid4().hex
        now = utcnow()
        with self.connection() as conn:
            conn.execute(
                "INSERT INTO leads(lead_id,run_id,name,email,question,consent_at,privacy_version,"
                "created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)",
                (lead_id, run_id, name, email, question, iso(now), PRIVACY_VERSION,
                 iso(now), iso(now + timedelta(days=LEAD_TTL_DAYS))),
            )
        return lead_id

    def consume(self, scope: str, limit: int, window_seconds: int) -> bool:
        now = utcnow()
        window = int(now.timestamp() // window_seconds) * window_seconds
        key = iso(datetime.fromtimestamp(window, timezone.utc))
        with self._lock, self.connection() as conn:
            row = conn.execute("SELECT count FROM usage_counters WHERE scope=? AND window_start=?", (scope, key)).fetchone()
            if row is not None:
                if row["count"] >= limit:
                    return False
                conn.execute("UPDATE usage_counters SET count=count+1 WHERE scope=? AND window_start=?", (scope, key))
                return True
            conn.execute("INSERT INTO usage_counters(scope,window_start,count) VALUES(?,?,1)", (scope, key))
            return True

    def delete_run(self, run_id: str) -> bool:
        with self.connection() as conn:
            exists = self._run(conn, run_id) is not None
            if exists:
                conn.execute("DELETE FROM runs WHERE run_id=?", (run_id,))
            return exists

    def cleanup_expired(self) -> int:
        with self.connection() as conn:
            lead_count = conn.execute("DELETE FROM leads WHERE expires_at<=?", (iso(),)).rowcount
            run_count = conn.execute("DELETE FROM runs WHERE expires_at<=?", (iso(),)).rowcount
            return lead_count + run_count
