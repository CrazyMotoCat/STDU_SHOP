"""Trusted verifier principal, one DB-authored challenge and one real child."""

from __future__ import annotations

import ctypes
import ipaddress
import os
import re
import select
import selectors
import signal
import subprocess
import sys
import time
from pathlib import Path
from threading import Event
from urllib.parse import urlsplit

# Also permit the fixed isolated image pathname under `python -I -B`.
ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))

from db_verify.codec import (  # noqa: E402
    INSTALLATION_SCHEMA,
    LOGIN,
    MAX_INPUT,
    MAX_OUTPUT,
    PROFILE,
    UUID_PATTERN,
    integer,
    matches,
    need,
    now_ms,
    parse_snapshot,
    validate_output,
)
from db_verify.oracle import sha  # noqa: E402

DB_ENV = "M46_XLSX_DB_VERIFIER_DATABASE_URL"
RUN_ENV = "M46_XLSX_RUN_ID"
_PROXY_KEYS = frozenset({"http_proxy", "https_proxy", "all_proxy", "ftp_proxy", "no_proxy"})


def scope(mode="GENUINE"):
    need(
        mode in ("GENUINE", "CONTROLLED")
        and os.environ.get("APP_ENV") == "development"
        and os.environ.get("NODE_ENV") == "test"
        and os.environ.get("M46_ISOLATED_SCAN") == "v1"
        and os.environ.get("M46_XLSX_DB_DRY") == "synthetic-observation-only"
        and (
            os.environ.get("M46_XLSX_DB_CONTRACT_TEST") == "controlled-db-only"
            if mode == "CONTROLLED"
            else "M46_XLSX_DB_CONTRACT_TEST" not in os.environ
        )
        and matches(UUID_PATTERN, os.environ.get(RUN_ENV))
        and not any(k.startswith("PG") or k.lower() in _PROXY_KEYS for k in os.environ)
    )
    if mode == "GENUINE":
        allowed = {
            "M46_ISOLATED_SCAN",
            "M46_XLSX_DB_DRY",
            RUN_ENV,
            DB_ENV,
            "M46_XLSX_SCANNER_IPV4",
            "M46_XLSX_OBSERVER_STOP_NS",
        }
        need(
            not any(
                (k.startswith("M46_") and k not in allowed)
                or (k.endswith("DATABASE_URL") and k != DB_ENV)
                or k in {"REDIS_URL", "MIGRATION_DATABASE_URL"}
                for k in os.environ
            )
        )
    return os.environ[RUN_ENV]


def seal_parent():
    # Child cannot inspect parent environment/FDs through same-UID /proc.
    need(sys.platform == "linux")
    prctl = ctypes.CDLL(None, use_errno=True).prctl
    prctl.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]
    prctl.restype = ctypes.c_int
    need(prctl(4, 0, 0, 0, 0) == 0 and prctl(3, 0, 0, 0, 0) == 0)


def remaining(stop, cancelled):
    left = stop - time.monotonic()
    need(left > 0 and not cancelled.is_set())
    return left


def _db_address(stop, cancelled, host):
    # Fixed internal DB DNS name. Controlled native tests can use only loopback;
    # genuine mode never does. Connection does not inherit libpq DNS overrides.
    if host == "127.0.0.1":
        return host
    need(host == "m46-postgres")
    command = (
        "import socket,sys; a={x[4][0] for x in "
        "socket.getaddrinfo('m46-postgres',5432,socket.AF_UNSPEC,socket.SOCK_STREAM)}; "
        "sys.exit(1) if len(a)!=1 else print(next(iter(a)))"
    )
    out = subprocess.run(
        [sys.executable, "-I", "-S", "-B", "-c", command],
        env={"LANG": "C.UTF-8", "TZ": "UTC"},
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        close_fds=True,
        check=True,
        timeout=min(2.0, remaining(stop, cancelled)),
    ).stdout
    need(0 < len(out) <= 16 and out.endswith(b"\n"))
    address = ipaddress.IPv4Address(out[:-1].decode("ascii"))
    need(
        any(
            address in ipaddress.ip_network(n)
            for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
        )
    )
    remaining(stop, cancelled)
    return str(address)


def poll(conn, stop, cancelled):
    from psycopg2.extensions import POLL_OK, POLL_READ, POLL_WRITE

    while True:
        remaining(stop, cancelled)
        state = conn.poll()
        if state == POLL_OK:
            remaining(stop, cancelled)
            return
        fd = conn.fileno()
        need(state in (POLL_READ, POLL_WRITE) and fd >= 0)
        select.select(
            [fd] if state == POLL_READ else [],
            [fd] if state == POLL_WRITE else [],
            [],
            min(0.1, remaining(stop, cancelled)),
        )


def query(conn, sql, args, stop, cancelled):
    end = min(stop, time.monotonic() + 4.5)
    remaining(end, cancelled)
    with conn.cursor() as cur:
        cur.execute(sql, args)
        poll(conn, end, cancelled)
        # Runtime callers query one wrapper row, not arbitrary bulk results.
        rows = cur.fetchmany(2)
        remaining(end, cancelled)
        need(len(rows) == 1)
        return rows[0]


def connect(stop, cancelled, *, mode="GENUINE", key=DB_ENV, login=LOGIN):
    import psycopg2

    scope(mode)
    seal_parent()
    url = urlsplit(os.environ.get(key, ""))
    need(
        url.scheme in ("postgresql", "postgres")
        and url.hostname
        in (("m46-postgres",) if mode == "GENUINE" else ("m46-postgres", "127.0.0.1"))
        and url.path == "/stdu_m46_isolated"
        and url.username == login
        and not url.query
        and not url.fragment
        and url.password is not None
        and re.fullmatch(r"[A-Za-z0-9_-]{32,64}", url.password)
        and (
            url.port in (None, 5432)
            if url.hostname == "m46-postgres"
            else 1024 <= (url.port or 5432) <= 65535
        )
    )
    end = min(stop, time.monotonic() + 3.0)
    addr = _db_address(end, cancelled, url.hostname)
    conn = psycopg2.connect(
        host=url.hostname,
        hostaddr=addr,
        port=url.port or 5432,
        dbname="stdu_m46_isolated",
        user=login,
        password=url.password,
        async_=True,
        connect_timeout=3,
        application_name="m46_xlsx_db_dry_verifier",
        options="-c statement_timeout=3500 -c lock_timeout=1500 -c transaction_timeout=5000 "
        "-c idle_in_transaction_session_timeout=1000 -c timezone=UTC",
        keepalives=1,
        keepalives_idle=2,
        keepalives_interval=1,
        keepalives_count=3,
        tcp_user_timeout=3500,
    )
    try:
        poll(conn, end, cancelled)
        need(conn.autocommit)
        need(
            query(
                conn,
                "SELECT current_database(),session_user::text,current_user::text,"
                "NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) "
                "FROM pg_roles WHERE rolname=current_user",
                (),
                stop,
                cancelled,
            )
            == ("stdu_m46_isolated", login, login, True)
        )
        return conn
    except Exception:
        conn.close()
        raise


def child(snapshot_text, snapshot, stop_ns, cancelled):
    # Only metadata challenge, absolute monotonic deadline, and two expected
    # public test identities cross to the child. No DB credentials or FDs.
    stop = stop_ns / 1e9
    env = {
        "APP_ENV": "development",
        "NODE_ENV": "test",
        "M46_ISOLATED_SCAN": "v1",
        "M46_XLSX_DB_DRY": "synthetic-observation-only",
        RUN_ENV: snapshot["installation_run"],
        "M46_XLSX_SCANNER_IPV4": os.environ["M46_XLSX_SCANNER_IPV4"],
        "M46_XLSX_OBSERVER_STOP_NS": str(stop_ns),
        "LANG": "C.UTF-8",
        "TZ": "UTC",
    }
    remaining(stop, cancelled)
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
                for key, _ in sel.select(min(0.1, remaining(stop, cancelled))):
                    if key.fileobj is proc.stdin:
                        try:
                            sent += os.write(proc.stdin.fileno(), snapshot_text[sent:])
                        except BlockingIOError:
                            continue
                        if sent == len(snapshot_text):
                            sel.unregister(proc.stdin)
                            proc.stdin.close()
                    else:
                        try:
                            block = os.read(
                                proc.stdout.fileno(), min(16384, MAX_OUTPUT + 2 - len(out))
                            )
                        except BlockingIOError:
                            continue
                        if not block:
                            sel.unregister(proc.stdout)
                        else:
                            need(len(out) + len(block) <= MAX_OUTPUT + 1)
                            out.extend(block)
        while proc.poll() is None:
            try:
                proc.wait(timeout=min(0.1, remaining(stop, cancelled)))
            except subprocess.TimeoutExpired:
                continue
        remaining(stop, cancelled)
        need(proc.returncode == 0 and sent == len(snapshot_text) and out.endswith(b"\n"))
        return validate_output(bytes(out[:-1]), snapshot_text, snapshot, now_ms())
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                proc.kill()
        proc.wait(timeout=2)
        if proc.stdin is not None:
            proc.stdin.close()
        if proc.stdout is not None:
            proc.stdout.close()


def run(document, cancelled):
    run_id = scope()
    need(matches(UUID_PATTERN, document))
    # Initial DB acquisition has a bounded timeout; the wrapper refuses any
    # expired job while acquiring the challenge. Its DB-authored absolute stop
    # supersedes this startup budget and is never refreshed before any scan.
    startup = time.monotonic() + 12
    conn = connect(startup, cancelled)
    try:
        need(
            query(conn, "SELECT * FROM m46.xlsx_dry_identity()", (), startup, cancelled)
            == (run_id, "GENUINE", PROFILE, INSTALLATION_SCHEMA)
        )
        text, generation, digest = query(
            conn, "SELECT * FROM m46.xlsx_dry_snapshot(%s::uuid)", (document,), startup, cancelled
        )
        need(
            type(text) is str
            and 0 < len(text) <= MAX_INPUT
            and text.isascii()
            and integer(generation, 1)
            and bytes(digest).hex() == sha(text.encode("ascii"))
        )
        snap_text = text.encode("ascii")
        mono = time.monotonic_ns()
        wall = now_ms()
        snapshot = parse_snapshot(snap_text, wall, run_id)
        need(snapshot["document_id"] == document and snapshot["negative_generation"] == generation)
        stop_ns = mono + (snapshot["deadline_ms"] - wall - 1) * 1_000_000
        stop = stop_ns / 1e9
        candidate = child(snap_text, snapshot, stop_ns, cancelled)
        # Reserve remaining time for committed DB readback by the owned host.
        remaining(stop - 0.25, cancelled)
        need(
            query(
                conn,
                "SELECT m46.xlsx_dry_record_verifier(%s::text,%s::bigint)",
                (candidate, generation),
                stop - 0.25,
                cancelled,
            )
            == (True,)
        )
        remaining(stop, cancelled)
    finally:
        conn.close()
    return "XLSX_DRY_VERIFIER_RECORDED"


def main():
    try:
        need(len(sys.argv) == 2)
        cancelled = Event()

        def stop(*_):
            cancelled.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, stop)
        print(run(sys.argv[1], cancelled), flush=True)
        return 0
    except Exception:
        print("XLSX dry verifier refused.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
