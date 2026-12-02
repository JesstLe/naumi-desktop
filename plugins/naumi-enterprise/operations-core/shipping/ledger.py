"""Local-only observations. Missing from a filtered export never means resolved."""
from __future__ import annotations

import hashlib
import json
import sqlite3
from collections import Counter
from pathlib import Path

from import_orders import InputError
from reports import write_report

VERSION = "0.1.0"


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def run_id(signature):
    return hashlib.sha256(canonical(signature).encode()).hexdigest()[:20]


def open_ledger(path):
    connection = sqlite3.connect(path, timeout=20)
    connection.row_factory = sqlite3.Row
    version = connection.execute("PRAGMA user_version").fetchone()[0]
    if version not in (0, 1):
        connection.close()
        raise InputError(f"台账版本 {version} 与本版本不匹配，请保留原库并使用对应版本。")
    connection.executescript("""
        CREATE TABLE IF NOT EXISTS cases (
            case_key TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            state TEXT NOT NULL,
            first_seen TEXT NOT NULL,
            last_seen TEXT NOT NULL,
            snapshot_at TEXT NOT NULL,
            last_scope TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS runs (
            run_id TEXT PRIMARY KEY,
            as_of TEXT NOT NULL,
            scope TEXT NOT NULL,
            payload TEXT NOT NULL
        );
        PRAGMA user_version=1;
    """)
    return connection


def persist_report(workspace, cases, source, metadata, signature):
    workspace = Path(workspace).resolve()
    workspace.mkdir(parents=True, exist_ok=True)
    identifier = run_id(signature)
    output = workspace / "reports" / identifier
    database = workspace / "ledger.sqlite3"
    con = open_ledger(database)
    try:
        con.execute("BEGIN IMMEDIATE")
        previous = con.execute("SELECT payload FROM runs WHERE run_id=?", (identifier,)).fetchone()
        if previous:
            report = json.loads(previous["payload"])
            paths = write_report(output, report)
            con.commit()
            return report, paths, True
        unseen = con.execute("SELECT case_key FROM cases WHERE state IN ('open','waiting') AND last_scope=?", (metadata["scope"],)).fetchall()
        current_keys = {c["key"] for c in cases}
        unseen_count = sum(row["case_key"] not in current_keys for row in unseen)
        for case in cases:
            prior = con.execute("SELECT snapshot_at, first_seen FROM cases WHERE case_key=?", (case["key"],)).fetchone()
            case["seen_before"] = prior is not None
            # A re-analysis of an older export must not regress newer lifecycle evidence.
            if prior and (prior["snapshot_at"] > metadata["snapshot_at"] or case.get("snapshot_stale")):
                case["previous_snapshot_ignored"] = True
                continue
            con.execute("""INSERT INTO cases VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(case_key) DO UPDATE SET payload=excluded.payload,
                state=excluded.state,last_seen=excluded.last_seen,
                snapshot_at=excluded.snapshot_at,last_scope=excluded.last_scope""",
                (case["key"], canonical(case), case["state"], metadata["as_of"], metadata["as_of"], metadata["snapshot_at"], metadata["scope"]))
        report = {
            "engine_version": VERSION, "run_id": identifier, "metadata": metadata,
            "source": source, "summary": dict(Counter(c["queue"] for c in cases)),
            "history": {"unseen_open_cases": unseen_count, "missing_orders_auto_closed": 0},
            "cases": cases, "messages_sent": 0,
        }
        paths = write_report(output, report)
        con.execute("INSERT INTO runs VALUES (?, ?, ?, ?)", (identifier, metadata["as_of"], metadata["scope"], canonical(report)))
        con.commit()
        return report, paths, False
    except Exception:
        con.rollback()
        raise
    finally:
        con.close()


def ledger_status(workspace):
    path = Path(workspace).resolve() / "ledger.sqlite3"
    if not path.is_file():
        return {"ledger_exists": False, "cases": 0, "runs": 0, "messages_sent": 0}
    con = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    try:
        counts = dict(con.execute("SELECT state, count(*) FROM cases GROUP BY state").fetchall())
        last = con.execute("SELECT run_id, as_of, scope FROM runs ORDER BY as_of DESC LIMIT 1").fetchone()
        return {"ledger_exists": True, "cases": sum(counts.values()), "runs": con.execute("SELECT count(*) FROM runs").fetchone()[0], "states": counts, "last_run": last, "messages_sent": 0}
    finally:
        con.close()
