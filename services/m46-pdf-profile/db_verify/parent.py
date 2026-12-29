"""Dedicated verifier login reads its own DB challenge, real fixed scanner child,
and records only the immutable non-authoritative candidate. No worker input.
"""

from __future__ import annotations

import ctypes
import hashlib
import json
import os
import re
import selectors
import signal
import subprocess
import sys
import time
from pathlib import Path
from threading import Event
from urllib.parse import urlsplit

from pdf_text_one.frame import Refused, must
from verifier.evidence import (
    LEASE_RESERVE_MS,
    MAX_INPUT,
    MAX_OUTPUT,
    canonical,
    now_ms,
    parse_lease,
)

ROOT = Path(__file__).resolve().parent
LOGIN = "stdu_m46_pdf_verifier_test"


def scope():
    must(
        os.environ.get("APP_ENV") == "development"
        and os.environ.get("NODE_ENV") == "test"
        and os.environ.get("M46_ISOLATED_SCAN") == "v1"
        and os.environ.get("M46_PDF_DB_DRY") == "synthetic-observation-only"
        and not any(key.startswith("PG") for key in os.environ),
        "ISOLATED_PDF_DRY_REQUIRED",
    )


def seal_parent():
    # Linux same-UID /proc access to the trusted parent's initial environment
    # and descriptors must also be denied, not merely absent from the child
    # exec environment. The hosted container MUST have no CAP_SYS_PTRACE.
    must(sys.platform == "linux", "ISOLATED_PDF_DRY_REQUIRED")
    try:
        prctl = ctypes.CDLL(None, use_errno=True).prctl
        prctl.argtypes = [
            ctypes.c_int,
            ctypes.c_ulong,
            ctypes.c_ulong,
            ctypes.c_ulong,
            ctypes.c_ulong,
        ]
        prctl.restype = ctypes.c_int
        must(
            prctl(4, 0, 0, 0, 0) == 0 and prctl(3, 0, 0, 0, 0) == 0,
            "ISOLATED_PDF_DRY_REQUIRED",
        )  # PR_SET/GET_DUMPABLE
    except (AttributeError, OSError):
        raise Refused("ISOLATED_PDF_DRY_REQUIRED") from None


def connect():
    scope()
    # Reject ambient PGHOSTADDR/PGSERVICE/PGOPTIONS and every other PG*
    # libpq input before import/connect. No alternate routing/configuration.
    seal_parent()
    import psycopg2

    url = urlsplit(os.environ.get("M46_PDF_DB_VERIFIER_DATABASE_URL", ""))
    must(
        url.scheme in ("postgresql", "postgres")
        and url.hostname in ("m46-postgres", "127.0.0.1")
        and url.path == "/stdu_m46_isolated"
        and url.username == LOGIN
        and not url.query
        and not url.fragment
        and url.password is not None
        and re.fullmatch(r"[A-Za-z0-9_-]{32,64}", url.password),
        "ISOLATED_PDF_DRY_REQUIRED",
    )
    conn = psycopg2.connect(
        host=url.hostname,
        port=url.port or 5432,
        dbname="stdu_m46_isolated",
        user=LOGIN,
        password=url.password,
        connect_timeout=3,
        application_name="m46_pdf_dry_verifier",
        options="-c statement_timeout=3500 -c lock_timeout=1500 -c timezone=UTC",
        keepalives=1,
        keepalives_idle=2,
        keepalives_interval=1,
        keepalives_count=3,
        tcp_user_timeout=4000,
    )
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT current_database(),session_user::text,current_user::text,NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) FROM pg_roles WHERE rolname=current_user"
            )
            must(
                cur.fetchone() == ("stdu_m46_isolated", LOGIN, LOGIN, True),
                "ISOLATED_PDF_DRY_REQUIRED",
            )
        return conn
    except Exception:
        conn.close()
        raise


def _unique(pairs):
    out = {}
    for k, v in pairs:
        must(k not in out, "PDF_DRY_INVALID")
        out[k] = v
    return out


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def validate_output(raw, snapshot_text):
    must(
        type(raw) is bytes and 0 < len(raw) <= MAX_OUTPUT + 1 and raw.endswith(b"\n"),
        "PDF_DRY_INVALID",
    )
    try:
        v = json.loads(raw[:-1].decode("ascii"), object_pairs_hook=_unique)
        must(
            type(v) is dict
            and canonical(v) == raw[:-1]
            and v.get("authority") == "NONE"
            and v.get("requires_db_reread") is True
            and v.get("schema") == "m46-pdf-observation-candidate-v1"
            and v.get("observed_environment") == "ISOLATED_SIDECAR"
            and canonical(v.get("lease_snapshot")) == snapshot_text,
            "PDF_DRY_INVALID",
        )
        body = v.pop("body_sha256", None)
        must(
            type(body) is str
            and body == _digest(canonical(v))
            and v.get("manifest_sha256") == _digest(canonical(v.get("manifest"))),
            "PDF_DRY_INVALID",
        )
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise Refused("PDF_DRY_INVALID") from None
    return raw[:-1].decode("ascii")


def child(snapshot, deadline, cancelled):
    # Exact sanitized env, no inherited PG/worker/application/secret vars or
    # FDs. Actual observer child is fixed code; parser child applies seccomp.
    env = {
        "APP_ENV": "development",
        "NODE_ENV": "test",
        "M46_PDF_DB_DRY": "synthetic-observation-only",
        "M46_PDF_EVALUATION": "PDF-TEXT-1",
        "M46_PDF_VERIFIER_ADAPTER": "synthetic-observation-only",
        "LANG": "C.UTF-8",
        "TZ": "UTC",
    }
    proc = subprocess.Popen(
        [sys.executable, "-I", "-B", str(ROOT / "observer_child.py")],
        cwd="/",
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        close_fds=True,
        start_new_session=True,
    )
    sent = 0
    out = bytearray()
    try:
        assert proc.stdin is not None and proc.stdout is not None
        os.set_blocking(proc.stdin.fileno(), False)
        os.set_blocking(proc.stdout.fileno(), False)
        with selectors.DefaultSelector() as sel:
            sel.register(proc.stdin, selectors.EVENT_WRITE)
            sel.register(proc.stdout, selectors.EVENT_READ)
            while sel.get_map():
                remaining = deadline - time.monotonic()
                must(remaining > 0 and not cancelled.is_set(), "LEASE_DEADLINE")
                for key, _ in sel.select(min(0.1, remaining)):
                    if key.fileobj is proc.stdin:
                        try:
                            n = os.write(proc.stdin.fileno(), snapshot[sent:])
                        except BlockingIOError:
                            continue
                        except BrokenPipeError:
                            sel.unregister(proc.stdin)
                            proc.stdin.close()
                            continue
                        sent += n
                        if sent == len(snapshot):
                            sel.unregister(proc.stdin)
                            proc.stdin.close()
                    else:
                        try:
                            block = os.read(proc.stdout.fileno(), 8192)
                        except BlockingIOError:
                            continue
                        if not block:
                            sel.unregister(proc.stdout)
                            proc.stdout.close()
                        else:
                            must(
                                len(out) + len(block) <= MAX_OUTPUT + 1,
                                "PDF_DRY_INVALID",
                            )
                            out.extend(block)
        while proc.poll() is None:
            remaining = deadline - time.monotonic()
            must(remaining > 0 and not cancelled.is_set(), "LEASE_DEADLINE")
            try:
                proc.wait(timeout=min(0.1, remaining))
            except subprocess.TimeoutExpired:
                continue
        must(
            proc.returncode == 0
            and sent == len(snapshot)
            and time.monotonic() < deadline
            and not cancelled.is_set(),
            "PDF_DRY_INVALID",
        )
        return validate_output(bytes(out), snapshot)
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
        proc.wait(timeout=2)
        if proc.stdin is not None:
            proc.stdin.close()
        if proc.stdout is not None:
            proc.stdout.close()


def run(document, cancelled):
    scope()
    must(
        re.fullmatch(
            r"[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}",
            document,
        ),
        "PDF_DRY_INVALID",
    )
    conn = connect()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM m46.pdf_dry_snapshot(%s::uuid)", (document,))
            row = cur.fetchone()
            must(row is not None and cur.fetchone() is None, "PDF_DRY_INVALID")
            snapshot_text, negative_generation, snapshot_sha = row
            snapshot = snapshot_text.encode("ascii")
            must(
                len(snapshot) <= MAX_INPUT
                and type(negative_generation) is int
                and 0 < negative_generation <= 2**53 - 1
                and bytes(snapshot_sha) == hashlib.sha256(snapshot).digest(),
                "PDF_DRY_INVALID",
            )
            start = now_ms()
            meta = parse_lease(snapshot, start)
            must(meta.document_id == document, "PDF_DRY_INVALID")
            deadline = (
                time.monotonic()
                + min(180_000, meta.lease_expires_ms - start - LEASE_RESERVE_MS) / 1000
            )
            candidate = child(snapshot, deadline, cancelled)
            must(
                time.monotonic() < deadline and not cancelled.is_set(), "LEASE_DEADLINE"
            )
            cur.execute(
                "SELECT m46.pdf_dry_record_verifier(%s::text,%s::bigint)",
                (candidate, negative_generation),
            )
            must(cur.fetchone() == (True,), "PDF_DRY_INVALID")
    finally:
        conn.close()
    return "PDF_DRY_VERIFIER_RECORDED"


def main():
    try:
        must(len(sys.argv) == 2, "PDF_DRY_INVALID")
        cancelled = Event()

        def stop(*_):
            cancelled.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, stop)
        print(run(sys.argv[1], cancelled), flush=True)
        return 0
    except Exception:  # noqa: BLE001 -- never log DB credentials or source records.
        print("PDF dry verifier refused.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
