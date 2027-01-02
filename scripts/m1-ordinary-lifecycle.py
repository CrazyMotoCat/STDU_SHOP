"""Ordinary (persistent volume) lifecycle acceptance on a fresh hosted CI VM only.

The only modification to the checkout is a temporary metadata-only Compose
label overlay (checked against both normalized ordinary models) and the newly
created local synthetic config. The ordinary pnpm scripts themselves are used.
No external, existing, or tmpfs data store is eligible for this trial.
"""

import argparse
import copy
import datetime as dt
import hashlib
import json
import os
import platform
import re
import selectors
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "infra/compose/compose.yaml"
ENV = ROOT / ".env.local"
TASK = "M1-ORDINARY-LIFECYCLE"
AUTHORIZATION = "Owner STDU_M0_M1_FINAL_REVIEW_v2.md §6 (2027-01-01): remove only this run’s newly created disposable synthetic laboratory volumes"
SERVICES = {"postgres", "redis", "api", "web", "ingestion"}
BUILT = {"api", "web", "ingestion"}
DEPENDENCIES = {"postgres", "redis"}
CREATION_OPERATIONS = {"infra:up", "compose:up"}
REPLACEMENT_OPERATIONS = {"compose:up": DEPENDENCIES, "compose:up:restart": BUILT}
MOUNTS = {
    "postgres": ("postgres-data", "/var/lib/postgresql"),
    "redis": ("redis-data", "/data"),
    "api": ("private-files", "/data/files"),
}
VOLUMES = {x[0] for x in MOUNTS.values()}
SHARED = {"postgres": "postgres:18.6-bookworm", "redis": "redis:8.10.1-alpine3.23"}
HEX = re.compile(r"[0-9a-f]{64}")
ID = re.compile(r"sha256:[0-9a-f]{64}")
SHA = re.compile(r"[0-9a-f]{40}")
BUDGET = {"workload": 1200, "cleanup_total": 240, "stop": 25, "remove": 20, "backup_target_stop": 75}
PORTS = (3000, 3001, 15432, 16379)
STAGES = ["env-preserved", "plain-model-equivalent", "infra-ready", "role-initialized", "migrated", "compose-ready", "sentinels-written", "postgres-stopped", "postgres-recovered", "redis-stopped", "redis-recovered", "project-stopped", "logical-backup-restore", "project-restarted", "sentinels-retained"]

# Independent M6 observations of the existing ordinary lifecycle. No new
# mutation intents, resources, or allowances for extending the trial budget.
DOCTOR_SERVICE_ORDER = ("postgres", "redis", "api", "web", "ingestion")
DOCTOR_STAGES = {"infra-ready": ("INCOMPLETE", 1), "compose-ready": ("HEALTHY", 0), "project-stopped": ("DEGRADED", 1)}
DOCTOR_TIMEOUT = 35
DOCTOR_OUTPUT_LIMIT = 4096


class Error(RuntimeError):
    pass


class Interrupted(Error):
    pass


def require(condition, message):
    if not condition:
        raise Error(message)


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def timestamp(value):
    require(isinstance(value, str) and value, "resource creation timestamp unavailable")
    try:
        stamp = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise Error("invalid resource creation timestamp") from None
    require(stamp.tzinfo is not None, "resource timestamp has no timezone")
    return stamp


def hosted_guard(env, system, root):
    require(env.get("GITHUB_ACTIONS") == "true" and env.get("RUNNER_ENVIRONMENT") == "github-hosted" and env.get("RUNNER_OS") == "Linux" and system == "Linux", "requires GitHub-hosted Linux, no local override")
    require(env.get("GITHUB_WORKSPACE") and Path(env["GITHUB_WORKSPACE"]).resolve() == root and SHA.fullmatch(env.get("GITHUB_SHA", "")), "checkout path or exact SHA unavailable")
    require(not any(env.get(k) for k in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH")), "inherited Docker override forbidden")
    require(env.get("RUNNER_TEMP") and Path(env["RUNNER_TEMP"]).resolve().is_dir(), "runner temporary directory unavailable")


def child_env(project=None):
    # No inherited Compose options, remote credentials, product flags or URLs.
    result = {k: os.environ[k] for k in ("PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "PNPM_HOME") if k in os.environ}
    result.update(CI="true", NEXT_TELEMETRY_DISABLED="1", DOCKER_CONTEXT="default")
    if project is not None:
        result["STDU_COMPOSE_PROJECT"] = project
    return result


def replace_once(source, before, after):
    require(source.count(before) == 1, "unexpected ordinary Compose structure")
    return source.replace(before, after)


def labelled_source(source, labels):
    # Fail on drift instead of silently substituting a new service definition.
    def block(n):
        indent = " " * n
        return indent + "labels:\n" + "".join(indent + "  " + k + ': "' + v + '"\n' for k, v in labels.items())
    for service in sorted(SERVICES):
        anchor = "  " + service + ":\n"
        source = replace_once(source, anchor, anchor + block(4))
    for path in ("apps/api/Dockerfile", "apps/web/Dockerfile", "services/ingestion/Dockerfile"):
        anchor = "      dockerfile: " + path + "\n"
        source = replace_once(source, anchor, anchor + block(6))
    source = replace_once(source, "  backend:\n    driver: bridge\n", "  backend:\n    driver: bridge\n" + block(4))
    for volume in sorted(VOLUMES):
        anchor = "  " + volume + ":\n"
        source = replace_once(source, anchor, anchor + block(4))
    return source


def verify_models(original, labelled, labels, project, host):
    require(set(original.get("services", {})) == SERVICES and set(original.get("networks", {})) == {"backend"} and set(original.get("volumes", {})) == VOLUMES, "unexpected ordinary service/volume/network topology")
    require(original.get("name") == project, "unexpected effective project")
    normalized = copy.deepcopy(labelled)
    def remove_labels(record, plain):
        actual = record.pop("labels", None)
        require(actual == labels and plain.get("labels", {}) == {}, "proof labels missing or augmented")
        if "labels" in plain:
            record["labels"] = {}
    for name in sorted(SERVICES):
        svc = normalized["services"][name]
        remove_labels(svc, original["services"][name])
        if name in BUILT:
            remove_labels(svc["build"], original["services"][name]["build"])
        else:
            require(svc.get("image") == SHARED[name] and "build" not in svc, "shared image drift")
        forbidden = ("privileged", "container_name", "tmpfs", "network_mode", "pid", "ipc", "devices", "device_cgroup_rules", "volumes_from", "cap_add", "security_opt", "extra_hosts", "external_links", "secrets", "configs", "develop", "provider")
        require(not any(svc.get(k) for k in forbidden) and set(svc.get("networks", {})) == {"backend"}, "unsupported service isolation")
        mounts = svc.get("volumes", [])
        require(len(mounts) == int(name in MOUNTS), "unexpected volume count")
        if name in MOUNTS:
            vol, target = MOUNTS[name]
            require(mounts[0].get("type") == "volume" and mounts[0].get("source") == vol and mounts[0].get("target") == target and not mounts[0].get("read_only"), "not the ordinary persistent mount")
        expected = {"web": (3000, 3000), "api": (3001, 3001)}
        if host:
            expected.update(postgres=(15432, 5432), redis=(16379, 6379))
        ports = svc.get("ports", [])
        require(len(ports) == int(name in expected), "unexpected published port count")
        if name in expected:
            external, internal = expected[name]
            port = ports[0]
            require(port.get("host_ip") == "127.0.0.1" and int(port.get("published")) == external and int(port.get("target")) == internal and port.get("protocol", "tcp") == "tcp", "unexpected published port mapping")
    net = normalized["networks"]["backend"]
    remove_labels(net, original["networks"]["backend"])
    require(net.get("name") == project + "_backend" and net.get("driver") == "bridge" and not net.get("external"), "non-exclusive network")
    for name, volume in normalized["volumes"].items():
        remove_labels(volume, original["volumes"][name])
        require(volume.get("name") == project + "_" + name and not volume.get("external") and volume.get("driver", "local") == "local" and not volume.get("driver_opts"), "non-exclusive volume")
    require(normalized == original, "ordinary Compose configuration changed beyond labels")


def health_matches(live, ready, down=None):
    if down not in (None, "postgres", "redis"):
        return False
    checks = {"postgres": "up", "redis": "up"}
    if down:
        checks[down] = "down"
    status = "ready" if down is None else "not_ready"
    code = 200 if down is None else 503
    # Exact responses reject any secret-bearing or unintended extra field.
    return (len(live) == len(ready) == 3 and all(c == 200 and b == {"status": "ok"} for c, b in live) and ready[0][0] == code and ready[0][1] == {"status": status, "checks": checks} and all(c == code and b == {"status": status} for c, b in ready[1:]))


def unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate lifecycle JSON field")
        result[key] = value
    return result


def verify_doctor_receipt(receipt, stage):
    require(type(receipt) is dict and set(receipt) == {"stage", "exit_code", "report"}, "invalid Compose doctor receipt shape")
    status, expected_exit = DOCTOR_STAGES[stage]
    require(receipt["stage"] == stage and type(receipt["exit_code"]) is int and receipt["exit_code"] == expected_exit, "Compose doctor stage or exit code mismatch")
    report = receipt["report"]
    require(type(report) is dict and set(report) == {"status", "services"} and report["status"] == status, "unexpected Compose doctor overall status or fields")
    rows = report["services"]
    require(type(rows) is list and len(rows) == len(DOCTOR_SERVICE_ORDER), "unexpected Compose doctor service count")
    for service, row in zip(DOCTOR_SERVICE_ORDER, rows):
        require(type(row) is dict and set(row) == {"service", "state", "health", "status"} and row["service"] == service, "unexpected Compose doctor service identity or fields")
        if stage == "infra-ready" and service not in DEPENDENCIES:
            require(row == {"service": service, "state": "absent", "health": "none", "status": "INCOMPLETE"}, "Compose doctor must report absent application service")
        elif stage == "project-stopped":
            # Docker can preserve the last healthcheck status after stop. It
            # never makes a stopped container healthy in the overall verdict.
            require(row["state"] == "exited" and row["status"] == "DEGRADED" and type(row["health"]) is str and row["health"] in ("none", "starting", "healthy", "unhealthy"), "Compose doctor must report exited service with known health observation")
        else:
            require(row == {"service": service, "state": "running", "health": "healthy", "status": "HEALTHY"}, "Compose doctor must report healthy running service")


def doctor_receipt(stage, code, stdout, stderr):
    require(stage in DOCTOR_STAGES, "unexpected Compose doctor stage")
    require(stderr == "" and type(stdout) is str and 0 < len(stdout.encode("utf-8")) <= DOCTOR_OUTPUT_LIMIT and stdout.endswith("\n"), "Compose doctor did not emit one bounded JSON record on stdout only")
    payload = stdout[:-1]  # remove exactly the one real CLI line terminator
    require(payload.startswith("{") and payload.endswith("}") and "\n" not in payload and "\r" not in payload, "Compose doctor stdout is not exactly one unpadded JSON object")
    try:
        report = json.loads(payload, object_pairs_hook=unique_json_object)
    except ValueError:
        raise Error("invalid Compose doctor JSON; raw output suppressed") from None
    receipt = {"stage": stage, "exit_code": code, "report": report}
    verify_doctor_receipt(receipt, stage)
    return receipt


def verify_doctor_receipts(receipts):
    require(type(receipts) is list and len(receipts) == len(DOCTOR_STAGES), "missing or repeated Compose doctor observations")
    for stage, receipt in zip(DOCTOR_STAGES, receipts):
        verify_doctor_receipt(receipt, stage)


def run_doctor_command(args, env, timeout, stage):
    """Bounded Linux hosted read-only observation; never share mutation runner."""
    deadline = time.monotonic() + timeout

    def remaining():
        left = deadline - time.monotonic()
        require(left > 0, "Compose doctor observation deadline exceeded")
        return left

    try:
        remaining()
        proc = subprocess.Popen(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
        try:
            stdout = bytearray()
            with selectors.DefaultSelector() as selector:
                for pipe, name in ((proc.stdout, "stdout"), (proc.stderr, "stderr")):
                    os.set_blocking(pipe.fileno(), False)
                    selector.register(pipe, selectors.EVENT_READ, name)
                while selector.get_map():
                    events = selector.select(remaining())
                    require(events, "Compose doctor observation deadline exceeded")
                    for key, _ in events:
                        remaining()
                        # Read at most the available budget plus one sentinel
                        # byte. Never buffer excess output, even whitespace.
                        size = DOCTOR_OUTPUT_LIMIT - len(stdout) + 1 if key.data == "stdout" else 1
                        try:
                            chunk = os.read(key.fd, size)
                        except BlockingIOError:
                            continue
                        if not chunk:
                            selector.unregister(key.fileobj)
                            continue
                        require(key.data == "stdout", "Compose doctor emitted stderr; raw output suppressed")
                        require(len(stdout) + len(chunk) <= DOCTOR_OUTPUT_LIMIT, "Compose doctor exceeded stdout byte limit")
                        stdout.extend(chunk)

            # Observe the leader's exit without reaping its PID yet: retaining
            # that exact PID anchors its isolated process group until teardown,
            # even if invalid output or descendants closed inherited pipes.
            while True:
                left = remaining()
                info = os.waitid(os.P_PID, proc.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
                if info is not None:
                    break
                time.sleep(min(left, 0.01))
            require(info.si_pid == proc.pid and info.si_code == os.CLD_EXITED, "Compose doctor did not exit normally")
            receipt = doctor_receipt(stage, info.si_status, stdout.decode("utf-8", errors="strict"), "")
            remaining()
        finally:
            # SIGKILL targets only the newly created child session/group.
            # Do not reap the leader before the group has been terminated.
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            finally:
                proc.stdout.close()
                proc.stderr.close()
                proc.wait(timeout=5)
        return receipt
    except Error:
        raise
    except Exception:
        raise Error("Compose doctor observation unavailable; raw output suppressed") from None


def run_command(args, env, timeout, *, data=None):
    # A separate process group bounds both pnpm and its Docker children.
    proc = subprocess.Popen(args, cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)
    try:
        stdout, stderr = proc.communicate(input=data, timeout=timeout)
    except (subprocess.TimeoutExpired, Interrupted):
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.communicate(timeout=5)
        raise Error("subprocess interrupted or timed out; mutation outcome may be uncertain") from None
    return proc.returncode, stdout.strip(), stderr.strip()


def command(args, env, timeout=15, *, data=None):
    code, stdout, _ = run_command(args, env, timeout, data=data)
    require(code == 0, f"{Path(args[0]).name} {args[1]} failed (exit {code}); raw output suppressed")
    return stdout


def daemon(env, timeout=15):
    deadline = time.monotonic() + timeout
    def bounded(args):
        remaining = deadline - time.monotonic()
        require(remaining > 0, "Docker target identity deadline exceeded")
        return command(args, env, min(5, remaining))
    context = bounded(["docker", "context", "show"])
    host = bounded(["docker", "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"])
    require(context == "default" and host == "unix:///var/run/docker.sock", "unexpected local Docker target")
    daemon_id = bounded(["docker", "info", "--format", "{{.ID}}"] )
    require(daemon_id and re.fullmatch(r"[A-Za-z0-9:-]+", daemon_id), "Docker daemon identity unavailable")
    return {"context": context, "endpoint": host, "daemon_id": daemon_id}


def assert_free_ports(ports):
    for port in ports:
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                sock.bind(("127.0.0.1", port))
                sock.listen(1)
            except OSError:
                raise Error(f"ordinary port {port} is occupied; refusing to interfere") from None


def absent_response(kind, identity, code, stdout, stderr):
    if code == 0 or stdout not in ("", "[]"):
        return False
    # Never infer absence from a failed CLI, unavailable daemon or parse error.
    phrase = {"container": "No such container", "network": "network", "volume": "no such volume", "image": "No such image"}[kind]
    if kind == "volume" and stderr.strip() in (f"Error response from daemon: get {identity}: no such volume", f"Error: get {identity}: no such volume"):
        return True
    if kind == "network":
        return stderr.strip() in (f"Error response from daemon: network {identity} not found", f"Error: network {identity} not found")
    return stderr.strip() in (f"Error response from daemon: {phrase}: {identity}", f"Error: {phrase}: {identity}", f"Error: No such object: {identity}")


def sanitize_identity(kind, detail, name, project, labels, started):
    """Strictly project-specific identity; no inspect Env or credentials in ledger."""
    owned = detail.get("Config", {}).get("Labels", {}) if kind in ("container", "image") else detail.get("Labels", {})
    require(all((owned or {}).get(k) == v for k, v in labels.items()), "ownership label mismatch")
    out = {"kind": kind, "name": name, "labels": dict(labels)}
    if kind != "image":
        require(owned.get("com.docker.compose.project") == project, "Compose project identity mismatch")
        out["labels"]["com.docker.compose.project"] = project
    if kind == "volume":
        logical = name.removeprefix(project + "_")
        require(logical in VOLUMES and owned.get("com.docker.compose.volume") == logical and detail.get("Name") == name and detail.get("Driver") == "local" and detail.get("Scope") == "local" and not detail.get("Options"), "volume is not an exclusive local run volume")
        out.update(driver="local", creation=detail.get("CreatedAt"), mountpoint=detail.get("Mountpoint"), retention="DISPOSABLE_LAB", authorization=AUTHORIZATION)
        out["labels"]["com.docker.compose.volume"] = logical
        require(isinstance(out["mountpoint"], str) and out["mountpoint"].startswith("/"), "volume mountpoint unavailable")
    elif kind == "network":
        require(name == project + "_backend" and detail.get("Name") == name and owned.get("com.docker.compose.network") == "backend" and detail.get("Driver") == "bridge" and detail.get("Scope") == "local", "network is not an exclusive local run bridge")
        out.update(id=detail.get("Id"), creation=detail.get("Created"))
        out["labels"]["com.docker.compose.network"] = "backend"
    elif kind == "container":
        service = owned.get("com.docker.compose.service")
        require(service in SERVICES and name == f"{project}-{service}-1" and detail.get("Name") == "/" + name, "unexpected container identity")
        mounts = detail.get("Mounts", [])
        expected = [] if service not in MOUNTS else [(project + "_" + MOUNTS[service][0], MOUNTS[service][1])]
        require(all(m.get("Type") == "volume" and m.get("RW") is True for m in mounts) and sorted((m.get("Name"), m.get("Destination")) for m in mounts) == expected, "container uses an unexpected volume or bind mount")
        require(detail.get("HostConfig", {}).get("NetworkMode") == project + "_backend" and not detail.get("HostConfig", {}).get("Privileged"), "container uses an unexpected network or privilege")
        out.update(id=detail.get("Id"), creation=detail.get("Created"), image_id=detail.get("Image"), service=service, mounts=expected)
        out["labels"]["com.docker.compose.service"] = service
        require(ID.fullmatch(out["image_id"] or ""), "container image identity unavailable")
    elif kind == "image":
        tags = detail.get("RepoTags") or []
        digests = detail.get("RepoDigests") or []
        require(name in {f"{project}-{s}:latest" for s in BUILT} and tags == [name] and all(d.startswith(name.removesuffix(":latest") + "@sha256:") and ID.fullmatch(d.split("@", 1)[1]) for d in digests), "owned image has another tag or foreign digest")
        out.update(id=detail.get("Id"), creation=detail.get("Created"), tags=tags, digests=sorted(digests))
        require(ID.fullmatch(out["id"] or ""), "invalid owned image identity")
        return out
    else:
        raise Error("unknown resource kind")
    require(timestamp(out["creation"]) >= timestamp(started) - dt.timedelta(seconds=2), "resource predates its creation intent")
    if kind != "volume":
        require(HEX.fullmatch(out.get("id") or ""), "invalid resource ID")
    return out


def prior_identity(record):
    return {"kind": record["kind"], "name": record["name"], "id": record.get("id"), "creation": record.get("creation")}


def same_container_lineage(old, new):
    return (old.get("kind") == new.get("kind") == "container"
            and old.get("id") != new.get("id")
            and all(k in old and old[k] == new.get(k) for k in ("name", "service", "labels", "image_id", "mounts"))
            and timestamp(new["creation"]) > timestamp(old["creation"]))


class Trial:
    def __init__(self, base_dir, commit, n, original):
        self.run_id = uuid.uuid4().hex
        self.project = "stdu-m1-" + self.run_id
        self.env = child_env(self.project)
        self.labels = {"stdu.task.id": TASK, "stdu.run.id": self.run_id}
        self.path = base_dir / self.run_id
        self.path.mkdir(mode=0o700)
        self.ledger_path = self.path / "ledger.json"
        self.target = daemon(self.env)
        self.deadline = time.monotonic() + BUDGET["workload"]
        self.original = original
        self.ledger = {"task": TASK, "run": self.run_id, "project": self.project, "source_commit": commit, "trial": n, "docker": self.target, "authorization": AUTHORIZATION, "started": now(), "budgets": BUDGET, "intents": [], "resources": [], "shared_images": {}, "observations": [], "result": "IN_PROGRESS", "cleanup": "NOT_VERIFIED", "uncertain": False}
        self.active = {}
        self.baseline = None
        self.pending = False
        self.own_env = None
        self.overlay = None
        self.save()

    def save(self):
        tmp = self.ledger_path.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.ledger, f, sort_keys=True)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.ledger_path)
        fd = os.open(self.path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)

    def observe(self, stage):
        self.ledger["observations"].append(stage)
        self.save()
        print(f"M1 ordinary trial {self.ledger['trial']}: {stage}", flush=True)

    def allowance(self, requested):
        remaining = self.deadline - time.monotonic()
        require(remaining > 0, "trial deadline exceeded")
        return min(requested, remaining)

    def assert_target(self):
        self.allowance(1)
        require(daemon(self.env, self.allowance(15)) == self.target, "Docker context, endpoint or daemon changed")

    def cli(self, *args, timeout=15, data=None):
        self.allowance(1)
        return command(["docker", *args], self.env, self.allowance(timeout), data=data)

    def pnpm(self, *args, timeout=120):
        return command(["pnpm", *args], self.env, self.allowance(timeout))

    def doctor(self, stage):
        require(stage in DOCTOR_STAGES, "unexpected Compose doctor stage")
        receipts = self.ledger.setdefault("compose_doctor", [])
        require(len(receipts) < len(DOCTOR_STAGES) and stage == list(DOCTOR_STAGES)[len(receipts)], "unexpected Compose doctor observation order")
        self.assert_target()
        receipt = run_doctor_command(["pnpm", "--silent", "run", "compose:doctor"], self.env, self.allowance(DOCTOR_TIMEOUT), stage)
        verify_doctor_receipt(receipt, stage)
        self.assert_target()
        receipts.append(receipt)
        self.save()
        print("M6_COMPOSE_DOCTOR:" + json.dumps(receipt, sort_keys=True, separators=(",", ":")), flush=True)


    def compose_config(self, host):
        args = ["compose", "--project-directory", str(ROOT), "--env-file", str(ENV), "-p", self.project, "-f", str(BASE)]
        if host:
            args += ["-f", str(ROOT / "infra/compose/compose.host.yaml")]
        return json.loads(self.cli(*args, "config", "--format", "json"))

    def list_resources(self, kind, label=None):
        # Return exact identities keyed by actual immutable ID (volume by name),
        # images also retain their tag. Never run cleanup on a filtered listing.
        fmt = {"container": "{{.ID}}\t{{.Names}}", "network": "{{.ID}}\t{{.Name}}", "volume": "{{.Name}}\t{{.Name}}", "image": "{{.ID}}\t{{.Repository}}:{{.Tag}}"}[kind]
        args = [kind, "ls", "--format", fmt]
        if kind in ("container", "image"):
            args += ["--all"]
        if kind != "volume":
            args += ["--no-trunc"]
        if label:
            args += ["--filter", "label=" + label]
        output = self.cli(*args)
        result = set()
        for line in output.splitlines():
            pair = line.split("\t")
            require(len(pair) == 2 and all(pair), "unexpected Docker inventory format")
            result.add(tuple(pair))
        return result

    def inventory(self):
        self.assert_target()
        return {k: self.list_resources(k) for k in ("container", "network", "volume", "image")}

    def expected_names(self, kind):
        return {"container": {f"{self.project}-{x}-1" for x in SERVICES}, "volume": {self.project + "_" + v for v in VOLUMES}, "network": {self.project + "_backend"}, "image": {f"{self.project}-{x}:latest" for x in BUILT}}[kind]

    def candidates(self, kind, inventory):
        names = self.expected_names(kind)
        tagged = self.list_resources(kind, "stdu.run.id=" + self.run_id)
        if kind != "image":
            tagged |= self.list_resources(kind, "com.docker.compose.project=" + self.project)
        matched = {(i, name) for i, name in inventory[kind] if name in names}
        require(tagged == matched, "unexpected/missing project ownership labels or name collision")
        require(len(matched) == len({n for _, n in matched}), "ambiguous resource name")
        return matched

    def inspect(self, kind, identity):
        result = json.loads(self.cli(kind, "inspect", identity))
        require(isinstance(result, list) and len(result) == 1 and isinstance(result[0], dict), "unexpected Docker inspect result")
        return result[0]

    def absent(self, kind, identity):
        self.assert_target()
        code, stdout, stderr = run_command(["docker", kind, "inspect", identity], self.env, self.allowance(15))
        require(absent_response(kind, identity, code, stdout, stderr), "exact resource absence is not confirmed")
        self.assert_target()

    def preflight(self):
        require(not ENV.exists() and not ENV.is_symlink() and BASE.read_bytes() == self.original, "existing local config or Compose drift")
        require(not (ROOT / ".env").exists() and not (ROOT / ".env").is_symlink(), "unexpected Compose dotenv file")
        assert_free_ports(PORTS)
        self.baseline = self.inventory()
        for kind in self.baseline:
            require(not self.candidates(kind, self.baseline), "pre-existing trial resource; do not adopt")
        self.ledger["foreign_before"] = {k: {"count": len(v), "identity_list_sha256": hashlib.sha256(json.dumps(sorted(v)).encode()).hexdigest()} for k, v in self.baseline.items()}
        self.save()

    def owned_snapshot(self, *, new=False, replacement_scope=()):
        replacements = set(replacement_scope)
        if new or replacements:
            require(self.pending and self.ledger["intents"], "creation/replacement has no pending request")
            intent = self.ledger["intents"][-1]
            require(intent["outcome"] == "PENDING" and intent["creation"] == new
                    and new == (intent["operation"] in CREATION_OPERATIONS)
                    and replacements == set(REPLACEMENT_OPERATIONS.get(intent["operation"], ()))
                    and intent["replacement_services"] == sorted(replacements), "unexpected creation/replacement authorization")
        inventory = self.inventory()
        current = {}
        for kind in inventory:
            for identity, name in sorted(self.candidates(kind, inventory)):
                key = (kind, name)
                old = self.active.get(key)
                record = sanitize_identity(kind, self.inspect(kind, identity), name, self.project, self.labels, self.ledger["started"])
                # Never adopt an object whose identity existed before this run.
                require(not any(i == identity or n == name for i, n in self.baseline[kind]), "pre-existing identity cannot be owned")
                require(kind == "volume" or record.get("id") == identity, "listed and inspected identity differ")
                if old and all(old.get(k) == v for k, v in record.items()):
                    current[key] = old
                    continue
                if old:
                    require(kind == "container" and old.get("service") in replacements
                            and old.get("cleanup") == "PRESENT" and same_container_lineage(old, record),
                            "unexpected replacement or changed identity")
                    require(intent["prior_owned"].count(prior_identity(old)) == 1, "replacement of container not uniquely recorded before request")
                    # App restart may recreate only containers using the exact
                    # previously attested build, never a new/changed image.
                    if intent["operation"] == "compose:up:restart":
                        image = self.active.get(("image", f"{self.project}-{old['service']}:latest"))
                        require(image and image.get("id") == record["image_id"] and image.get("cleanup") == "PRESENT", "restart replacement does not use the recorded owned build")
                else:
                    require(new, "unrecorded resource outside creation request")
                # For restart, no new volume/network/image/name or dependency
                # may be adopted, even with correct-looking labels.
                require(kind == "image" or timestamp(record["creation"]) >= timestamp(intent["at"]) - dt.timedelta(seconds=2), "identity predates creation request")
                require(kind == "volume" or all(r.get("id") != identity for r in self.ledger["resources"]), "previously recorded immutable ID reused")
                phase = len(self.ledger["intents"]) - 1
                if old:
                    self.absent(kind, old["id"])
                    old.update(cleanup="ABSENT_COMPOSE_RECREATE", verified_absent_at=now(), replaced_by=identity, replacement_intent=phase)
                    record["replaces"] = old["id"]
                record.update(confirmed_at=now(), creation_intent=phase, cleanup="PRESENT")
                self.ledger["resources"].append(record)
                current[key] = record
                self.save()
        require(set(self.active) <= set(current), "previously recorded resource disappeared without a permitted transition")
        self.active = current
        self.save()

    def intent(self, operation, *, creation):
        self.ledger["intents"].append({"operation": operation, "at": now(), "creation": creation, "replacement_services": sorted(REPLACEMENT_OPERATIONS.get(operation, ())), "expected_names": {k: sorted(self.expected_names(k)) for k in ("container", "network", "volume", "image")}, "prior_owned": [prior_identity(v) for v in self.active.values()], "outcome": "PENDING"})
        self.pending = True
        self.save()

    def mutate(self, operation, callback, *, creation=False):
        require(creation == (operation in CREATION_OPERATIONS), "unexpected resource creation authorization")
        self.owned_snapshot()
        self.intent(operation, creation=creation)
        try:
            self.assert_target()
            result = callback()
            self.owned_snapshot(new=creation, replacement_scope=REPLACEMENT_OPERATIONS.get(operation, ()))
        except BaseException:
            self.ledger["uncertain"] = True
            self.save()
            raise
        self.ledger["intents"][-1]["outcome"] = "CONFIRMED"
        self.pending = False
        self.save()
        return result

    def service(self, name):
        return self.active[("container", f"{self.project}-{name}-1")]

    def assert_topology(self, expected, *, healthy=False, host=False):
        self.owned_snapshot()
        require({v["service"] for k, v in self.active.items() if k[0] == "container"} == expected, "unexpected container service set")
        require(("network", self.project + "_backend") in self.active, "missing ordinary backend network")
        required_volumes = {self.project + "_" + MOUNTS[s][0] for s in expected if s in MOUNTS}
        require(required_volumes <= {k[1] for k in self.active if k[0] == "volume"}, "missing persistent ordinary volumes")
        for service in expected:
            container = self.service(service)
            detail = self.inspect("container", container["id"])
            published = {"web": (3000, 3000), "api": (3001, 3001)}
            if host:
                published.update(postgres=(15432, 5432), redis=(16379, 6379))
            bindings = detail.get("NetworkSettings", {}).get("Ports", {})
            actual = sorted((port, b.get("HostIp"), b.get("HostPort")) for port, values in bindings.items() for b in values or [])
            expected_bindings = [] if service not in published else [(str(published[service][1]) + "/tcp", "127.0.0.1", str(published[service][0]))]
            require(actual == expected_bindings, "actual published ports do not match ordinary isolated model")
            if healthy:
                state = detail.get("State", {})
                require(state.get("Running") is True and not state.get("Paused") and state.get("Health", {}).get("Status") == "healthy", "container is not running healthy")
            if service in SHARED:
                tag = SHARED[service]
                image = self.inspect("image", tag)
                require(image.get("Id") == container["image_id"] and image.get("RepoDigests"), "shared base image identity/digest unavailable")
                old = self.ledger["shared_images"].get(tag)
                observation = {"id": image["Id"], "digests": sorted(image["RepoDigests"]), "reused": any(i == image["Id"] for i, _ in self.baseline["image"]), "retention": "SHARED_PRESERVE"}
                require(old is None or old == observation, "shared image changed during trial")
                self.ledger["shared_images"][tag] = observation
            else:
                image = self.active[("image", f"{self.project}-{service}:latest")]
                require(image["id"] == container["image_id"], "container is not using the recorded owned build")
        self.save()

    def config(self):
        self.pnpm("env:init")
        require(ENV.is_file() and not ENV.is_symlink(), "env:init did not create an isolated file")
        raw = ENV.read_bytes()
        self.own_env = (ENV.stat().st_ino, hashlib.sha256(raw).digest())
        require(ENV.stat().st_mode & 0o077 == 0, "generated configuration is not private")
        self.pnpm("env:init")
        require(ENV.read_bytes() == raw, "repeat env:init changed existing config")
        values = dict(line.split("=", 1) for line in raw.decode().splitlines() if line)
        for k, v in {"APP_ENV": "development", "POSTGRES_USER": "stdu", "POSTGRES_DB": "stdu", "POSTGRES_HOST_PORT": "15432", "REDIS_HOST_PORT": "16379", "COOKIE_PROFILE": "loopback"}.items():
            require(values.get(k) == v, "env:init produced unexpected ordinary local config")
        for k in ("POSTGRES_PASSWORD", "REDIS_PASSWORD", "STDU_RUNTIME_PASSWORD", "SESSION_HMAC_KEY", "RATE_LIMIT_KEY"):
            require(HEX.fullmatch(values.get(k, "")), "generated synthetic secret format mismatch")
        require(len({values[k] for k in ("POSTGRES_PASSWORD", "REDIS_PASSWORD", "STDU_RUNTIME_PASSWORD", "SESSION_HMAC_KEY", "RATE_LIMIT_KEY")}) == 5, "generated credentials are not independent")
        expected = {"DATABASE_URL": f"postgresql://stdu_runtime:{values['STDU_RUNTIME_PASSWORD']}@127.0.0.1:15432/stdu", "MIGRATION_DATABASE_URL": f"postgresql://stdu:{values['POSTGRES_PASSWORD']}@127.0.0.1:15432/stdu", "STAFF_DATABASE_URL": f"postgresql://stdu_runtime:{values['STDU_RUNTIME_PASSWORD']}@127.0.0.1:15432/stdu", "STAFF_COMPOSE_DATABASE_URL": f"postgresql://stdu_runtime:{values['STDU_RUNTIME_PASSWORD']}@postgres:5432/stdu", "REDIS_URL": f"redis://:{values['REDIS_PASSWORD']}@127.0.0.1:16379/0"}
        require(all(values.get(k) == v for k, v in expected.items()), "generated DB/Redis URLs are not exact isolated targets")
        public = {"STAFF_ORIGINS": "http://127.0.0.1:3000", "API_INTERNAL_URL": "http://127.0.0.1:3001", "FILE_STORAGE_ROOT": ".local/files"}
        require(all(values.get(k) == v for k, v in public.items()) and set(values) == set(expected) | set(public) | {"APP_ENV", "POSTGRES_USER", "POSTGRES_DB", "POSTGRES_HOST_PORT", "REDIS_HOST_PORT", "COOKIE_PROFILE", "POSTGRES_PASSWORD", "REDIS_PASSWORD", "STDU_RUNTIME_PASSWORD", "SESSION_HMAC_KEY", "RATE_LIMIT_KEY"}, "generated configuration contains unexpected settings")
        self.observe("env-preserved")
        plain = [self.compose_config(host) for host in (False, True)]
        self.overlay = labelled_source(self.original.decode(), self.labels).encode()
        BASE.write_bytes(self.overlay)
        for host, original in zip((False, True), plain):
            verify_models(original, self.compose_config(host), self.labels, self.project, host)
        self.observe("plain-model-equivalent")

    def execute(self, service, *args, data=None, user=None, timeout=20):
        self.assert_target()
        record = self.service(service)
        fresh = sanitize_identity("container", self.inspect("container", record["id"]), record["name"], self.project, self.labels, self.ledger["started"])
        require(all(record.get(k) == v for k, v in fresh.items()), "container replaced before exec")
        require(user is None or (user == "postgres" and service == "postgres"), "unexpected container exec user")
        user_args = () if user is None else ("--user", user)
        return self.cli("exec", "-i", *user_args, record["id"], *args, timeout=timeout, data=data)

    def http(self, service, path):
        if service == "ingestion":
            code = "import json,urllib.request,urllib.error\ntry:\n r=urllib.request.urlopen('http://127.0.0.1:8000' + " + repr(path) + ",timeout=8)\nexcept urllib.error.HTTPError as e:\n r=e\nprint(json.dumps([r.code,json.loads(r.read())]))"
            return json.loads(self.execute(service, "python", "-c", code))
        port = {"api": 3001, "web": 3000}[service]
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            response = opener.open(f"http://127.0.0.1:{port}{path}", timeout=self.allowance(10))
        except urllib.error.HTTPError as error:
            response = error
        with response:
            body = response.read(1024 * 1024 + 1)
            require(len(body) <= 1024 * 1024, "HTTP response exceeds bound")
            return response.status, body.decode() if path == "/" else json.loads(body)

    def wait_health(self, down=None):
        deadline = min(self.deadline, time.monotonic() + 120)
        while time.monotonic() < deadline:
            try:
                live = [self.http(s, "/health/live") for s in ("api", "web", "ingestion")]
                readiness = [self.http(s, "/health/ready") for s in ("api", "web", "ingestion")]
                if health_matches(live, readiness, down):
                    return
            except (OSError, ValueError, KeyError, urllib.error.URLError):
                pass
            time.sleep(1)
        raise Error("ordinary HTTP liveness/readiness transition not verified")

    def sentinel(self, write=False):
        marker = self.run_id
        pg = ["psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "stdu", "-d", "stdu", "-At"]
        if write:
            # Dedicated test table in this trial DB; no application/customer data.
            self.execute("postgres", *pg, data=f"CREATE TABLE public.m1_lifecycle_witness (marker text PRIMARY KEY); CREATE TABLE public.m1_lifecycle_witness_child (ordinal integer PRIMARY KEY, marker text NOT NULL REFERENCES public.m1_lifecycle_witness(marker)); INSERT INTO public.m1_lifecycle_witness VALUES ('{marker}'); INSERT INTO public.m1_lifecycle_witness_child VALUES (1,'{marker}'),(2,'{marker}');\n")
            require(self.execute("redis", "sh", "-ec", 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --raw SET m1-lifecycle-witness "$1"', "sh", marker) == "OK", "Redis witness write failed")
            self.execute("api", "node", "-e", 'require("fs").writeFileSync("/data/files/m1-lifecycle-witness", process.argv[1], {flag:"wx"})', marker)
        require(self.execute("postgres", *pg, data="SELECT marker FROM public.m1_lifecycle_witness;\n") == marker, "PostgreSQL witness not retained")
        require(self.execute("postgres", *pg, data="SELECT c.ordinal || ':' || p.marker FROM public.m1_lifecycle_witness_child c JOIN public.m1_lifecycle_witness p USING(marker) ORDER BY c.ordinal;\n") == f"1:{marker}\n2:{marker}", "PostgreSQL related witnesses not retained")
        require(self.execute("redis", "sh", "-ec", 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --raw GET m1-lifecycle-witness') == marker, "Redis witness not retained")
        require(self.execute("redis", "sh", "-ec", 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --raw CONFIG GET appendonly') == "appendonly\nyes", "Redis AOF is not active")
        require(self.execute("redis", "sh", "-ec", 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --raw CONFIG GET appendfsync') == "appendfsync\nalways", "Redis AOF fsync profile was not preserved")
        require(self.execute("api", "node", "-e", 'process.stdout.write(require("fs").readFileSync("/data/files/m1-lifecycle-witness", "utf8"))') == marker, "private-file witness not retained")

    def pg(self, sql, socket_dir="/var/run/postgresql", port=5432, *, database="stdu"):
        require((socket_dir == "/var/run/postgresql" and port == 5432) or (socket_dir == "/tmp/stdu-m1-" + self.run_id + "/socket" and port == 25432), "refusing an unexpected PostgreSQL socket/port")
        require(database in ("stdu", "postgres"), "unexpected synthetic database")
        return self.execute("postgres", "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", "-h", socket_dir, "-p", str(port), "-U", "stdu", "-d", database, data=sql, user="postgres", timeout=60)

    def pg_facts(self, socket_dir, port):
        # No raw rows leave the owned container. The source and restored
        # schemas are compared structurally (not SQL spelling, owners or ACL).
        query = lambda sql: self.pg(sql, socket_dir, port)
        tables = json.loads(query("""
SELECT jsonb_agg(jsonb_build_array(n.nspname,c.relname) ORDER BY n.nspname,c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind='r' AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema';
"""))
        require(isinstance(tables, list) and 20 <= len(tables) <= 150 and all(isinstance(t, list) and len(t) == 2 and t[0] in ('public', 'm46') and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", t[1]) for t in tables), "unexpected synthetic database relation inventory")
        count_sql = []
        hash_sql = []
        for schema, table in tables:
            name = schema + "." + table
            relation = f'"{schema}"."{table}"'
            count_sql.append(f"SELECT '{name}' AS name,count(*) AS n,coalesce(sum(octet_length(to_jsonb(t)::text)),0) AS bytes FROM {relation} t")
            hash_sql.append(f"SELECT '{name}' AS name,count(*) AS n,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text COLLATE \"C\"),''),'UTF8')),'hex') AS sha FROM {relation} t")
        setup = "SET timezone='UTC'; SET bytea_output='hex'; SET DateStyle='ISO, YMD';\n"
        counts = json.loads(query(setup + "SELECT jsonb_agg(to_jsonb(t) ORDER BY name) FROM (" + " UNION ALL ".join(count_sql) + ") t;"))
        require(len(counts) == len(tables) and all(0 <= c['n'] <= 10000 and 0 <= c['bytes'] <= 16 * 1024 * 1024 for c in counts) and sum(c['n'] for c in counts) <= 100000 and sum(c['bytes'] for c in counts) <= 64 * 1024 * 1024, "synthetic logical backup data bound exceeded")
        rows = json.loads(query(setup + "SELECT jsonb_agg(to_jsonb(t) ORDER BY name) FROM (" + " UNION ALL ".join(hash_sql) + ") t;"))
        require(len(rows) == len(tables) and all(HEX.fullmatch(row['sha']) for row in rows) and [(r['name'], r['n']) for r in rows] == [(r['name'], r['n']) for r in counts], "row fingerprint evidence mismatch")
        # Like the existing paired restore, normalize public constraints/indexes
        # by structural relational fields (pg_restore can reparse expressions).
        # Keep exact function/view definitions and m46 constraint/index SQL.
        structure = json.loads(query("""
WITH facts AS (
SELECT 'relation' kind,n.nspname||'.'||c.relname name,jsonb_build_array(c.relkind,c.relpersistence,c.relrowsecurity,c.relforcerowsecurity) fact
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','m46') AND c.relkind IN('r','v','S','m','p')
UNION ALL
SELECT 'constraint',n.nspname||'.'||c.relname||'.'||t.conname,
 jsonb_build_array(CASE WHEN n.nspname='m46' THEN pg_get_constraintdef(t.oid) ELSE NULL END,
 t.contype,t.convalidated,t.condeferrable,t.condeferred,t.conkey,CASE WHEN t.confrelid=0 THEN NULL ELSE t.confrelid::regclass::text END,t.confkey,t.confupdtype,t.confdeltype,t.confmatchtype,t.conislocal)
FROM pg_constraint t JOIN pg_class c ON c.oid=t.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','m46')
UNION ALL
SELECT 'trigger',n.nspname||'.'||c.relname||'.'||t.tgname,jsonb_build_array(CASE WHEN n.nspname='m46' THEN pg_get_triggerdef(t.oid) ELSE NULL END,t.tgenabled,t.tgtype,t.tgfoid::regprocedure::text,t.tgattr::text,t.tgqual IS NOT NULL,t.tgdeferrable,t.tginitdeferred)
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','m46') AND NOT t.tgisinternal
UNION ALL
SELECT 'index',n.nspname||'.'||c.relname,jsonb_build_array(CASE WHEN n.nspname='m46' THEN pg_get_indexdef(c.oid) ELSE NULL END,i.indisvalid,i.indisready,i.indisunique,i.indisprimary,i.indnullsnotdistinct,i.indkey::text,COALESCE((SELECT jsonb_agg(oc.opcnamespace::regnamespace::text||'.'||oc.opcname ORDER BY z.ord) FROM unnest(i.indclass::oid[]) WITH ORDINALITY z(opc,ord) JOIN pg_opclass oc ON oc.oid=z.opc),'[]'::jsonb),i.indoption::text,i.indexprs IS NOT NULL,i.indpred IS NOT NULL)
FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','m46')
UNION ALL
SELECT 'view',n.nspname||'.'||c.relname,jsonb_build_array(pg_get_viewdef(c.oid)) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','m46') AND c.relkind IN('v','m')
UNION ALL
SELECT 'column',n.nspname||'.'||c.relname||'.'||a.attname,jsonb_build_array(a.attnum,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid),a.attcollation::regcollation::text)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON c.oid=a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE n.nspname IN('public','m46') AND c.relkind IN('r','v','m','p') AND a.attnum>0 AND NOT a.attisdropped
UNION ALL
SELECT 'function',n.nspname||'.'||p.proname||'('||oidvectortypes(p.proargtypes)||')',jsonb_build_array(p.prosecdef,p.proconfig,pg_get_functiondef(p.oid)) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN('public','m46') AND p.prokind IN('f','p')
UNION ALL
SELECT 'sequence',s.schemaname||'.'||s.sequencename,jsonb_build_array(s.data_type::text,s.start_value,s.min_value,s.max_value,s.increment_by,s.cycle,s.cache_size,s.last_value) FROM pg_sequences s WHERE s.schemaname IN('public','m46')
UNION ALL
SELECT 'enum',n.nspname||'.'||t.typname,jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname IN('public','m46') GROUP BY n.nspname,t.typname
)
SELECT jsonb_build_object('objects',count(*),'foreign_keys',count(*) FILTER(WHERE kind='constraint' AND fact->>1='f'),'sha',encode(sha256(convert_to(jsonb_agg(to_jsonb(facts) ORDER BY kind,name)::text,'UTF8')),'hex')) FROM facts;
"""))
        require(structure['objects'] > len(tables) and structure['foreign_keys'] > 0 and HEX.fullmatch(structure['sha']), "logical schema/foreign-key evidence missing")
        witness = query("SELECT marker FROM public.m1_lifecycle_witness;")
        require(witness == self.run_id, "logical backup witness changed")
        related = query("SELECT c.ordinal || ':' || p.marker FROM public.m1_lifecycle_witness_child c JOIN public.m1_lifecycle_witness p USING(marker) ORDER BY c.ordinal;")
        require(related == f"1:{witness}\n2:{witness}", "logical backup related witnesses changed")
        return {"tables": len(tables), "rows": sum(r['n'] for r in rows), "row_manifest_sha": hashlib.sha256(json.dumps(rows, sort_keys=True, separators=(',', ':')).encode()).hexdigest(), "schema": structure, "witness": witness, "related_witness_count": 2}

    def backup(self):
        pg = self.service("postgres")
        root = "/tmp/stdu-m1-" + self.run_id
        data_dir = root + "/data"
        socket_dir = root + "/socket"
        dump = root + "/database.dump"
        def pg_exec(*args, timeout=60):
            return self.execute("postgres", *args, user="postgres", timeout=timeout)
        # Application and Redis are stopped; source primary is this exact ID only.
        self.ledger["logical_backup"] = {"profile": "SYNTHETIC_DB_ONLY_NO_OWNER_ACL_NOT_PAIRED", "source_container_id": pg["id"], "target_data_directory": data_dir, "target_socket_directory": socket_dir, "target_port": 25432, "timing_scope": "MONOTONIC_WALL_MS_INCLUDING_DOCKER_EXEC_EXCLUDING_SETUP_AND_VERIFICATION", "capture_ms": None, "restore_ms": None, "target_shutdown": "NOT_STARTED"}
        evidence = self.ledger["logical_backup"]
        self.save()
        for service in SERVICES - {"postgres"}:
            require(self.inspect("container", self.service(service)["id"])["State"]["Running"] is False, "backup source has an active application/dependency container")
        deadline = min(self.deadline, time.monotonic() + 90)
        while time.monotonic() < deadline:
            detail = self.inspect("container", pg["id"])
            if detail["State"].get("Running") is True and detail["State"].get("Health", {}).get("Status") == "healthy":
                require(not any(bindings for bindings in detail.get("NetworkSettings", {}).get("Ports", {}).values()), "backup source has a published PostgreSQL port")
                break
            time.sleep(1)
        else:
            raise Error("backup source PostgreSQL did not reach healthy state")
        client_deadline = min(self.deadline, time.monotonic() + 10)
        while self.pg("SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid();") != "0":
            require(time.monotonic() < client_deadline, "backup source has an active foreign/application client")
            time.sleep(0.25)
        evidence["source_clients_quiescent"] = True
        source_id = self.pg("SELECT system_identifier::text FROM pg_control_system();")
        source_data = self.pg("SHOW data_directory;")
        locale_sql = "SELECT jsonb_build_object('collate',datcollate,'ctype',datctype,'provider',datlocprovider,'locale',datlocale,'encoding',pg_encoding_to_char(encoding)) FROM pg_database WHERE datname=current_database();"
        source_locale = json.loads(self.pg(locale_sql))
        source_collate, source_ctype = source_locale["collate"], source_locale["ctype"]
        require(re.fullmatch(r"[0-9]{10,30}", source_id) and source_data.startswith("/var/lib/postgresql/") and source_locale["encoding"] == "UTF8" and source_locale["provider"] == "c" and re.fullmatch(r"[A-Za-z0-9_.@-]+", source_collate) and re.fullmatch(r"[A-Za-z0-9_.@-]+", source_ctype), "unexpected source database identity or locale")
        evidence.update(source_system_id=source_id, source_data_directory=source_data, source_locale=source_locale, source_before=self.pg_facts("/var/run/postgresql", 5432))
        self.save()
        # Exclusive mkdir under container-private writable layer, never a named volume.
        pg_exec("mkdir", "-m", "700", root)
        pg_exec("mkdir", "-m", "700", socket_dir)
        started = time.monotonic_ns()
        pg_exec("pg_dump", "-h", "/var/run/postgresql", "-p", "5432", "-U", "stdu", "-d", "stdu", "-Fc", "--no-owner", "--no-acl", "--file", dump, timeout=120)
        evidence["capture_ms"] = max(1, (time.monotonic_ns() - started + 999999) // 1000000)
        archive_size = int(pg_exec("stat", "-c", "%s", dump))
        archive_sha = pg_exec("sha256sum", dump).split()[0]
        require(0 < archive_size <= 64 * 1024 * 1024 and HEX.fullmatch(archive_sha), "logical backup archive identity/size invalid")
        evidence.update(archive_bytes=archive_size, archive_sha=archive_sha)
        self.save()
        pg_exec("initdb", "-D", data_dir, "--username=stdu", "--auth-local=trust", "--auth-host=reject", "--encoding=UTF8", "--locale-provider=libc", "--lc-collate=" + source_collate, "--lc-ctype=" + source_ctype, timeout=90)
        evidence["target_shutdown"] = "START_INTENT"
        self.save()
        started_target = False
        target_pid = ""
        try:
            # The unique 0700 Unix socket is not published or network-listening.
            options = f"-c listen_addresses='' -k {socket_dir} -p 25432 -c unix_socket_permissions=0700 -c shared_buffers=16MB -c max_connections=12 -c maintenance_work_mem=32MB -c work_mem=2MB"
            pg_exec("pg_ctl", "-D", data_dir, "-l", root + "/target.log", "-o", options, "-w", "-t", "40", "start", timeout=50)
            started_target = True
            target_pid = pg_exec("sed", "-n", "1p", data_dir + "/postmaster.pid")
            require(re.fullmatch(r"[1-9][0-9]*", target_pid), "target postmaster PID unavailable")
            source_pid = pg_exec("sed", "-n", "1p", source_data + "/postmaster.pid")
            require(re.fullmatch(r"[1-9][0-9]*", source_pid) and source_pid != target_pid, "target postmaster PID is not independent")
            evidence["source_postmaster_pid"] = source_pid
            evidence["target_postmaster_pid"] = target_pid
            evidence["target_shutdown"] = "RUNNING"
            self.save()
            target_id = self.pg("SELECT system_identifier::text FROM pg_control_system();", socket_dir, 25432, database="postgres")
            require(re.fullmatch(r"[0-9]{10,30}", target_id) and target_id != source_id and self.pg("SHOW data_directory;", socket_dir, 25432, database="postgres") == data_dir and self.pg("SHOW listen_addresses;", socket_dir, 25432, database="postgres") == "" and self.pg("SHOW unix_socket_directories;", socket_dir, 25432, database="postgres") == socket_dir and self.pg("SHOW port;", socket_dir, 25432, database="postgres") == "25432", "target is not a distinct private PostgreSQL system")
            evidence["target_system_id"] = target_id
            self.save()
            pg_exec("createdb", "-h", socket_dir, "-p", "25432", "-U", "stdu", "-T", "template0", "stdu")
            require(self.pg("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','m46') AND c.relkind='r';", socket_dir, 25432) == "0", "restore target is not a fresh database")
            evidence["target_locale"] = json.loads(self.pg(locale_sql, socket_dir, 25432))
            require(evidence["target_locale"] == source_locale, "independent target database locale differs from source")
            require(pg_exec("sha256sum", dump).split()[0] == archive_sha, "logical backup archive changed before restore")
            started = time.monotonic_ns()
            pg_exec("pg_restore", "-h", socket_dir, "-p", "25432", "-U", "stdu", "-d", "stdu", "--exit-on-error", "--single-transaction", "--no-owner", "--no-acl", dump, timeout=120)
            evidence["restore_ms"] = max(1, (time.monotonic_ns() - started + 999999) // 1000000)
            # A real target-only orphan insert must fail its restored FK. The
            # exception subtransaction rolls back; no new row is accepted.
            self.pg("DO $$ BEGIN BEGIN INSERT INTO public.m1_lifecycle_witness_child VALUES (3,'missing-parent'); RAISE EXCEPTION 'restored FK failed to reject orphan'; EXCEPTION WHEN foreign_key_violation THEN NULL; END; END $$;", socket_dir, 25432)
            evidence["target_fk_rejects_orphan"] = True
            evidence["target_after"] = self.pg_facts(socket_dir, 25432)
            evidence["source_after"] = self.pg_facts("/var/run/postgresql", 5432)
            require(evidence["source_before"] == evidence["source_after"] == evidence["target_after"], "logical backup/restore source/target schema or data parity failed")
            require(self.pg("SELECT system_identifier::text FROM pg_control_system();") == source_id and pg_exec("sha256sum", dump).split()[0] == archive_sha, "source system or archive changed during restore")
            self.save()
        except BaseException as exc:
            evidence["restore_error"] = str(exc) if isinstance(exc, Error) else "unexpected backup/restore error (details suppressed)"
            self.save()
            raise
        finally:
            # Never stop any other postmaster. Verify the target PID-file's
            # data directory, port and socket before using pg_ctl on this path.
            # If start/stop was interrupted, the outer intent remains pending
            # and Docker cleanup is blocked even if this shutdown probe works.
            evidence["target_shutdown"] = "STOP_INTENT"
            self.save()
            workload_deadline = self.deadline
            self.deadline = time.monotonic() + BUDGET["backup_target_stop"]
            try:
                pg_exec("sh", "-ec", 'data="$1"; socket="$2"; actual_pid="$3"; was_started="$4"; pidfile="$data/postmaster.pid"; if test "$was_started" = yes; then test -f "$pidfile"; test -n "$actual_pid"; fi; if test -f "$pidfile"; then if test -n "$actual_pid"; then test "$(sed -n \'1p\' "$pidfile")" = "$actual_pid"; fi; pid="$(sed -n \'1p\' "$pidfile")"; case "$pid" in \'\'|*[!0-9]*) exit 1;; esac; test "$(readlink -f "/proc/$pid/cwd")" = "$data"; test "$(sed -n \'2p\' "$pidfile")" = "$data"; test "$(sed -n \'4p\' "$pidfile")" = 25432; test "$(sed -n \'5p\' "$pidfile")" = "$socket"; pg_ctl -D "$data" -m fast -w -t 30 stop; fi; test ! -e "$pidfile"; test ! -e "$socket/.s.PGSQL.25432"; test ! -e "$socket/.s.PGSQL.25432.lock"', "sh", data_dir, socket_dir, target_pid, "yes" if started_target else "no", timeout=40)
                evidence["target_shutdown"] = "CONFIRMED" if started_target else "START_UNCONFIRMED_RETAIN"
            except BaseException as exc:
                evidence["target_shutdown"] = "BLOCKED"
                evidence["shutdown_error"] = str(exc) if isinstance(exc, Error) else "unexpected target shutdown failure (details suppressed)"
                raise
            finally:
                self.deadline = workload_deadline
                self.save()
        verify_backup(evidence, self.run_id)
        self.observe("logical-backup-restore")

    def operator_state(self, database):
        # Never persist raw credential verifier bytes. Compare only private synthetic
        # role state, public relations, and the complete ordered migration ledger.
        common = self.pg("SELECT jsonb_build_array((SELECT jsonb_agg(to_jsonb(r)) FROM pg_authid r WHERE rolname='stdu_runtime'),(SELECT jsonb_agg(jsonb_build_array(relname,relkind) ORDER BY relname) FROM pg_class WHERE relnamespace='public'::regnamespace),to_regclass('public._prisma_migrations') IS NOT NULL);", database=database)
        parsed = json.loads(common)
        ledger = self.pg("SELECT jsonb_agg(to_jsonb(m) ORDER BY migration_name) FROM public._prisma_migrations m;", database=database) if parsed[2] else ""
        return hashlib.sha256((common + "\n" + ledger).encode()).hexdigest()

    def stale_receipt_refusal(self):
        # Only the brand-new hosted trial receipt. Hardlink keeps the exact
        # original inode/mode/bytes for restoration. Never edit a foreign file.
        directory = ROOT / ".local" / "docker-targets" / self.project
        receipt = directory / "receipt.json"
        require(directory.resolve() == directory and receipt.is_file() and not receipt.is_symlink() and receipt.stat().st_nlink == 1, "own ordinary receipt absent or ambiguous")
        original, original_inode = receipt.read_bytes(), receipt.stat().st_ino
        data = json.loads(original)
        require(data.get("target", {}).get("daemon") == self.target["daemon_id"] and data["target"].get("project") == self.project and data["target"].get("workdir") == str(ROOT), "receipt is not this confirmed local installation")
        require({c["id"] for c in data["resources"]["containers"]} == {self.service(k)["id"] for k in DEPENDENCIES}, "receipt container IDs differ from owned ledger")
        require({v["name"] for v in data["resources"]["volumes"]} == {v["name"] for (kind, _), v in self.active.items() if kind == "volume"}, "receipt volumes differ from owned ledger")
        def sample():
            self.assert_topology(DEPENDENCIES, healthy=True, host=True)
            return ([self.inspect("container", self.service(k)["id"])["State"]["StartedAt"] for k in sorted(DEPENDENCIES)], self.pg("SELECT system_identifier::text || ':' || pg_postmaster_start_time()::text FROM pg_control_system();"), self.operator_state("stdu"))
        before = sample()
        data["target"]["daemon"] = "stale-" + self.run_id
        stale = json.dumps(data).encode()
        keep, staged = directory / ("m1-owned-" + self.run_id + ".save"), directory / ("m1-owned-" + self.run_id + ".new")
        with os.fdopen(os.open(staged, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as stream:
            stream.write(stale)
        os.link(receipt, keep)
        stale_inode = staged.stat().st_ino
        os.replace(staged, receipt)
        try:
            code, out, err = run_command(["pnpm", "infra:stop"], self.env, self.allowance(60))
            require(code != 0 and "Docker target is unconfirmed or belongs to a different installation." in out + err, "stale ordinary receipt did not refuse stop for target mismatch")
            require(before == sample(), "rejected stop changed owned service identities, start times or PostgreSQL state")
        finally:
            require(receipt.is_file() and not receipt.is_symlink() and receipt.stat().st_ino == stale_inode and receipt.read_bytes() == stale and keep.stat().st_ino == original_inode and keep.read_bytes() == original, "receipt changed independently; preserve and inspect")
            os.replace(keep, receipt)
            require(receipt.stat().st_ino == original_inode and receipt.stat().st_nlink == 1 and receipt.read_bytes() == original, "original receipt was not restored")
        return {"stale_receipt_stop_refused": True, "resources_unchanged": True, "original_receipt_restored": True}

    def operator_refusals(self):
        env = dict(self.env)
        values = dict(line.split("=", 1) for line in ENV.read_text().splitlines() if line)
        # A valid independent DB in this owned cluster; not a made-up host/DSN.
        require(self.pg("SELECT current_database() || ':' || current_user;", database="postgres") == "postgres:stdu", "alternate local database unavailable")
        env["MIGRATION_DATABASE_URL"] = values["MIGRATION_DATABASE_URL"].rsplit("/", 1)[0] + "/postgres"
        before = [self.operator_state(db) for db in ("stdu", "postgres")]
        for args in (["node", "--env-file=.env.local", "apps/api/scripts/prepare-runtime-role.mjs"], ["pnpm", "db:migrate:deploy"]):
            code, out, err = run_command(args, env, self.allowance(60))
            require(code != 0 and (out + "\n" + err).count("No alternate target was used.") == 1, "wrong target CLI did not fail closed")
            require(all(secret not in out + err for secret in [env["MIGRATION_DATABASE_URL"], values["POSTGRES_PASSWORD"], values["STDU_RUNTIME_PASSWORD"]]), "operator refusal leaked a synthetic credential")
            require(before == [self.operator_state(db) for db in ("stdu", "postgres")], "wrong-target operator refusal changed database/role/ledger")
        return {"actual_commands_refused": ["role", "deploy"], "same_cluster_other_db": True, "both_snapshots_unchanged": True, "no_secret_output": True}

    def workload(self):
        self.preflight()
        self.config()
        self.mutate("infra:up", lambda: self.pnpm("infra:up", timeout=210), creation=True)
        self.assert_topology(DEPENDENCIES, healthy=True, host=True)
        self.doctor("infra-ready")
        self.observe("infra-ready")
        self.assert_target()
        db_proof = self.operator_refusals()
        db_proof.update(self.stale_receipt_refusal())
        role_output = command(["node", "--env-file=.env.local", "apps/api/scripts/prepare-runtime-role.mjs"], self.env, self.allowance(90))
        require(role_output.count("PASS stdu_runtime role prepared on verified local PostgreSQL.") == 1, "ordinary role proof missing")
        self.observe("role-initialized")
        deploy = self.pnpm("db:migrate:deploy", timeout=180)
        require(deploy.count("PASS Prisma deploy on verified local PostgreSQL.") == 1, "ordinary migration proof missing")
        after = self.operator_state("stdu")
        repeat = self.pnpm("db:migrate:deploy", timeout=180)
        require(repeat.count("PASS Prisma deploy on verified local PostgreSQL.") == 1 and self.operator_state("stdu") == after, "ordinary repeat changed ledger, catalog or role")
        db_proof.update(approved_role=True, approved_deploy=True, repeat_noop=True)
        self.ledger["operator_target"] = db_proof
        self.save()
        self.observe("migrated")
        assert_free_ports((3000, 3001))
        self.mutate("compose:up", lambda: self.pnpm("compose:up", timeout=780), creation=True)
        self.assert_topology(SERVICES, healthy=True)
        self.pnpm("compose:status")
        self.wait_health()
        code, page = self.http("web", "/")
        require(code == 200 and "STDU SHOP" in page, "ordinary web page unavailable")
        self.doctor("compose-ready")
        self.observe("compose-ready")
        self.sentinel(write=True)
        self.observe("sentinels-written")
        volume_identity = {k: v.copy() for k, v in self.active.items() if k[0] == "volume"}
        require(len(volume_identity) == 3, "not all three persistent volumes exist")
        for dependency in ("postgres", "redis"):
            item = self.service(dependency)
            self.mutate("stop:" + dependency, lambda: self.cli("stop", "--timeout", "10", item["id"], timeout=25))
            state = self.inspect("container", item["id"])["State"]
            require(state.get("Running") is False and not state.get("Paused"), "dependency did not genuinely stop")
            self.wait_health(down=dependency)
            self.observe(dependency + "-stopped")
            self.mutate("start:" + dependency, lambda: self.cli("start", item["id"], timeout=25))
            self.wait_health()
            self.sentinel()
            self.observe(dependency + "-recovered")
        self.mutate("compose:stop", lambda: self.pnpm("compose:stop"))
        self.pnpm("compose:status")
        for service in SERVICES:
            state = self.inspect("container", self.service(service)["id"])["State"]
            require(state.get("Running") is False and not state.get("Paused"), "ordinary project stop did not stop every service")
        assert_free_ports(PORTS)
        self.doctor("project-stopped")
        self.observe("project-stopped")
        # The independent restore uses a second private PGDATA inside the exact
        # disposable source container, not another Docker object or host port.
        pg = self.service("postgres")
        self.mutate("backup-source:start", lambda: self.cli("start", pg["id"], timeout=25))
        self.mutate("backup:independent-pgdata", self.backup)
        self.mutate("backup-source:stop", lambda: self.cli("stop", "--timeout", "10", pg["id"], timeout=25))
        require(self.inspect("container", pg["id"])["State"]["Running"] is False, "backup source did not stop")
        assert_free_ports(PORTS)
        # Compose may recreate built app containers while rebuilding the same images;
        # the restart intent permits only that exact replacement chain.
        self.mutate("compose:up:restart", lambda: self.pnpm("compose:up", timeout=450))
        self.assert_topology(SERVICES, healthy=True)
        self.pnpm("compose:status")
        self.wait_health()
        self.observe("project-restarted")
        require({k: v for k, v in self.active.items() if k[0] == "volume"} == volume_identity, "persistent volume identity changed")
        self.sentinel()
        self.observe("sentinels-retained")
        require(self.ledger["observations"] == STAGES, "incomplete ordinary lifecycle evidence")
        verify_doctor_receipts(self.ledger.get("compose_doctor"))
        self.ledger["result"] = "PASS_REAL_ORDINARY_LIFECYCLE"
        self.save()

    def assert_unchanged(self, record):
        self.assert_target()
        identifier = record.get("id", record["name"])
        fresh = sanitize_identity(record["kind"], self.inspect(record["kind"], identifier), record["name"], self.project, self.labels, self.ledger["started"])
        require(all(record.get(k) == v for k, v in fresh.items()), "cleanup identity no longer matches creation record")
        return identifier

    def all_containers(self):
        for identity, _ in sorted(self.list_resources("container")):
            yield self.inspect("container", identity)

    def require_unused(self, record):
        for item in self.all_containers():
            kind = record["kind"]
            if kind == "volume":
                used = any(m.get("Name") == record["name"] for m in item.get("Mounts", []))
            elif kind == "network":
                used = record["name"] in item.get("NetworkSettings", {}).get("Networks", {}) or item.get("HostConfig", {}).get("NetworkMode") in (record["id"], record["name"])
            else:
                used = item.get("Image") == record["id"] or item.get("Config", {}).get("Image") in (record["id"], record["name"])
            require(not used, "resource is still attached to a container; preserving it")

    def remove_owned(self, record):
        identifier = self.assert_unchanged(record)
        kind = record["kind"]
        record["cleanup_attempted_at"] = now()
        self.save()
        if kind == "container":
            state = self.inspect(kind, identifier).get("State", {})
            if state.get("Running"):
                require(not state.get("Paused"), "unexpected paused state; preserving container")
                self.assert_unchanged(record)
                self.cli("stop", "--timeout", "10", identifier, timeout=BUDGET["stop"])
            self.assert_unchanged(record)
            state = self.inspect(kind, identifier).get("State", {})
            require(state.get("Running") is False and not state.get("Paused") and not state.get("Restarting"), "container writers not quiescent")
        else:
            if kind == "volume":
                require(record.get("retention") == "DISPOSABLE_LAB" and record.get("authorization") == AUTHORIZATION and record.get("confirmed_at"), "volume disposal not explicitly authorized")
            self.require_unused(record)
            if kind == "network":
                require(not self.inspect(kind, identifier).get("Containers"), "network still attached")
            self.assert_unchanged(record)
        # No force, no prefix deletion, no compose down, no prune. Exact identities only.
        args = (kind, "rm", "--no-prune", identifier) if kind == "image" else (kind, "rm", identifier)
        self.assert_unchanged(record)
        self.cli(*args, timeout=BUDGET["remove"])
        self.absent(kind, identifier)
        if kind == "volume":
            require(not any(n == record["name"] for _, n in self.list_resources("volume")), "volume name reappeared; refusing further cleanup")
        record["cleanup"] = "ABSENT"
        record["verified_absent_at"] = now()
        del self.active[(kind, record["name"])]
        self.save()

    def record_uncertain_inventory(self):
        # Read-only reconciliation; never grant new deletion authority after an
        # interrupted/failed creation request. The pending intent is retained.
        try:
            inventory = self.inventory()
            observations = []
            for kind in inventory:
                for identity, name in sorted(inventory[kind]):
                    if name in self.expected_names(kind):
                        entry = {"kind": kind, "name": name, "observed_identity": identity, "authority": "UNCONFIRMED_RETAIN"}
                        observations.append(entry)
            self.ledger["unreconciled_inventory"] = observations
        except BaseException:
            self.ledger["unreconciled_inventory"] = "UNAVAILABLE; see pending exact creation intent"
        self.save()

    def cleanup(self):
        self.deadline = time.monotonic() + BUDGET["cleanup_total"]
        if self.pending or self.ledger["uncertain"]:
            self.record_uncertain_inventory()
            raise Error("interrupted/unconfirmed operation; retain ledger and resources for reconciliation")
        if self.baseline is None:
            # No mutation was ever attempted.
            require(not self.ledger["intents"], "unrecorded Docker mutation")
            return
        self.owned_snapshot()
        # Save all required synthetic evidence before any removal.
        self.ledger["evidence_saved_before_cleanup"] = True
        self.save()
        for kind in ("container", "network", "volume", "image"):
            for k, record in sorted(list(self.active.items())):
                if k[0] == kind:
                    self.remove_owned(record)
        after = self.inventory()
        for kind in after:
            require(not self.candidates(kind, after), "trial identity remains after cleanup")
            require(self.baseline[kind] <= after[kind], "a pre-existing foreign resource disappeared")
        require(all(r["cleanup"].startswith("ABSENT") for r in self.ledger["resources"]), "ledger contains unverified resources")
        for tag, image in self.ledger["shared_images"].items():
            require(self.inspect("image", tag).get("Id") == image["id"], "shared base image no longer present")
        assert_free_ports(PORTS)
        self.ledger["ports_released"] = list(PORTS)
        self.ledger["foreign_resources_untouched"] = True
        self.ledger["foreign_after"] = {k: {"count": len(self.baseline[k]), "identity_list_sha256": hashlib.sha256(json.dumps(sorted(self.baseline[k] & after[k])).encode()).hexdigest()} for k in after}
        self.ledger["cleanup"] = "CONFIRMED"
        self.save()

    def restore_checkout(self):
        if self.overlay is not None:
            require(BASE.read_bytes() == self.overlay, "unexpected Compose file change; refusing checkout overwrite")
            BASE.write_bytes(self.original)
        if self.own_env is not None:
            require(ENV.is_file() and not ENV.is_symlink() and (ENV.stat().st_ino, hashlib.sha256(ENV.read_bytes()).digest()) == self.own_env, "generated config identity changed; refusing deletion")
            ENV.unlink()

    def run(self):
        error = None
        try:
            self.workload()
        except BaseException as exc:
            error = exc if isinstance(exc, Error) else Error("unexpected lifecycle trial failure (details suppressed)")
            self.ledger["result"] = "FAIL"
            self.ledger["workload_error"] = str(error)
            self.save()
        try:
            self.cleanup()
        except BaseException as exc:
            self.ledger["cleanup"] = "BLOCKED"
            self.ledger["cleanup_error"] = str(exc) if isinstance(exc, Error) else "unexpected cleanup failure (details suppressed)"
            error = error or Error("cleanup is not confirmed")
        finally:
            self.ledger["residual"] = [r for r in self.ledger["resources"] if r["cleanup"] == "PRESENT"]
            # For interruption during creation, unresolved expected names remain
            # in the pre-request intent even when the daemon response was lost.
            try:
                self.restore_checkout()
                self.ledger["checkout_restore"] = "CONFIRMED"
            except BaseException:
                self.ledger["checkout_restore"] = "BLOCKED"
                self.ledger["result"] = "FAIL"
                error = error or Error("generated configuration/metadata restoration failed")
            self.save()
            print("M1_ORDINARY_LEDGER:" + json.dumps(self.ledger, sort_keys=True, separators=(",", ":")), flush=True)
        if error:
            raise error
        require(self.ledger["cleanup"] == "CONFIRMED", "cleanup not confirmed")
        print(f"M1_ORDINARY_RUNTIME_PASS:{self.ledger['source_commit']}:{self.run_id}", flush=True)


def verify_backup(evidence, run):
    require(isinstance(evidence, dict) and evidence.get("profile") == "SYNTHETIC_DB_ONLY_NO_OWNER_ACL_NOT_PAIRED" and HEX.fullmatch(evidence.get("source_container_id", "")) and evidence.get("target_data_directory") == "/tmp/stdu-m1-" + run + "/data" and evidence.get("target_socket_directory") == "/tmp/stdu-m1-" + run + "/socket" and evidence.get("target_port") == 25432 and evidence.get("target_shutdown") == "CONFIRMED" and evidence.get("source_clients_quiescent") is True and evidence.get("target_fk_rejects_orphan") is True and re.fullmatch(r"[1-9][0-9]*", evidence.get("target_postmaster_pid", "")) and re.fullmatch(r"[1-9][0-9]*", evidence.get("source_postmaster_pid", "")) and evidence["target_postmaster_pid"] != evidence["source_postmaster_pid"] and evidence.get("source_locale") == evidence.get("target_locale") and evidence.get("source_locale", {}).get("provider") == "c" and evidence.get("timing_scope") == "MONOTONIC_WALL_MS_INCLUDING_DOCKER_EXEC_EXCLUDING_SETUP_AND_VERIFICATION", "logical backup scope or target shutdown evidence missing")
    require(re.fullmatch(r"[0-9]{10,30}", evidence.get("source_system_id", "")) and re.fullmatch(r"[0-9]{10,30}", evidence.get("target_system_id", "")) and evidence["source_system_id"] != evidence["target_system_id"] and evidence.get("source_data_directory", "").startswith("/var/lib/postgresql/"), "independent logical restore PostgreSQL identity missing")
    require(type(evidence.get("capture_ms")) is int and 0 < evidence["capture_ms"] <= 130000 and type(evidence.get("restore_ms")) is int and 0 < evidence["restore_ms"] <= 130000 and type(evidence.get("archive_bytes")) is int and 0 < evidence["archive_bytes"] <= 64 * 1024 * 1024 and HEX.fullmatch(evidence.get("archive_sha", "")), "separate bounded backup/restore timing or archive evidence missing")
    facts = evidence.get("source_before")
    require(isinstance(facts, dict) and facts == evidence.get("target_after") == evidence.get("source_after") and facts.get("witness") == run and facts.get("related_witness_count") == 2 and 20 <= facts.get("tables", 0) <= 150 and 3 <= facts.get("rows", 0) <= 100000 and HEX.fullmatch(facts.get("row_manifest_sha", "")) and facts.get("schema", {}).get("objects", 0) > facts["tables"] and facts["schema"].get("foreign_keys", 0) > 0 and HEX.fullmatch(facts["schema"].get("sha", "")), "logical restore data/schema/source parity evidence missing")


def verify_container_lineage(ledger):
    """One final exact absence per service, and paired, scoped recreation receipts."""
    intents = ledger["intents"]
    project = ledger["project"]
    records = ledger["resources"]
    containers = [r for r in records if r["kind"] == "container"]
    by_id = {r["id"]: r for r in containers}
    require(len(by_id) == len(containers), "duplicate container lineage identity")
    for service in SERVICES:
        group = [r for r in containers if r.get("service") == service]
        final = [r for r in group if r["cleanup"] == "ABSENT"]
        require(1 <= len(group) <= 2 and len(final) == 1, "missing or ambiguous final container cleanup")
        if service in BUILT:
            images = [r for r in records if r["kind"] == "image" and r["name"] == f"{project}-{service}:latest"]
            require(len(images) == 1, "missing exact built image for container lineage")
            expected_image = images[0]["id"]
        else:
            expected_image = ledger["shared_images"][SHARED[service]]["id"]
        expected_mounts = [] if service not in MOUNTS else [[project + "_" + MOUNTS[service][0], MOUNTS[service][1]]]
        for r in group:
            require(r["name"] == f"{project}-{service}-1" and r["labels"].get("com.docker.compose.service") == service
                    and r.get("image_id") == expected_image and r.get("mounts") == expected_mounts, "container lineage/service/image/mount mismatch")
            phase = r["creation_intent"]
            origin = 0 if service in DEPENDENCIES else 1
            successor_phase = 1 if service in DEPENDENCIES else 10
            if "replaces" in r:
                old = by_id.get(r["replaces"])
                require(phase == successor_phase and old and old.get("creation_intent") == origin
                        and old.get("cleanup") == "ABSENT_COMPOSE_RECREATE" and old.get("replaced_by") == r["id"]
                        and old.get("replacement_intent") == phase and same_container_lineage(old, r)
                        and intents[phase]["prior_owned"].count(prior_identity(old)) == 1
                        and timestamp(r["creation"]) >= timestamp(intents[phase]["at"]) - dt.timedelta(seconds=2)
                        and timestamp(old["verified_absent_at"]) >= timestamp(intents[phase]["at"]),
                        "container recreation lineage is missing or not scoped to its exact intent")
            else:
                require(phase == origin, "container created outside its authorized phase")
            if r["cleanup"] == "ABSENT_COMPOSE_RECREATE":
                successor = by_id.get(r.get("replaced_by"))
                require(successor and successor.get("replaces") == r["id"] and successor.get("cleanup") == "ABSENT", "historical container absence has no confirmed successor")
            else:
                require("replaced_by" not in r and "replacement_intent" not in r, "final container contains a spurious recreation receipt")
    require(all(r["kind"] == "container" or (r["creation_intent"] in (0, 1) and r["cleanup"] == "ABSENT" and not any(k in r for k in ("replaces", "replaced_by", "replacement_intent"))) for r in records), "non-container resource recreation is forbidden")


def verify_ledgers(directory, commit):
    require(SHA.fullmatch(commit), "invalid expected commit")
    paths = sorted(directory.glob("*/ledger.json"))
    require(len(paths) == 3 and all(not p.is_symlink() and not p.parent.is_symlink() for p in paths), "exactly three independent ledgers required")
    ledgers = [json.loads(p.read_bytes(), object_pairs_hook=unique_json_object) for p in paths]
    require(len({l['run'] for l in ledgers}) == 3 and {l['trial'] for l in ledgers} == {1, 2, 3}, "three distinct run IDs required")
    require(len({l['docker']['daemon_id'] for l in ledgers}) == 1, "daemon differs between trials")
    seen_ids = set()
    seen_pg_system_ids = set()
    for p, l in zip(paths, ledgers):
        require(re.fullmatch(r"[0-9a-f]{32}", l["run"]) and p.parent.name == l["run"] and l["project"] == "stdu-m1-" + l["run"] and l["source_commit"] == commit and l["task"] == TASK and l["result"] == "PASS_REAL_ORDINARY_LIFECYCLE" and l["cleanup"] == "CONFIRMED" and l["observations"] == STAGES and not l["residual"] and not l["uncertain"] and l["foreign_resources_untouched"] is True and l.get("ports_released") == list(PORTS) and l.get("checkout_restore") == "CONFIRMED" and l["evidence_saved_before_cleanup"] is True and all(i["outcome"] == "CONFIRMED" for i in l["intents"]), "ordinary lifecycle result/cleanup ledger mismatch")
        require(l.get("operator_target") == {"actual_commands_refused": ["role", "deploy"], "same_cluster_other_db": True, "both_snapshots_unchanged": True, "no_secret_output": True, "approved_role": True, "approved_deploy": True, "repeat_noop": True, "stale_receipt_stop_refused": True, "resources_unchanged": True, "original_receipt_restored": True}, "ordinary verified database target/repeat proof missing")
        verify_doctor_receipts(l.get("compose_doctor"))
        verify_backup(l.get("logical_backup"), l["run"])
        pg_system_ids = {l["logical_backup"]["source_system_id"], l["logical_backup"]["target_system_id"]}
        require(not seen_pg_system_ids.intersection(pg_system_ids), "PostgreSQL system identity reused across independent trials")
        seen_pg_system_ids.update(pg_system_ids)
        resources = l["resources"]
        require({r["name"] for r in resources if r["kind"] == "volume"} == {l["project"] + "_" + v for v in VOLUMES} and {r["service"] for r in resources if r["kind"] == "container"} == SERVICES and len([r for r in resources if r["kind"] == "network"]) == 1 and {r["name"] for r in resources if r["kind"] == "image"} == {f"{l['project']}-{x}:latest" for x in BUILT} and set(l["shared_images"]) == set(SHARED.values()), "incomplete resource identity/cleanup evidence")
        require(l["authorization"] == AUTHORIZATION and l["foreign_before"] == l["foreign_after"] and l["docker"]["context"] == "default" and l["docker"]["endpoint"] == "unix:///var/run/docker.sock", "scope/daemon/foreign identity mismatch")
        expected_intents = ["infra:up", "compose:up", "stop:postgres", "start:postgres", "stop:redis", "start:redis", "compose:stop", "backup-source:start", "backup:independent-pgdata", "backup-source:stop", "compose:up:restart"]
        require([i["operation"] for i in l["intents"]] == expected_intents and [i["creation"] for i in l["intents"]] == [True, True, False, False, False, False, False, False, False, False, False], "ordinary mutation sequence or creation scope mismatch")
        require(all(i.get("replacement_services") == sorted(REPLACEMENT_OPERATIONS.get(i["operation"], ())) for i in l["intents"]), "ordinary replacement authorization mismatch")
        ids = []
        for r in resources:
            require(r["labels"].get("stdu.task.id") == TASK and r["labels"].get("stdu.run.id") == l["run"] and r["cleanup"] in {"ABSENT", "ABSENT_COMPOSE_RECREATE"} and r.get("confirmed_at") and r.get("verified_absent_at") and r.get("creation_intent") in (0, 1, 10), "resource evidence not bound to exact trial and cleanup")
            timestamp(r["confirmed_at"])
            timestamp(r["verified_absent_at"])
            if r["kind"] == "volume":
                require(r["retention"] == "DISPOSABLE_LAB" and r["authorization"] == AUTHORIZATION and r["driver"] == "local" and r["cleanup"] == "ABSENT", "volume classification/cleanup evidence mismatch")
                timestamp(r["creation"])
            elif r["kind"] == "image":
                require(ID.fullmatch(r["id"]) and r["tags"] == [r["name"]] and r["cleanup"] == "ABSENT", "owned image identity/cleanup evidence mismatch")
                ids.append(r["id"])
            else:
                require(HEX.fullmatch(r["id"]) and r["labels"].get("com.docker.compose.project") == l["project"], "container/network identity evidence mismatch")
                timestamp(r["creation"])
                ids.append(r["id"])
        verify_container_lineage(l)
        require(any(r["kind"] == "container" and r.get("service") == "postgres" and r.get("id") == l["logical_backup"]["source_container_id"] and r["cleanup"] == "ABSENT" for r in resources), "logical backup source container not bound to exact active trial identity")
        require(len(ids) == len(set(ids)) and not seen_ids.intersection(ids) and len([r for r in resources if r["kind"] == "volume"]) == 3, "duplicate or cross-trial reused resource identities")
        seen_ids.update(ids)
        for image in l["shared_images"].values():
            require(ID.fullmatch(image["id"]) and image["digests"] and image["retention"] == "SHARED_PRESERVE", "shared image preservation evidence missing")
    print("M1_ORDINARY_LEDGER_VERIFIED:" + commit, flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--directory", required=True, type=Path)
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--commit", required=True)
    args = parser.parse_args()
    if args.verify:
        verify_ledgers(args.directory, args.commit)
        return
    hosted_guard(os.environ, platform.system(), ROOT)
    env = child_env()
    require(args.commit == os.environ["GITHUB_SHA"] == command(["git", "rev-parse", "HEAD"], env), "wrong source revision")
    require(not command(["git", "status", "--porcelain", "--untracked-files=all"], env), "ordinary lifecycle requires a clean checkout")
    require(args.directory.is_dir() and not args.directory.is_symlink() and args.directory.resolve().parent == Path(os.environ["RUNNER_TEMP"]).resolve() and not any(args.directory.iterdir()), "requires a new private runner evidence directory")
    original = BASE.read_bytes()
    def interrupted(signum, _frame):
        raise Interrupted(f"trial interrupted by signal {signum}")
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    for n in (1, 2, 3):
        Trial(args.directory, args.commit, n, original).run()
    verify_ledgers(args.directory, args.commit)


if __name__ == "__main__":
    try:
        main()
    except Error as exc:
        print(f"M1_ORDINARY_BLOCKED: {exc}", file=sys.stderr)
        sys.exit(1)
