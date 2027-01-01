"""Linux native replay of the actual M2 suites, using only private local services."""

import argparse
import ctypes
import json
import os
import re
import secrets
import shutil
import signal
import socket
import subprocess as sp
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
API = ROOT / "apps/api"
DEFAULT_SUITES = (
    "scale",
    "catalog",
    "import",
    "import-extra",
    "content",
    "content-browser",
)
SUITES = (*DEFAULT_SUITES, "cat03-closed-current")
TESTS = {
    "scale": ["r1-004b.catalog.runtime.test.ts", "-t", "M2-SCALE"],
    "catalog": [
        "r1-004b.catalog.runtime.test.ts",
        "--testTimeout=30000",
        "--hookTimeout=90000",
    ],
    "import": ["r1-006b.import.runtime.test.ts"],
    "import-extra": ["m2-import-enum-base.runtime.test.ts"],
    "content": ["content-runtime.test.ts"],
    "content-browser": ["content-browser-runtime.test.ts"],
    "cat03-closed-current": ["cat03-api-http.test.ts"],
}


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def adopt_own_orphans():
    # A test may start a new session (Next/Chromium). Reparent only descendants
    # of this standalone runner; never examine unrelated command lines or env.
    if sys.platform != "linux" or not Path("/proc/self/task").is_dir():
        raise RuntimeError(
            "Native replay requires Linux child ownership tracking; use stock Docker elsewhere"
        )
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:  # Linux PR_SET_CHILD_SUBREAPER
        raise OSError(ctypes.get_errno(), "Cannot establish owned descendant cleanup")


def children(root):
    # Some Linux sandboxes omit procfs task/children. Query only the specified
    # parent's direct child PIDs; never select global processes, names, argv or env.
    directory = Path(f"/proc/{root}/task")
    if not directory.exists():
        return set()
    entries = list(directory.glob("*/children"))
    if not entries:
        with sp.Popen(
            ["ps", "-o", "pid=", "--ppid", str(root)],
            stdin=sp.DEVNULL,
            stdout=sp.PIPE,
            stderr=sp.DEVNULL,
            text=True,
        ) as reader:
            output, _ = reader.communicate(timeout=3)
            if reader.returncode not in (0, 1):
                raise RuntimeError("Cannot verify direct child PIDs")
            return {int(p) for p in output.split()} - {reader.pid}
    result = set()
    for entry in entries:
        try:
            result.update(int(p) for p in entry.read_text().split())
        except (FileNotFoundError, ProcessLookupError):
            pass
    return result


def group_exists(pgid):
    try:
        os.killpg(pgid, 0)
    except ProcessLookupError:
        return False
    return True


def in_owned_tree(pgid):
    pending = list(children(os.getpid()))
    visited = set()
    while pending:
        pid = pending.pop()
        if pid in visited:
            continue
        visited.add(pid)
        try:
            if os.getpgid(pid) == pgid:
                return True
            pending.extend(children(pid) - visited)
        except ProcessLookupError:
            pass
    return False


def reap_group(child):
    child.poll()
    for pid in children(os.getpid()) - {child.pid}:
        try:
            if os.getpgid(pid) == child.pid:
                os.waitpid(pid, os.WNOHANG)
        except (ChildProcessError, ProcessLookupError):
            pass


def stop(child):
    if getattr(child, "_m2_group_gone", False):
        return
    for sig, timeout in [(None, 0), (signal.SIGTERM, 5), (signal.SIGKILL, 5)]:
        reap_group(child)
        if not group_exists(child.pid):
            child._m2_group_gone = True
            return
        if sig is not None:
            # Even a recycled PID cannot authorize signalling a stranger.
            if child.poll() is not None and not in_owned_tree(child.pid):
                reap_group(child)
                if not group_exists(child.pid):
                    child._m2_group_gone = True
                    return
                raise RuntimeError(
                    "Process group remains but no owned member can be verified; refusing signal"
                )
            try:
                os.killpg(child.pid, sig)
            except ProcessLookupError:
                pass
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            reap_group(child)
            if not group_exists(child.pid):
                child._m2_group_gone = True
                return
            time.sleep(0.05)
    raise RuntimeError("Owned process group did not stop in time")


def cleanup_owned(processes):
    failures = []
    for child in reversed(processes):
        try:
            stop(child)
        except Exception as error:  # noqa: BLE001 -- never abandon the other owned groups
            failures.append(f"owned group {child.pid}: {error}")
    # Reap detached sessions too. Only our direct children can be waited on.
    # An unreaped child PID cannot be reused until this parent collects it.
    for sig, timeout in [(signal.SIGTERM, 3), (signal.SIGKILL, 5)]:
        deadline = time.monotonic() + timeout
        while (owned := children(os.getpid())) and time.monotonic() < deadline:
            for pid in owned:
                try:
                    if os.waitpid(pid, os.WNOHANG)[0] == 0:
                        os.kill(pid, sig)
                except (ChildProcessError, ProcessLookupError):
                    pass
                except OSError as error:
                    failures.append(f"owned child {pid}: {error}")
            time.sleep(0.05)
    remaining = children(os.getpid())
    for child in processes:
        if not getattr(child, "_m2_group_gone", False) and group_exists(child.pid):
            remaining.add(child.pid)
    if remaining:
        failures.append(f"Unverified shutdown of owned IDs {sorted(remaining)}")
    return failures, not remaining


def ready(child, endpoint):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline and child.poll() is None:
        try:
            with socket.create_connection(("127.0.0.1", endpoint), timeout=0.25):
                return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("Owned loopback service did not start")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--pg-bin",
        required=True,
        type=Path,
        help="directory with PostgreSQL 18.6 initdb/postgres",
    )
    parser.add_argument(
        "--psql", required=True, type=Path, help="PostgreSQL 18.6 client"
    )
    parser.add_argument(
        "--redis-bin",
        required=True,
        type=Path,
        help="directory with Redis 8.10.1 server/cli",
    )
    parser.add_argument(
        "--pg-lib", type=Path, help="shared libs for native PostgreSQL, if needed"
    )
    parser.add_argument(
        "--chromium",
        type=Path,
        help="Chromium executable for the independently gated content browser",
    )
    parser.add_argument(
        "--evidence",
        required=True,
        type=Path,
        help="new directory, must not already exist",
    )
    parser.add_argument("--zone", choices=("UTC", "Europe/Berlin"), default="UTC")
    parser.add_argument("--suites", nargs="+", choices=SUITES, default=DEFAULT_SUITES)
    args = parser.parse_args()
    if sys.platform != "linux":
        raise RuntimeError("Use the stock Docker runner outside Linux")
    # Prisma and Next can load env files themselves. Refuse rather than read,
    # edit or rename existing operator credentials; run in a clean checkout.
    for folder in (
        ROOT,
        API,
        ROOT / "apps/web",
        ROOT / "services/ingestion",
        ROOT / "apps/web/.next/standalone/apps/web",
    ):
        if any(p.is_file() and p.name != ".env.example" for p in folder.glob(".env*")):
            raise RuntimeError(
                "Refusing a checkout containing environment files; use a clean test worktree"
            )
    suites = list(dict.fromkeys(args.suites))
    if "cat03-closed-current" in suites and set(suites) - {
        "cat03-closed-current",
        "content",
        "content-browser",
    }:
        raise RuntimeError("CAT-03 requires its own compatible disposable owner lab")
    owner_role = "lab_owner" if "cat03-closed-current" in suites else "postgres"
    if any(s in suites for s in ("scale", "content-browser")):
        for path in ("server.js", ".next/static"):
            if not (ROOT / "apps/web/.next/standalone/apps/web" / path).exists():
                raise RuntimeError(
                    "Build and stage the production Next standalone bundle first"
                )
    if "content-browser" in suites and (
        not args.chromium or not args.chromium.is_file()
    ):
        raise RuntimeError(
            "content-browser requires the exact local Chromium executable"
        )
    pg = args.pg_bin.resolve()
    redis = args.redis_bin.resolve()
    psql = args.psql.resolve()
    out = args.evidence.resolve()
    for executable in (
        pg / "initdb",
        pg / "postgres",
        psql,
        redis / "redis-server",
        redis / "redis-cli",
    ):
        if not executable.is_file():
            raise RuntimeError("Local tool not found: " + executable.name)
    base = {
        k: os.environ[k]
        for k in ("PATH", "HOME", "PLAYWRIGHT_BROWSERS_PATH")
        if k in os.environ
    }
    base.update(
        LC_ALL="C.UTF-8",
        LANG="C.UTF-8",
        CI="true",
        NEXT_TELEMETRY_DISABLED="1",
        RAYON_NUM_THREADS="2",
    )
    pg_env = dict(
        base, **({"LD_LIBRARY_PATH": str(args.pg_lib.resolve())} if args.pg_lib else {})
    )
    for command, version, env in [
        ([pg / "postgres", "--version"], r"\b18\.6\b", pg_env),
        ([psql, "--version"], r"\b18\.6\b", pg_env),
        ([redis / "redis-server", "--version"], r"\bv=8\.10\.1\b", base),
        (["node", "--version"], r"^v24\.19\.0$", base),
    ]:
        if not re.search(version, sp.check_output(command, env=env, text=True).strip()):
            raise RuntimeError("Unexpected tool version: " + str(command[0]))
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    pts = []
    summary = {
        "native": True,
        "dockerUsed": False,
        "dbTimezone": args.zone,
        "sourceCommit": sp.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
        ).strip(),
        "sourceTree": sp.check_output(
            ["git", "rev-parse", "HEAD^{tree}"], cwd=ROOT, text=True
        ).strip(),
        "suites": {},
        "profiles": {},
        "cleaned": False,
    }

    def call(command, env, cwd=ROOT, capture=False, log=None):
        value = sp.run(
            command,
            cwd=cwd,
            env=env,
            check=True,
            timeout=180,
            stdin=sp.DEVNULL,
            stdout=sp.PIPE if capture else log,
            stderr=log,
            text=True,
        )
        return value.stdout.strip() if capture else None

    def record():
        (out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")

    for suite in suites:
        summary["suites"][suite] = {"status": "NOT_RUN"}
    record()

    adopt_own_orphans()

    def interrupted(signum, _frame):
        raise InterruptedError(f"Native M2 runner interrupted by signal {signum}")

    old = {
        sig: signal.signal(sig, interrupted) for sig in (signal.SIGTERM, signal.SIGINT)
    }
    tmp = Path(tempfile.mkdtemp(prefix="stdu-m2-catalog-owned-"))
    base["TMPDIR"] = str(tmp)
    selected_ports = []
    with (out / "setup.log").open("w") as log:

        def launch(command, env, name, cwd=ROOT):
            with (out / (name + ".log")).open("w") as stream:
                child = sp.Popen(
                    [str(x) for x in command],
                    cwd=cwd,
                    env=env,
                    stdin=sp.DEVNULL,
                    stdout=stream,
                    stderr=stream,
                    start_new_session=True,
                )
            pts.append(child)
            return child

        try:
            pw, runtime, key = [secrets.token_hex(32) for _ in range(3)]
            pg_port, redis_port, parser_port = [port() for _ in range(3)]
            if len({pg_port, redis_port, parser_port}) != 3:
                raise RuntimeError("Ephemeral port collision; retry")
            selected_ports = [pg_port, redis_port] + (
                [parser_port] if set(suites) & {"import", "import-extra"} else []
            )
            pwfile = tmp / "initpw"
            pwfile.touch(mode=0o600)
            pwfile.write_text(pw)
            files = tmp / ("stdu-r1-006b-private-files-" + secrets.token_hex(8))
            files.mkdir(mode=0o700)
            call(
                [
                    pg / "initdb",
                    "-D",
                    tmp / "data",
                    "-U",
                    owner_role,
                    "--auth-host=scram-sha-256",
                    "--auth-local=scram-sha-256",
                    "--pwfile",
                    pwfile,
                    "--encoding=UTF8",
                    "--locale=C",
                ],
                pg_env,
                log=log,
            )
            post = launch(
                [
                    pg / "postgres",
                    "-D",
                    tmp / "data",
                    "-h",
                    "127.0.0.1",
                    "-p",
                    pg_port,
                    "-c",
                    "unix_socket_directories=",
                    "-c",
                    "timezone=" + args.zone,
                ],
                pg_env,
                "postgres",
            )
            ready(post, pg_port)
            # Do not put even a disposable Redis password on the process command line.
            rc = tmp / "redis.conf"
            rc.touch(mode=0o600)
            rc.write_text(
                f'bind 127.0.0.1\nport {redis_port}\ndir "{tmp}"\nappendonly no\nsave ""\nrequirepass {key}\n'
            )
            cache = launch([redis / "redis-server", rc], base, "redis")
            ready(cache, redis_port)

            def sql(db, query):
                call(
                    [
                        psql,
                        "-X",
                        "--set",
                        "ON_ERROR_STOP=1",
                        "-h",
                        "127.0.0.1",
                        "-p",
                        str(pg_port),
                        "-U",
                        owner_role,
                        "-d",
                        db,
                        "-c",
                        query,
                    ],
                    dict(pg_env, PGPASSWORD=pw),
                    log=log,
                )

            # TCP binding alone is earlier than database readiness. Authenticate
            # to this fresh cluster before even attempting a disposable DDL.
            deadline = time.monotonic() + 15
            while True:
                try:
                    sql("postgres", "SELECT 1")
                    break
                except sp.CalledProcessError:
                    if time.monotonic() > deadline or post.poll() is not None:
                        raise
                    time.sleep(0.15)
            pong = call(
                [redis / "redis-cli", "-h", "127.0.0.1", "-p", str(redis_port), "PING"],
                dict(base, REDISCLI_AUTH=key),
                capture=True,
                log=log,
            )
            if pong != "PONG":
                raise RuntimeError("Owned Redis did not authenticate")
            sql(
                "postgres",
                f"DO $$ BEGIN IF current_setting('TimeZone') <> '{args.zone}' THEN RAISE EXCEPTION 'Unexpected disposable database timezone'; END IF; END $$",
            )
            name = "stdu_r1_006b_test"
            sql("postgres", "CREATE DATABASE " + name)
            sql(
                name,
                "CREATE SCHEMA r1_006b_runtime_sentinel; CREATE TABLE r1_006b_runtime_sentinel.marker (key text PRIMARY KEY,value text NOT NULL); INSERT INTO r1_006b_runtime_sentinel.marker VALUES ('preserved','no volume or migration cleanup')",
            )

            def urls(db):
                ou = f"postgresql://{owner_role}:{pw}@127.0.0.1:{pg_port}/{db}"
                ru = f"postgresql://stdu_runtime:{runtime}@127.0.0.1:{pg_port}/{db}"
                return {
                    "MIGRATION_DATABASE_URL": ou,
                    "DATABASE_URL": ru,
                    "STAFF_DATABASE_URL": ru,
                }

            env = dict(
                base,
                **urls(name),
                STDU_RUNTIME_PASSWORD=runtime,
                REDIS_URL=f"redis://default:{key}@127.0.0.1:{redis_port}/0",
                R1_006B_TEST_ADMIN_EMAIL="m2-"
                + secrets.token_hex(8)
                + "@example.invalid",
                R1_006B_TEST_ADMIN_PASSWORD="M2-" + secrets.token_hex(24),
                INGESTION_INTERNAL_URL=f"http://127.0.0.1:{parser_port}",
                FILE_STORAGE_ROOT=str(files),
                APP_ENV="development",
                HOST="127.0.0.1",
                PORT="3001",
                COOKIE_PROFILE="loopback",
                STAFF_ORIGINS="http://127.0.0.1:3000",
                SESSION_HMAC_KEY=secrets.token_hex(32),
                RATE_LIMIT_KEY=secrets.token_hex(32),
            )
            call(["node", "scripts/m2-native-fixture-role.mjs", tmp / "data"], env, API, log=log)
            migrate = [API / "node_modules/.bin/prisma", "migrate", "deploy"]
            call(migrate, env, API, log=log)
            if set(suites) & {"import", "import-extra"}:
                admin = call(
                    [
                        "node",
                        "--import",
                        "tsx",
                        "scripts/seed-r1-006b-runtime-admin.ts",
                    ],
                    env,
                    API,
                    True,
                    log,
                )
                call(
                    [
                        "node",
                        "--import",
                        "tsx",
                        "scripts/catalog-permissions.ts",
                        "--target-user-id",
                        admin,
                        "--owner-approval-ref",
                        "R1-006B-DISPOSABLE-TEST-ONLY",
                        "--operator",
                        "R1-006B disposable runtime harness",
                    ],
                    env,
                    API,
                    log=log,
                )
                source = ROOT / "services/ingestion"
                ingest = launch(
                    [
                        source / ".venv/bin/python",
                        "-m",
                        "uvicorn",
                        "ingestion.main:app",
                        "--host",
                        "127.0.0.1",
                        "--port",
                        parser_port,
                    ],
                    dict(base, API_INTERNAL_URL="http://127.0.0.1:1"),
                    "ingestion",
                    source,
                )
                ready(ingest, parser_port)
            for suite in suites:
                active = env.copy()
                if suite == "scale":
                    active["M2_SCALE_BROWSER_EVIDENCE"] = str(out / "scale-browser")
                if suite.startswith("content"):
                    ident = secrets.token_hex(8)
                    db = "stdu_r1_018_test_" + ident
                    zone = "Asia/Vladivostok" if suite == "content" else "UTC"
                    sql("postgres", "CREATE DATABASE " + db)
                    sql("postgres", f"ALTER DATABASE {db} SET TimeZone TO '{zone}'")
                    sql(
                        db,
                        f"CREATE SCHEMA r1_018_test_guard; REVOKE ALL ON SCHEMA r1_018_test_guard FROM PUBLIC; CREATE TABLE r1_018_test_guard.lab_identity(run_id text NOT NULL); INSERT INTO r1_018_test_guard.lab_identity VALUES ('{ident}')",
                    )
                    summary["profiles"][suite] = {
                        "runId": ident,
                        "zone": zone,
                        "database": db,
                    }
                    active.update(
                        urls(db),
                        R1_018_RUNTIME_TEST="1",
                        R1_018_RUNTIME_ID=ident,
                        R1_018_RUNTIME_ZONE=zone,
                    )
                    call(migrate, active, API, log=log)
                    call(
                        [
                            redis / "redis-cli",
                            "-h",
                            "127.0.0.1",
                            "-p",
                            str(redis_port),
                            "SET",
                            "r1-018-test:run-id",
                            ident,
                        ],
                        dict(base, REDISCLI_AUTH=key),
                        log=log,
                    )
                    if suite == "content-browser":
                        active.update(
                            R1_018_BROWSER_RUNTIME_TEST="1",
                            R1_018_BROWSER_EVIDENCE=str(out / "content-browser"),
                            R1_018_BROWSER_CHROMIUM=str(args.chromium.resolve()),
                        )
                if suite == "cat03-closed-current":
                    ident = secrets.token_hex(8)
                    db = "stdu_cat03_test_" + ident
                    sql("postgres", "CREATE DATABASE " + db)
                    sql(
                        "postgres", f"ALTER DATABASE {db} SET TimeZone TO '{args.zone}'"
                    )
                    sql(
                        db,
                        f"CREATE SCHEMA cat03_test_guard; REVOKE ALL ON SCHEMA cat03_test_guard FROM PUBLIC; CREATE TABLE cat03_test_guard.lab_identity(id text PRIMARY KEY); INSERT INTO cat03_test_guard.lab_identity VALUES ('{ident}')",
                    )
                    run_dir = tmp / ("cat03-" + ident)
                    (run_dir / "files").mkdir(mode=0o700, parents=True)
                    summary["profiles"][suite] = {
                        "runId": ident,
                        "zone": args.zone,
                        "database": db,
                        "policy": "INACTIVE",
                        "authority": "NONE",
                    }
                    active.update(
                        urls(db),
                        CAT03_LAB_ID=ident,
                        CAT03_LAB_ZONE=args.zone,
                        CAT03_LAB_RUN_DIR=str(run_dir),
                        CAT03_HTTP_TEST="1",
                        CAT03_HTTP_ADMITTED_TEST="0",
                        CAT03_REAL_SCANNER_TEST="0",
                        CAT03_HTTP_CLOSED_CURRENT_TEST="1",
                        FILE_STORAGE_ROOT=str(run_dir / "files"),
                        INQUIRY_PUBLIC_ENABLED="false",
                        SUPPLIER_INGESTION_WORKER_ENABLED="false",
                        SUPPLIER_INGESTION_CREATE_ENABLED="false",
                        SUPPLIER_INGESTION_CLEAR_ENABLED="false",
                        SUPPLIER_INGESTION_RECONCILE_CREATE_ENABLED="false",
                        SUPPLIER_INGESTION_RECONCILE_UPDATE_ENABLED="false",
                        SEC_API_02_SYNTHETIC_SCAN_ENABLED="false",
                        INGESTION_INTERNAL_URL="http://127.0.0.1:1",
                        SUPPLIER_INGESTION_URL="http://127.0.0.1:1",
                    )
                    call(migrate, active, API, log=log)
                    call(
                        [
                            redis / "redis-cli",
                            "-h",
                            "127.0.0.1",
                            "-p",
                            str(redis_port),
                            "SET",
                            "cat03-test:run-id",
                            ident,
                        ],
                        dict(base, REDISCLI_AUTH=key),
                        log=log,
                    )
                test, *opts = TESTS[suite]
                raw = out / (suite + ".vitest.json")
                child = launch(
                    [
                        ROOT / "node_modules/.bin/vitest",
                        "run",
                        "apps/api/test/" + test,
                        *opts,
                        "--maxWorkers=1",
                        "--no-file-parallelism",
                        "--reporter=json",
                        "--outputFile",
                        raw,
                    ],
                    active,
                    suite,
                )
                try:
                    code = child.wait(timeout=900)
                except BaseException as original:
                    try:
                        stop(child)
                    except Exception as cleanup:  # noqa: BLE001 -- keep the original test exception
                        original.add_note(f"Suite cleanup: {cleanup}")
                    raise
                else:
                    stop(child)
                data = json.loads(raw.read_text()) if raw.is_file() else {}
                passed = data.get("numPassedTests", 0)
                failed = data.get("numFailedTests", 0)
                pending = data.get("numPendingTests", 0)
                minimum = {
                    "scale": 1,
                    "catalog": 19,
                    "import": 16,
                    "import-extra": 7,
                    "content": 11,
                    "content-browser": 1,
                    "cat03-closed-current": 2,
                }[suite]
                verified = (
                    code == 0
                    and data.get("success") is True
                    and failed == 0
                    and (
                        (passed == minimum and pending == 0)
                        if suite.startswith("content")
                        else (passed == 2 and pending == 5)
                        if suite == "cat03-closed-current"
                        else (passed >= minimum and (suite == "scale" or pending == 0))
                    )
                )
                summary["suites"][suite] = {
                    "status": "PASS" if verified else "FAIL",
                    "passed": passed,
                    "failed": failed,
                    "filteredOrPending": pending,
                }
                record()
                print(suite, summary["suites"][suite], flush=True)
            sql(
                name,
                "DO $$ BEGIN IF (SELECT value FROM r1_006b_runtime_sentinel.marker WHERE key='preserved') IS DISTINCT FROM 'no volume or migration cleanup' THEN RAISE EXCEPTION 'Lost disposable fixture marker'; END IF; END $$",
            )
        except BaseException as original:
            summary["runnerFailure"] = type(original).__name__
            raise
        finally:
            original = sys.exception()
            # A second interrupt cannot abandon the remaining owned groups.
            for sig in old:
                signal.signal(sig, signal.SIG_IGN)
            try:
                errors, stopped = cleanup_owned(pts)
                if stopped:
                    try:
                        shutil.rmtree(tmp)
                    except OSError as error:
                        errors.append(f"Owned directory cleanup: {error}")
                ports_released = True
                for selected in selected_ports:
                    try:
                        with socket.socket() as check:
                            check.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                            check.bind(("127.0.0.1", selected))
                    except OSError:
                        ports_released = False
                summary["loopbackPortsReleased"] = ports_released and bool(
                    selected_ports
                )
                summary["cleaned"] = (
                    stopped
                    and not tmp.exists()
                    and not errors
                    and summary["loopbackPortsReleased"]
                )
                if errors:
                    summary["cleanupErrors"] = errors
                    if original:
                        original.add_note("Cleanup: " + "; ".join(errors))
                if tmp.exists():
                    summary["retainedOwnedDirectory"] = str(tmp)
                record()
            finally:
                for sig, handler in old.items():
                    signal.signal(sig, handler)
    return int(
        not summary["cleaned"]
        or any(s["status"] != "PASS" for s in summary["suites"].values())
    )


if __name__ == "__main__":
    raise SystemExit(main())
