"""Loopback processes only. With no native DB arguments this proves outages, not recovery."""

import argparse
import contextlib
import http.client
import json
import os
import re
from pathlib import Path
import secrets
import signal
import shutil
import sys
import threading
import socket
import subprocess
import tempfile
import time
from uuid import UUID, uuid4

ROOT = Path(__file__).resolve().parents[1]
PYTHON = ROOT / "services/ingestion/.venv/bin/python"
CONFIG = ROOT / "services/ingestion/src/ingestion/uvicorn-logging.json"
NODE = "node"
LOCAL = "127.0.0.1"


def check(ok, error):
    if not ok:
        raise RuntimeError(error)


def source_identity():
    def git(*args):
        return subprocess.check_output(["git", "-C", str(ROOT), *args], text=True, timeout=5).strip()

    sha, tree = git("rev-parse", "HEAD"), git("rev-parse", "HEAD^{tree}")
    check(
        re.fullmatch(r"[a-f0-9]{40}", sha) and re.fullmatch(r"[a-f0-9]{40}", tree),
        "invalid source identity",
    )
    check(
        not git("status", "--porcelain", "--untracked-files=normal"),
        "checkout is not clean",
    )
    # General FULL deliberately creates root .env.local. None of our child
    # processes runs from that directory or inherits its values. Fail closed
    # on Next's project/standalone dotenv sources (including broken symlinks)
    # instead of allowing an ignored file to configure the tested service.
    for basedir in (ROOT / "apps/web", ROOT / "apps/web/.next/standalone/apps/web"):
        for suffix in (
            "",
            ".local",
            ".production",
            ".production.local",
            ".development",
            ".development.local",
            ".test",
            ".test.local",
        ):
            check(not os.path.lexists(basedir / (".env" + suffix)), "ambient web dotenv forbidden")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        check(
            os.environ.get("GITHUB_SHA") == sha
            and Path(os.environ.get("GITHUB_WORKSPACE", "")).resolve() == ROOT,
            "hosted SHA or workspace mismatch",
        )
    return sha, tree


def uuid4_text(value):
    try:
        parsed = UUID(value)
        return parsed.version == 4 and str(parsed) == value
    except (TypeError, ValueError, AttributeError):
        return False


cleanup_uncertain = False
interrupted = None


class UncertainCleanup(RuntimeError):
    """Sticky: a later ExitStack exception must not erase the retention decision."""

    def __init__(self, message):
        global cleanup_uncertain
        cleanup_uncertain = True
        super().__init__(message)


def interrupt(signum, _frame):
    global interrupted
    if interrupted is None:
        interrupted = signum


def continuing():
    if interrupted is not None:
        raise InterruptedError("diagnostic trial interrupted")


class Reservation:
    """An owned loopback refusal, including the handoff windows around API restarts."""

    def __init__(self, port=0):
        self.socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.socket.bind((LOCAL, port))
        self.socket.listen(16)
        self.socket.settimeout(0.1)
        self.port = self.socket.getsockname()[1]
        self.closed = threading.Event()
        self.thread = threading.Thread(target=self.refuse, daemon=True)
        self.thread.start()

    def refuse(self):
        while not self.closed.is_set():
            try:
                connection, _ = self.socket.accept()
                connection.close()
            except TimeoutError:
                continue
            except OSError:
                return

    def close(self):
        self.closed.set()
        self.socket.close()
        self.thread.join(1)
        if self.thread.is_alive():
            raise UncertainCleanup("refusal socket cleanup unconfirmed")


def released(ports):
    # bind AND listen, not just connect/refuse. Never stop an unknown new owner.
    for port in ports.values():
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                probe.bind((LOCAL, port))
                probe.listen(1)
        except OSError as exc:
            raise UncertainCleanup("owned loopback port not released") from exc


def owned_listener(process, port):
    if process.poll() is not None:
        return False
    # App entrypoints in this lab bind in the direct child of the reviewed
    # supervisor. Read only relationship metadata and those children's socket
    # descriptors; never attribute a listener just from port number or a PID file.
    address = f"0100007F:{port:04X}"
    inodes = {
        row[9]
        for line in Path("/proc/net/tcp").read_text().splitlines()[1:]
        if len(row := line.split()) > 9 and row[1] == address and row[3] == "0A"
    }
    if len(inodes) != 1:
        return False
    target = "socket:[" + inodes.pop() + "]"
    try:
        children_file = Path(f"/proc/{process.pid}/task/{process.pid}/children")
        if children_file.exists():
            children = [Path("/proc", pid) for pid in children_file.read_text().split()]
        else:
            children = []
            for entry in Path("/proc").iterdir():
                if entry.name.isdecimal():
                    try:
                        stat = (entry / "stat").read_bytes().rsplit(b")", 1)[1].split()
                        if int(stat[1]) == process.pid:
                            children.append(entry)
                    except (FileNotFoundError, ProcessLookupError, PermissionError):
                        continue
        for child in children:
            if os.getsid(int(child.name)) != process.pid:
                continue
            for descriptor in (child / "fd").iterdir():
                try:
                    if os.readlink(descriptor) == target:
                        return process.poll() is None
                except FileNotFoundError:
                    continue
    except (FileNotFoundError, ProcessLookupError):
        return False
    return False


def wait_listener(process, port):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline and process.poll() is None:
        continuing()
        if owned_listener(process, port):
            return
        time.sleep(0.075)
    raise RuntimeError("no verified owned listener")


def request(port, path, headers=None, body=None):
    continuing()
    con = http.client.HTTPConnection(LOCAL, port, timeout=7)
    try:
        con.request("GET" if body is None else "POST", path, body=body, headers=headers or {})
        response = con.getresponse()
        data = response.read(8193)
        check(len(data) <= 8192, "response limit")
        return response.status, response.getheader("x-request-id"), json.loads(data)
    finally:
        con.close()


def live(process, port):
    wait_listener(process, port)
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline and process.poll() is None:
        try:
            if request(port, "/health/live")[::2] == (200, {"status": "ok"}):
                return
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.1)
    raise RuntimeError("isolated service did not reach liveness")


def stop(process):
    try:
        if process.poll() is None:
            # Signal only the live supervisor created by this trial. It reaps
            # even descendants that detach. A supervisor failure is not cleanup.
            # A signal before Python installs the supervisor handler could kill
            # the subreaper itself. Wait for its actual caught SIGTERM bit, or
            # a natural exit, before asking it to stop its own subtree.
            deadline = time.monotonic() + 3
            while process.poll() is None:
                try:
                    status = Path(f"/proc/{process.pid}/status").read_text().splitlines()
                    mask = next(int(line.split()[1], 16) for line in status if line.startswith("SigCgt:"))
                except (FileNotFoundError, ProcessLookupError, StopIteration):
                    mask = 0
                if mask & (1 << (signal.SIGTERM - 1)):
                    process.terminate()
                    break
                if time.monotonic() >= deadline:
                    raise UncertainCleanup("subreaper signal registration unconfirmed")
                time.sleep(0.015)
            process.wait(12)
        if process.returncode is None or process.returncode < 0 or process.returncode in (124, 125):
            raise UncertainCleanup("owned process-tree cleanup unconfirmed")
    except (subprocess.TimeoutExpired, OSError) as exc:
        # Never kill the subreaper: it may still be shutting down descendants.
        raise UncertainCleanup("owned process-tree shutdown incomplete") from exc


def run(directory, pg_bin, redis_binary):
    with contextlib.ExitStack() as stack:
        holds, ports, active = {}, {}, {}
        # The last callback verifies the final real bind/listen after every
        # exact subprocess and every temporary refusal socket has been closed.
        stack.callback(released, ports)

        def reserve(role, port=0):
            reservation = Reservation(port)
            stack.callback(reservation.close)
            holds[role] = reservation
            ports[role] = reservation.port

        for role in ("api", "web", "ingestion", "db", "redis"):
            reserve(role)
        logs = {}
        children = []
        sentinel = "M1_PRIVATE_" + uuid4().hex
        spoof = str(uuid4())
        secrets_to_reject = [sentinel, spoof]
        env = {k: os.environ[k] for k in ("PATH", "LD_LIBRARY_PATH", "LANG", "LC_ALL") if k in os.environ}
        env.update(
            HOME=str(directory),
            PYTHONDONTWRITEBYTECODE="1",
            NO_COLOR="1",
            NEXT_TELEMETRY_DISABLED="1",
            NODE_ENV="production",
        )
        api_env = {
            **env,
            "APP_ENV": "production",
            "COOKIE_PROFILE": "https",
            "HOST": LOCAL,
            "PORT": str(ports["api"]),
            "STAFF_ORIGINS": "https://m1.localhost",
            "PUBLIC_WEB_ORIGIN": "https://m1.localhost",
            "TRUSTED_PROXY_ADDRESS": LOCAL,
            "DATABASE_URL": f"postgresql://postgres:{sentinel}@{LOCAL}:{ports['db']}/postgres",
            "REDIS_URL": f"redis://:{sentinel}@{LOCAL}:{ports['redis']}/0",
            "FILE_STORAGE_ROOT": str(directory / "files"),
            "SESSION_HMAC_KEY": secrets.token_hex(32),
            "RATE_LIMIT_KEY": secrets.token_hex(32),
        }
        secrets_to_reject.extend([api_env["SESSION_HMAC_KEY"], api_env["RATE_LIMIT_KEY"]])
        peer = f"http://{LOCAL}:{ports['api']}"
        headers = {
            "X-Request-Id": spoof,
            "X-CSRF-Token": sentinel,
            "Cookie": f"session={sentinel}",
            "Authorization": "Bearer " + sentinel,
            "User-Agent": sentinel,
        }

        def start(name, argv, child_env, *, role=None):
            continuing()
            path = directory / (name + ".log")
            file = stack.enter_context(path.open("xb"))
            if role:
                holds[role].close()
            child = subprocess.Popen(
                [
                    sys.executable,
                    "-I",
                    "-B",
                    str(ROOT / "scripts/m2-final/owned-process.py"),
                    str(os.getpid()),
                    "4",
                    "4",
                    *argv,
                ],
                start_new_session=True,
                cwd=directory,
                env=child_env,
                stdin=subprocess.DEVNULL,
                stdout=file,
                stderr=subprocess.STDOUT,
            )
            stack.callback(stop, child)
            children.append(child)
            if role:
                active[role] = child
            logs[name] = path
            # Signals set a sticky flag; they cannot unwind the Popen-to-ledger window.
            continuing()
            return child

        def ready(role, expected):
            for _ in range(2):
                check(
                    owned_listener(active[role], ports[role]),
                    "proxy listener not owned",
                )
                status, request_id, body = request(ports[role], "/health/ready?private=" + sentinel, headers)
                check(
                    (status, body)
                    == (
                        expected,
                        {"status": "ready" if expected == 200 else "not_ready"},
                    ),
                    "proxy contract",
                )
                check(request_id is None, "proxy exposed a new correlation header")

        def records(name, *, strict=False):
            path = logs[name]
            check(path.stat().st_size < 1024 * 1024, "capture too large")
            raw = path.read_text()
            check(
                all(value not in raw for value in secrets_to_reject),
                "private fixture entered output: " + name,
            )
            decoded = []
            for line in raw.splitlines():
                if strict or line.startswith("{"):
                    row = json.loads(line)
                    check(
                        set(row) in ({"code"}, {"code", "requestId"}),
                        "unexpected diagnostic field",
                    )
                    grouped = {
                        "READINESS_UP",
                        "READINESS_DOWN",
                        "READINESS_UNREACHABLE",
                    }
                    check(
                        row["code"]
                        in grouped
                        | {
                            "API_CONFIG_FAILED",
                            "INGESTION_STARTED",
                            "INGESTION_STOPPED",
                            "INGESTION_RUNTIME_WARNING",
                            "INGESTION_RUNTIME_ERROR",
                        },
                        "unexpected diagnostic code",
                    )
                    check(
                        ("requestId" in row) == (row["code"] in grouped),
                        "diagnostic shape changed",
                    )
                    if "requestId" in row:
                        check(uuid4_text(row["requestId"]), "unsafe or missing UUID")
                    decoded.append(row)
            return decoded

        api_args = [NODE, str(ROOT / "apps/api/dist/main.js")]
        api = start("api", api_args, api_env, role="api")
        web = start(
            "web",
            [NODE, str(ROOT / "apps/web/.next/standalone/apps/web/server.js")],
            {
                **env,
                "PORT": str(ports["web"]),
                "HOSTNAME": LOCAL,
                "API_INTERNAL_URL": peer,
            },
            role="web",
        )
        py_args = [
            str(PYTHON),
            "-m",
            "uvicorn",
            "ingestion.main:app",
            "--no-access-log",
            "--log-config",
            str(CONFIG),
            "--host",
            LOCAL,
            "--port",
            str(ports["ingestion"]),
        ]
        ingestion = start("ingestion", py_args, {**env, "API_INTERNAL_URL": peer}, role="ingestion")
        for role, child in (("api", api), ("web", web), ("ingestion", ingestion)):
            live(child, ports[role])
        ready("web", 503)
        # R1-002 public contract: every request gets a fresh ID even with the
        # same valid-looking caller-provided UUID. No body/secret goes into logs.
        ids = set()
        for _ in range(2):
            check(owned_listener(api, ports["api"]), "API listener not owned")
            s, rid, b = request(ports["api"], "/v1/staff/auth/me", headers)
            check(
                s == 401 and b["code"] == "AUTH_REQUIRED" and b["requestId"] == rid and uuid4_text(rid),
                "staff failure identity contract",
            )
            ids.add(rid)
        check(len(ids) == 2 and spoof not in ids, "external identity trusted")
        check(
            owned_listener(ingestion, ports["ingestion"]),
            "ingestion listener not owned",
        )
        s, _, b = request(
            ports["ingestion"],
            "/internal/v1/catalog-import/parse?private=" + sentinel,
            {
                **headers,
                "x-source-filename": sentinel + ".unsupported",
                "x-source-mime": "application/octet-stream",
            },
            sentinel.encode(),
        )
        check(
            (s, b) == (415, {"code": "UNSUPPORTED_MEDIA_TYPE"}),
            "private filename/body test",
        )

        down = records("api")
        web_down = records("web")
        check(
            len(down) == len(web_down) == 1 and down == web_down and down[0]["code"] == "READINESS_DOWN",
            "web outage was not correlated with authoritative API response",
        )
        # A fresh Nest process permits an independent pair for the second
        # proxy without needing native DB binaries on CI or logging every poll.
        stop(api)
        reserve("api", ports["api"])
        ready("web", 503)
        api = start("api-second", api_args, api_env, role="api")
        live(api, ports["api"])
        ready("ingestion", 503)
        py_down = [row for row in records("ingestion", strict=True) if "requestId" in row]
        check(
            len(py_down) == 1
            and records("api-second") == py_down
            and py_down[0]["code"] == "READINESS_DOWN"
            and py_down != down,
            "ingestion outage correlation",
        )

        if pg_bin:
            password_file = directory / "pg-password"
            password_file.write_text(sentinel + "\n")
            password_file.chmod(0o600)
            cluster = directory / "pg"
            init = start(
                "pg-init",
                [
                    str(pg_bin / "initdb"),
                    "-D",
                    str(cluster),
                    "-U",
                    "postgres",
                    "--pwfile=" + str(password_file),
                    "--auth=scram-sha-256",
                    "--encoding=UTF8",
                    "--no-locale",
                ],
                env,
            )
            check(init.wait(40) == 0, "private PostgreSQL init failed")
            db = start(
                "pg",
                [
                    str(pg_bin / "postgres"),
                    "-D",
                    str(cluster),
                    "-h",
                    LOCAL,
                    "-p",
                    str(ports["db"]),
                    "-c",
                    "unix_socket_directories=",
                    "-c",
                    "max_connections=30",
                ],
                env,
                role="db",
            )
            conf = directory / "redis.conf"
            conf.write_text(
                f'bind {LOCAL}\nport {ports["redis"]}\nprotected-mode yes\nrequirepass {sentinel}\nsave ""\n'
            )
            conf.chmod(0o600)
            redis = start("redis", [str(redis_binary), str(conf)], env, role="redis")
            # Wait for the owned servers without consuming a Nest readiness transition.
            for role, child in (("db", db), ("redis", redis)):
                wait_listener(child, ports[role])
            # PostgreSQL may have opened its socket before startup recovery
            # allows SQL. Preserve 503 and its closed response on those attempts.
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                check(owned_listener(ingestion, ports["ingestion"]), "ingestion listener not owned")
                status, rid, body = request(ports["ingestion"], "/health/ready", headers)
                if (status, rid, body) == (200, None, {"status": "ready"}):
                    break
                check(
                    (status, rid, body) == (503, None, {"status": "not_ready"}), "premature recovery response"
                )
                time.sleep(0.1)
            else:
                raise RuntimeError("private dependencies did not recover")
            ready("ingestion", 200)
            ready("web", 200)
            s, _, b = request(ports["api"], "/health/ready", headers)
            check(
                (s, b)
                == (
                    200,
                    {"status": "ready", "checks": {"postgres": "up", "redis": "up"}},
                ),
                "native PostgreSQL/Redis runtime did not recover",
            )
            py_up = [row for row in records("ingestion", strict=True) if row["code"] == "READINESS_UP"]
            api_up = [row for row in records("api-second") if row["code"] == "READINESS_UP"]
            check(len(py_up) == 1 and py_up == api_up, "recovery correlation")

        stop(api)
        reserve("api", ports["api"])
        ready("ingestion", 503)
        stop(ingestion)
        stop(web)
        failure = start("startup", api_args, {**api_env, "APP_ENV": sentinel})
        check(
            failure.wait(10) == 1 and records("startup", strict=True) == [{"code": "API_CONFIG_FAILED"}],
            "unbounded startup diagnostic",
        )
        # Exercise Uvicorn's actual traceback path, independently of the real
        # ingestion application above. The controlled lifespan raises a canary.
        (directory / "synthetic_fault.py").write_text(
            "import os\nfrom contextlib import asynccontextmanager\nfrom fastapi import FastAPI\n"
            "@asynccontextmanager\nasync def fail(app):\n"
            "    raise RuntimeError(os.environ['M1_PRIVATE_CAUSE'])\n    yield\n"
            "app = FastAPI(lifespan=fail)\n"
        )
        fault = start(
            "uvicorn-fault",
            [
                str(PYTHON),
                "-m",
                "uvicorn",
                "synthetic_fault:app",
                "--app-dir",
                str(directory),
                "--no-access-log",
                "--log-config",
                str(CONFIG),
                "--lifespan",
                "on",
                "--host",
                LOCAL,
                "--port",
                "0",
            ],
            {**env, "M1_PRIVATE_CAUSE": sentinel},
        )
        check(fault.wait(15) != 0, "intentional Uvicorn lifespan fault was not reached")
        failure_rows = records("uvicorn-fault", strict=True)
        check(
            failure_rows and all(row == {"code": "INGESTION_RUNTIME_ERROR"} for row in failure_rows),
            "Uvicorn emitted raw traceback or did not record the intentional fault",
        )
        for child in reversed(children):
            stop(child)
        for name in ("api", "api-second", "web", "ingestion"):
            rows = records(name, strict=name == "ingestion")
            if name in ("web", "ingestion"):
                unreach = [r for r in rows if r["code"] == "READINESS_UNREACHABLE"]
                check(
                    len(unreach) == 1
                    and all(unreach[0]["requestId"] != r["requestId"] for r in down + py_down),
                    "uncorrelated local failure or repeated poll",
                )
        check(all(child.poll() is not None for child in children), "residual child")
    return "M1_DIAGNOSTICS_NATIVE_RECOVERY_PASS" if pg_bin else "M1_DIAGNOSTICS_OUTAGE_PASS"


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--pg-bin", type=Path)
    cli.add_argument("--redis-server", type=Path)
    args = cli.parse_args()
    check(
        bool(args.pg_bin) == bool(args.redis_server),
        "supply both native database binary locations or neither",
    )

    check(sys.platform == "linux", "owned subprocess proof needs Linux")
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGINT, interrupt)
    source = source_identity()
    temp = Path(tempfile.mkdtemp(prefix="stdu-m1-diag-"))
    try:
        result = run(temp, args.pg_bin, args.redis_server)
    except BaseException:
        if cleanup_uncertain:
            print("Cleanup uncertain; retained private trial directory: " + str(temp), file=sys.stderr)
        else:
            # ExitStack's verified shutdown and final rebind already completed.
            shutil.rmtree(temp)
        raise
    check(not cleanup_uncertain, "diagnostic cleanup uncertain; lab retained")
    shutil.rmtree(temp)
    check(not temp.exists(), "private temporary directory retained")
    check(source_identity() == source, "source changed during proof")
    continuing()
    marker = (
        f"{result} sha={source[0]} tree={source[1]} "
        "next_nest=1 fastapi_nest=1 spoof_rejected=1 secrets_absent=1 cleanup=confirmed\n"
    )
    # Publish one short atomic line only after cleanup, exact source and cancellation checks.
    signals = {signal.SIGTERM, signal.SIGINT}
    previous_mask = signal.pthread_sigmask(signal.SIG_BLOCK, signals)
    try:
        continuing()
        if signal.sigpending() & signals:
            raise InterruptedError("diagnostic trial interrupted")
        os.write(1, marker.encode("ascii"))
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, previous_mask)
