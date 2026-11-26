"""Append one UTF-8 JSONL record to the local PUA delivery log, byte-exact.

Windows PowerShell 5.1 `Add-Content -Encoding UTF8` re-interprets UTF-8 input as
the ANSI codepage (GBK here), which corrupts Chinese text. This appends raw
UTF-8 bytes instead and verifies every line still parses as JSON.

Usage:
    python append_pua_delivery.py <record.jsonl> [--log PATH] [--backup-suffix TAG]

The record file must contain exactly one JSON object on one line.
"""
import argparse
import json
import shutil
from datetime import datetime
from pathlib import Path

DEFAULT_LOG = Path.home() / ".pua" / "feedback.jsonl"


def parse_args():
    ap = argparse.ArgumentParser()
    ap.add_argument("record", help="path to a one-line JSONL record file")
    ap.add_argument("--log", default=str(DEFAULT_LOG), help="target JSONL log")
    ap.add_argument("--backup-suffix", default=None, help="backup tag, default = record stem")
    return ap.parse_args()


def main():
    args = parse_args()
    log = Path(args.log)
    new = Path(args.record)

    record = new.read_text(encoding="utf-8").strip()
    obj = json.loads(record)  # fail fast if the new record is not valid JSON
    print(f"new record parses: ts={obj['ts']} rating={obj['rating']!r}")

    if log.exists():
        tag = args.backup_suffix or new.stem
        backup = log.with_name(log.name + f".bak-before-{tag}")
        shutil.copy2(log, backup)
        print(f"backed up to {backup}")

    raw = log.read_bytes() if log.exists() else b""
    if raw and not raw.endswith(b"\n"):
        raw += b"\n"
    raw += record.encode("utf-8") + b"\n"
    log.write_bytes(raw)
    print(f"appended; file bytes={len(raw)}")

    # Verify: every non-empty line must be valid JSON, and the last must be ours.
    lines = [ln for ln in log.read_text(encoding="utf-8").splitlines() if ln.strip()]
    bad = []
    for i, ln in enumerate(lines, 1):
        try:
            json.loads(ln)
        except Exception as exc:
            bad.append((i, str(exc)))
    last = json.loads(lines[-1])
    print(f"total_lines={len(lines)} invalid_lines={bad}")
    print(f"last_line_ts={last['ts']} last_flavor={last['flavor']}")
    assert not bad, "invalid JSON lines detected"
    assert last["ts"] == obj["ts"], "last line is not the newly appended record"
    print(f"VERIFIED OK at {datetime.now().astimezone().isoformat()}")


if __name__ == "__main__":
    main()
