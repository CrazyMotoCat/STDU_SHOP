"""Run genuine isolated PDF-TEXT-1 component evidence on disposable Docker only."""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROFILE = HERE.parent
ROOT = PROFILE.parents[1]
TASK = "M4.6"
RUN_LABEL = "com.stdu.run"
TASK_LABEL = "com.stdu.task"
ID = re.compile(r"[a-f0-9]{64}")
IMAGE_ID = re.compile(r"sha256:[a-f0-9]{64}")
MB = 1024 * 1024
DB = "/var/lib/clamav"
_CLIENT_ENV = None
_DOCKER_BIN = None
ENV = {
    "NODE_ENV": "test",
    "APP_ENV": "development",
    "M46_PDF_EVALUATION": "PDF-TEXT-1",
    "TZ": "UTC",
}
SCOPE = [
    "infra/isolated-clam",
    "services/m46-pdf-profile",
    "services/catalog-document-scanner/requirements-linux-py312-x86_64.txt",
    "services/catalog-document-scanner/catalog_document_scanner/__init__.py",
    "services/catalog-document-scanner/catalog_document_scanner/common.py",
    "services/catalog-document-scanner/catalog_document_scanner/sandbox.py",
]
UPDATE = """
set -eu
test -n "$M46_RUN_ID"
test ! -e /var/lib/clamav/.m46-update-at
test ! -e /var/lib/clamav/.m46-update-ok
date +%s >/var/lib/clamav/.m46-update-at
printf '%s\n' updating >/var/lib/clamav/.m46-update-ok
chown clamav:clamav /var/lib/clamav
freshclam --config-file=/etc/clamav/freshclam.conf --foreground --stdout
test -s /var/lib/clamav/main.cvd || test -s /var/lib/clamav/main.cld
test -s /var/lib/clamav/daily.cvd || test -s /var/lib/clamav/daily.cld
test -s /var/lib/clamav/bytecode.cvd || test -s /var/lib/clamav/bytecode.cld
date +%s >/var/lib/clamav/.m46-update-ok
"""


class Refusal(RuntimeError):
    pass


def require(ok, reason):
    if not ok:
        raise Refusal(reason)


def call(argv, *, timeout=15, env=None):
    result = subprocess.run(
        argv, cwd=ROOT, check=False, capture_output=True, timeout=timeout, env=env
    )
    require(result.returncode == 0, f"{argv[0]} {argv[1]} exited {result.returncode}")
    return result.stdout


def docker(*args, timeout=15):
    return (
        call([_DOCKER_BIN or "docker", *args], timeout=timeout, env=_CLIENT_ENV)
        .decode("utf-8")
        .strip()
    )


def inspect(kind, value):
    values = json.loads(docker(kind, "inspect", value))
    require(type(values) is list and len(values) == 1, "unexpected inspect shape")
    return values[0]


def endpoint():
    context = docker("context", "show")
    env = _CLIENT_ENV if _CLIENT_ENV is not None else os.environ
    host = env.get("DOCKER_HOST")
    if env.get("DOCKER_CONTEXT") or not host:
        host = docker(
            "context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"
        )
    require(
        host.startswith("unix:///") and "@" not in host,
        "local Unix Docker daemon required",
    )
    info = json.loads(docker("info", "--format", "{{json .}}"))
    require(
        info.get("ID")
        and info.get("OSType") == "linux"
        and info.get("CgroupVersion") == "2"
        and info.get("Architecture") in ("x86_64", "amd64"),
        "linux amd64 cgroup v2 Docker host required",
    )
    return [context, host, info["ID"]]


def clean_client(scratch, target):
    """No client-injected proxy variables, registry auth, build args or contexts."""
    config = scratch / "docker-client"
    home = scratch / "docker-home"
    config.mkdir(mode=0o700)
    home.mkdir(mode=0o700)
    path = config / "config.json"
    with path.open("x", encoding="utf-8") as f:
        f.write("{}\n")
    path.chmod(0o600)
    docker_dir = str(Path(_DOCKER_BIN).parent)
    return {
        "PATH": docker_dir + ":/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": str(home),
        "DOCKER_CONFIG": str(config),
        "DOCKER_HOST": target[1],
        "LANG": "C.UTF-8",
        "TZ": "UTC",
    }


def env_map(entries):
    require(type(entries) is list, "container environment missing")
    result = {}
    blocked = re.compile(
        r"(?:^|_)(?:PROXY|PASSWORD|PASSWD|TOKEN|SECRET|CREDENTIALS?|AUTH|AUTHORIZATION|COOKIE|DSN|JWT|DATABASE_URL|REDIS_URL|SESSION_KEY|ACCESS_KEY|API_KEY|PRIVATE_KEY)(?:_|$)",
        re.IGNORECASE,
    )
    for entry in entries:
        require(type(entry) is str and "=" in entry, "invalid container environment")
        key, value = entry.split("=", 1)
        require(
            re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key)
            and key not in result
            and not blocked.search(key)
            and "\0" not in value
            and not re.search(r"://[^/@\s]+@", value),
            "unexpected proxy/credential/duplicate environment",
        )
        result[key] = value
    return result


def validate_runtime_env(inherited, overrides, actual):
    expected = env_map(inherited)
    explicit = env_map([f"{k}={v}" for k, v in overrides.items()])
    require(
        not any(k.startswith("M46_") for k in expected), "unexpected baked profile flag"
    )
    expected.update(explicit)
    require(env_map(actual) == expected, "unexpected container environment")


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate evidence key")
        result[key] = value
    return result


def decode_output(raw):
    require(0 < len(raw.encode("utf-8")) <= 65536, "evidence output limit")
    obj = json.loads(raw, object_pairs_hook=unique)
    require(
        type(obj) is dict and obj.get("authority") == "NONE",
        "component authority mismatch",
    )
    return obj


def labels(obj, kind):
    return obj.get("Labels") if kind == "network" else obj["Config"].get("Labels")


def validate_positive(result):
    # Independent host-side regeneration: untrusted log counters alone are not proof.
    sys.path.insert(0, str(PROFILE / "tests"))
    from fixture import file, objects

    def sample(page, idx):
        return (
            f"BT /F1 12 Tf 32 700 Td (SKU | QUANTITY | UNIT) Tj 0 -18 Td "
            f"(MX{page + 17}-{idx} | {page + idx + 1}.125 | pcs) Tj ET\n"
        ).encode("ascii")

    def sha(data):
        return hashlib.sha256(data).hexdigest()

    require(
        set(result)
        == {
            "authority",
            "result",
            "before",
            "after",
            "documents",
            "separate_av_component_control",
            "profile_refusals",
        }
        and result["result"] == "REAL_ISOLATED_COMPONENT_ONLY"
        and result["separate_av_component_control"] == "DETECTION"
        and result["profile_refusals"] == 3,
        "missing real component observations",
    )
    b, a = result["before"], result["after"]
    require(
        set(b) == set(a) == {"instance", "ms"}
        and b["instance"] == a["instance"]
        and re.fullmatch(
            r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:[0-9]{1,10}:[0-9]{1,20}",
            b["instance"],
        )
        and type(b["ms"]) is type(a["ms"]) is int
        and b["ms"] < a["ms"]
        and 0 <= time.time() * 1000 - a["ms"] <= 15000
        and a["ms"] - b["ms"] <= 510000
        and type(result["documents"]) is list
        and len(result["documents"]) == 2,
        "resource continuity missing",
    )
    previous = b["ms"]
    first_fp = None
    for doc, (pages, streams) in zip(
        result["documents"], ((2, 1), (16, 2)), strict=True
    ):
        objs, wanted = objects(pages=pages, streams=streams, text=sample)
        source = file(objs)
        require(
            set(doc)
            == {
                "profile",
                "environment",
                "original_size",
                "original_sha256",
                "pages",
                "original_reply",
                "streams",
                "engine",
                "db_version",
                "db_date",
                "fingerprint",
                "instance",
                "probe_before_ms",
                "probe_after_ms",
            },
            "unexpected observation shape",
        )
        require(
            doc["profile"] == "PDF-TEXT-1"
            and doc["environment"] == "ISOLATED_SIDECAR"
            and doc["instance"] == b["instance"]
            and type(doc["original_size"]) is int
            and doc["original_size"] == len(source)
            and doc["original_sha256"] == sha(source)
            and doc["original_reply"] == "NO_DETECTION"
            and type(doc["pages"]) is int
            and doc["pages"] == pages
            and type(doc["streams"]) is list
            and len(doc["streams"]) == len(wanted)
            and type(doc["probe_before_ms"]) is type(doc["probe_after_ms"]) is int
            and previous <= doc["probe_before_ms"] < doc["probe_after_ms"] <= a["ms"]
            and doc["engine"] == "ClamAV 1.4.7"
            and re.fullmatch(r"[1-9][0-9]{0,9}", doc["db_version"]),
            "incomplete PDF component observation",
        )
        date = doc["db_date"]
        stamp = (
            datetime.strptime(date, "%Y-%m-%dT%H:%M:%S.000Z")
            .replace(tzinfo=UTC)
            .timestamp()
        )
        require(
            0 <= time.time() - stamp <= 86400
            and doc["fingerprint"]
            == sha(
                json.dumps(
                    [doc["engine"], doc["db_version"], date], separators=(",", ":")
                ).encode("ascii")
            ),
            "signature freshness/fingerprint mismatch",
        )
        if first_fp is not None:
            require(doc["fingerprint"] == first_fp, "signature epoch changed")
        first_fp = doc["fingerprint"]
        previous = doc["probe_after_ms"]
        for item, (obj, page, raw, decoded) in zip(doc["streams"], wanted, strict=True):
            require(
                set(item)
                == {
                    "object_id",
                    "page",
                    "raw_offset",
                    "raw_size",
                    "raw_sha256",
                    "decoded_size",
                    "decoded_sha256",
                    "scanner_reply",
                },
                "unexpected member shape",
            )
            offset = item["raw_offset"]
            require(
                all(
                    type(item[x]) is int
                    for x in ("object_id", "page", "raw_size", "decoded_size")
                )
                and type(offset) is int
                and offset >= 0
                and source[offset : offset + len(raw)] == raw
                and (
                    item["object_id"],
                    item["page"],
                    item["raw_size"],
                    item["raw_sha256"],
                    item["decoded_size"],
                    item["decoded_sha256"],
                    item["scanner_reply"],
                )
                == (
                    obj,
                    page,
                    len(raw),
                    sha(raw),
                    len(decoded),
                    sha(decoded),
                    "NO_DETECTION",
                ),
                "missing or altered member observation",
            )


def validate_negative(result):
    # Three distinct suites must execute in the pinned networkless evaluator.
    # Host orchestration uses only stdlib and cannot substitute its interpreter.
    must_keys = {
        "authority": "NONE",
        "result": "NETWORKLESS_NEGATIVE_ONLY",
        "python_version": "3.12.16",
        "pikepdf_version": "10.19.0",
        "libqpdf_version": "12.4.4",
        "networkless_refusal": True,
        "structural_refusals": 2,
    }
    minimums = {"functional_tests": 22, "verifier_tests": 10, "host_policy_tests": 9}
    require(
        type(result) is dict
        and set(result) == set(must_keys) | set(minimums)
        and all(
            type(result[k]) is type(v) and result[k] == v for k, v in must_keys.items()
        )
        and all(type(result[k]) is int and result[k] >= n for k, n in minimums.items()),
        "pinned negative test evidence absent",
    )


class Trial:
    def __init__(self):
        global _DOCKER_BIN, _CLIENT_ENV
        require(
            (
                os.getenv("GITHUB_ACTIONS") == "true"
                and os.getenv("RUNNER_ENVIRONMENT") == "github-hosted"
            )
            or os.getenv("M46_DISPOSABLE_VM") == "isolated-synthetic-only",
            "requires explicitly disposable Linux Docker host",
        )
        _DOCKER_BIN = shutil.which("docker")
        require(_DOCKER_BIN is not None, "Docker executable unavailable")
        _DOCKER_BIN = str(Path(_DOCKER_BIN).resolve())
        self.target = endpoint()
        self.id = uuid.uuid4().hex
        self.prefix = "stdu-m46-pdf-" + self.id
        self.scratch = Path(
            tempfile.mkdtemp(prefix=self.prefix + "-", dir=os.getenv("RUNNER_TEMP"))
        )
        self.sig = self.scratch / "signatures"
        self.sig.mkdir(mode=0o755)
        self.context = self.scratch / "build"
        self.context.mkdir()
        self.path = self.scratch / "ledger.json"
        self.records = []
        self.ledger = {
            "run": self.id,
            "task": TASK,
            "context": self.target[0],
            "endpoint": self.target[1],
            "daemon": self.target[2],
            "scope": "GENERATED_ONLY_NO_DB_OR_AUTHORITY",
            "resources": self.records,
            "cleanup": "NOT_VERIFIED",
            "retained": "base images, build cache, owned signature-only bind and ledger",
        }
        self.save()
        _CLIENT_ENV = clean_client(self.scratch, self.target)
        self.client_target = endpoint()
        require(
            self.client_target[1:] == self.target[1:], "clean client daemon mismatch"
        )
        self.ledger["clean_client_context"] = self.client_target[0]
        self.save()

    def save(self):
        temp = self.path.with_suffix(".tmp")
        with temp.open("w", encoding="utf-8") as f:
            json.dump(self.ledger, f, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(temp, self.path)

    def verify_target(self):
        require(endpoint() == self.client_target, "Docker context or daemon changed")

    def label_args(self):
        return ["--label", f"{RUN_LABEL}={self.id}", "--label", f"{TASK_LABEL}={TASK}"]

    def ids(self, kind, identity=None):
        args = [kind, "ls", "--no-trunc", "--format", "{{.ID}}"]
        if kind in ("container", "image"):
            args += ["--all"]
        if identity:
            args += [
                "--filter",
                ("reference=" if kind == "image" else "id=") + identity,
            ]
        return set(docker(*args).splitlines())

    def by_name(self, kind, name):
        if kind == "image":
            return self.ids(kind, name)
        args = [
            kind,
            "ls",
            "--no-trunc",
            "--format",
            "{{.ID}}\t{{.Names}}" if kind == "container" else "{{.ID}}\t{{.Name}}",
        ]
        if kind == "container":
            args += ["--all"]
        fields = [line.split("\t") for line in docker(*args).splitlines()]
        require(all(len(x) == 2 for x in fields), "unexpected Docker list shape")
        return {ident for ident, actual in fields if actual == name}

    def own(self, record, obj):
        kind = record["kind"]
        item_id = obj["Id"]
        require(
            (IMAGE_ID if kind == "image" else ID).fullmatch(item_id),
            "unexpected Docker identity",
        )
        require(
            labels(obj, kind)
            and labels(obj, kind).get(RUN_LABEL) == self.id
            and labels(obj, kind).get(TASK_LABEL) == TASK,
            "unowned resource",
        )
        if kind == "container":
            require(
                obj["Name"] == "/" + record["name"] and obj["Image"] == record["image"],
                "container identity changed",
            )
        elif kind == "network":
            require(obj["Name"] == record["name"], "network identity changed")
        else:
            require(
                set(obj.get("RepoTags") or []) == {record["name"]},
                "unexpected image aliases",
            )
        require(record.get("id", item_id) == item_id, "resource ID changed")

    def intent(self, kind, name, **extra):
        self.verify_target()
        require(not self.by_name(kind, name), "resource identity collision")
        record = {"kind": kind, "name": name, **extra}
        self.records.append(record)
        self.save()
        return record

    def confirm(self, record):
        record["request_returned"] = True
        self.save()
        found = self.by_name(record["kind"], record["name"])
        require(len(found) == 1, "creation identity missing/ambiguous")
        obj = inspect(record["kind"], next(iter(found)))
        self.own(record, obj)
        record["id"] = obj["Id"]
        self.save()
        return obj

    def build(self, role, dockerfile, base=None):
        tag = self.prefix + "-" + role + ":trial"
        record = self.intent("image", tag)
        args = [
            "build",
            "--platform",
            "linux/amd64",
            *self.label_args(),
            "-t",
            tag,
            "-f",
            str(self.context / dockerfile),
        ]
        if base:
            require(
                inspect("image", base["name"])["Id"] == base["id"], "base image changed"
            )
            args += ["--build-arg", "PDF_BASE=" + base["name"]]
        docker(*args, str(self.context), timeout=720)
        self.confirm(record)
        return record

    def network(self, role, internal):
        name = self.prefix + "-" + role
        record = self.intent("network", name)
        docker(
            "network",
            "create",
            "--driver",
            "bridge",
            *self.label_args(),
            *(["--internal"] if internal else []),
            name,
        )
        obj = self.confirm(record)
        require(
            obj["Internal"] is internal
            and obj["Driver"] == "bridge"
            and not obj["Containers"],
            "network isolation mismatch",
        )
        return record

    def container(
        self,
        role,
        image,
        network,
        memory,
        cpus,
        pids,
        scratch,
        *,
        priv=False,
        mount=None,
        environment=None,
        entry=None,
        command=(),
        reserve=None,
    ):
        name = self.prefix + "-" + role
        evaluated = role in ("positive", "negative")
        ipc = "none" if evaluated else "private"
        pinned = inspect("image", image["id"])
        self.own(image, pinned)
        inherited = pinned["Config"]["Env"]
        # Validate image env before creating anything; Docker must not inject more.
        env_map(inherited)
        record = self.intent("container", name, image=image["id"])
        args = [
            "container",
            "create",
            "--name",
            name,
            *self.label_args(),
            "--platform",
            "linux/amd64",
            "--network",
            network,
            "--read-only",
            "--security-opt",
            "no-new-privileges:true",
            "--cgroupns",
            "private",
            "--ipc",
            ipc,
            "--memory",
            str(memory * MB),
            "--cpus",
            str(cpus),
            "--pids-limit",
            str(pids),
            "--tmpfs",
            f"/tmp:rw,noexec,nosuid,nodev,size={scratch * MB},mode=1777",
            "--restart",
            "no",
        ]
        if role in ("positive", "negative"):
            args += ["--memory-swap", str(memory * MB)]
        if not priv:
            args += ["--cap-drop", "ALL"]
        else:
            args += ["--user", "0:0"]
        if reserve:
            args += ["--memory-reservation", str(reserve * MB)]
        if mount:
            args += [
                "--mount",
                f"type=bind,src={self.sig},dst={DB}"
                + (",readonly" if mount == "ro" else ""),
            ]
        for k, v in (environment or {}).items():
            args += ["--env", f"{k}={v}"]
        if entry:
            args += ["--entrypoint", entry]
        docker(*args, image["id"], *command)
        obj = self.confirm(record)
        h = obj["HostConfig"]
        require(
            h["NetworkMode"] == network
            and h["ReadonlyRootfs"] is True
            and h["Privileged"] is False
            and h["CgroupnsMode"] == "private"
            and h["IpcMode"] == ipc
            and h["Memory"] == memory * MB
            and h["NanoCpus"] == int(cpus * 1e9)
            and h["PidsLimit"] == pids
            and not h.get("PortBindings")
            and not h.get("PublishAllPorts")
            and not h.get("Devices")
            and h["RestartPolicy"]["Name"] == "no"
            and any(
                x in h["SecurityOpt"]
                for x in ("no-new-privileges:true", "no-new-privileges")
            )
            and (priv or "ALL" in (h.get("CapDrop") or []))
            and not h.get("CapAdd")
            and set(h.get("Tmpfs") or {}) == {"/tmp"},
            "container wall/resource/privilege configuration mismatch",
        )
        require(
            set(h["Tmpfs"]["/tmp"].split(","))
            == {"rw", "noexec", "nosuid", "nodev", f"size={scratch * MB}", "mode=1777"},
            "scratch ceiling mismatch",
        )
        volumes = [m.get("Name") for m in obj["Mounts"] if m["Type"] == "volume"]
        if volumes:
            record["unexpected_volumes"] = volumes
            self.save()
        require(
            not any(m["Type"] not in ("tmpfs", "bind") for m in obj["Mounts"]),
            "unexpected implicit volume",
        )
        binds = [m for m in obj["Mounts"] if m["Type"] == "bind"]
        require(
            (not mount and not binds)
            or (
                mount
                and len(binds) == 1
                and binds[0]["Source"] == str(self.sig)
                and binds[0]["Destination"] == DB
                and binds[0]["RW"] is (mount == "rw")
            ),
            "private mount mismatch",
        )
        validate_runtime_env(inherited, environment or {}, obj["Config"]["Env"])
        if role in ("positive", "negative"):
            require(
                obj["Config"]["User"] == "65532:65532"
                and not binds
                and h["MemorySwap"] == memory * MB,
                "evaluator identity/mount mismatch",
            )
        return record

    def start(self, record):
        self.verify_target()
        self.own(record, inspect("container", record["id"]))
        docker("container", "start", record["id"])

    def finish(self, record, timeout):
        require(
            docker("container", "wait", record["id"], timeout=timeout) == "0",
            "container trial failed: " + record["name"],
        )
        obj = inspect("container", record["id"])
        self.own(record, obj)
        require(
            obj["State"]["ExitCode"] == 0 and not obj["State"]["OOMKilled"],
            "container failed/OOM",
        )
        record["exit"] = 0
        self.save()

    def scan_network(self, network, scanner):
        self.verify_target()
        net = inspect("network", network["id"])
        self.own(network, net)
        require(
            net["Internal"] is True and set(net["Containers"]) == {scanner["id"]},
            "scanner network has unexpected participants",
        )
        obj = inspect("container", scanner["id"])
        self.own(scanner, obj)
        require(
            set(obj["NetworkSettings"]["Networks"]) == {network["name"]}
            and obj["NetworkSettings"]["Networks"][network["name"]]["NetworkID"]
            == network["id"],
            "scanner attached to unexpected network",
        )

    def ready(self, scanner):
        # Exercise the actual agent's resource endpoint, not a crafted response.
        deadline = time.monotonic() + 300
        while time.monotonic() < deadline:
            self.verify_target()
            obj = inspect("container", scanner["id"])
            self.own(scanner, obj)
            require(
                obj["State"]["Running"] and not obj["State"]["OOMKilled"],
                "scanner exited",
            )
            try:
                docker(
                    "exec",
                    scanner["id"],
                    "wget",
                    "-qO",
                    "/dev/null",
                    "http://127.0.0.1:3311/ready",
                    timeout=5,
                )
                docker(
                    "exec",
                    scanner["id"],
                    "clamdscan",
                    "--ping=1",
                    "--no-summary",
                    timeout=5,
                )
                return
            except (Refusal, subprocess.TimeoutExpired):
                time.sleep(2)
        raise Refusal("genuine scanner resource probe unavailable")

    def source(self):
        require(
            not call(["git", "status", "--porcelain", "--", *SCOPE]).strip(),
            "scoped source must be clean",
        )
        sha = call(["git", "rev-parse", "HEAD"]).decode().strip()
        require(re.fullmatch(r"[a-f0-9]{40}", sha), "invalid source commit")
        self.ledger["source_commit"] = sha
        self.save()
        archive = call(["git", "archive", sha, *SCOPE], timeout=30)
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(self.context, filter="data")

    def test(self):
        self.source()
        scanner_image = self.build("clam", "infra/isolated-clam/Dockerfile")
        base = self.build("profile", "services/m46-pdf-profile/Dockerfile")
        image = self.build(
            "evidence", "services/m46-pdf-profile/hosted/Dockerfile", base
        )
        scan_net = self.network("scan", True)
        egress = self.network("signatures", False)
        require(not any(self.sig.iterdir()), "signatures directory not empty")
        sig = self.container(
            "signatures",
            scanner_image,
            egress["name"],
            4096,
            1,
            64,
            128,
            priv=True,
            mount="rw",
            environment={"M46_RUN_ID": self.id},
            entry="/bin/sh",
            command=("-ec", UPDATE),
        )
        scanner = self.container(
            "scanner",
            scanner_image,
            scan_net["name"],
            6144,
            1,
            128,
            512,
            mount="ro",
            environment={"TZ": "UTC"},
            reserve=4096,
        )
        marker = self.sig / ".m46-update-ok"
        self.start(sig)
        self.finish(sig, 300)
        require(
            marker.is_file()
            and not marker.is_symlink()
            and 0 <= time.time() - int(marker.read_text().strip()) < 3600,
            "official signature marker absent/stale",
        )
        self.start(scanner)
        self.scan_network(scan_net, scanner)
        self.ready(scanner)
        negative = self.container(
            "negative",
            image,
            "none",
            512,
            1,
            16,
            64,
            environment=ENV,
            command=("negative",),
        )
        self.start(negative)
        self.finish(negative, 120)
        no_net = inspect("container", negative["id"])
        self.own(negative, no_net)
        require(
            no_net["HostConfig"]["NetworkMode"] == "none"
            and set(no_net["NetworkSettings"]["Networks"]) <= {"none"},
            "negative container had a network",
        )
        out = decode_output(docker("container", "logs", negative["id"]))
        validate_negative(out)
        self.ledger["negative"] = out
        self.save()
        positive = self.container(
            "positive",
            image,
            "container:" + scanner["id"],
            512,
            1,
            16,
            64,
            environment=ENV,
            command=("positive",),
        )
        self.start(positive)
        self.scan_network(scan_net, scanner)
        self.finish(positive, 510)
        out = decode_output(docker("container", "logs", positive["id"]))
        validate_positive(out)
        self.ledger["positive"] = out
        self.save()
        self.ready(scanner)
        self.scan_network(scan_net, scanner)
        self.ledger["result"] = "PASS_REAL_ISOLATED_COMPONENT_ONLY"
        self.save()

    def cleanup(self):
        # Every mutation follows a successful daemon and owned exact identity check.
        # Unknown/conflicting resources are recorded, not swept or force-removed.
        residual = []
        for r in self.records:
            for name in r.get("unexpected_volumes", []):
                residual.append({"kind": "unexpected_volume", "name": name, "id": None})
        for r in reversed(self.records):
            try:
                self.verify_target()
                found = self.by_name(r["kind"], r["name"])
                if not found:
                    require(
                        r.get("request_returned") is True or "id" in r,
                        "unconfirmed create request",
                    )
                    require(
                        "id" not in r or r["id"] not in self.ids(r["kind"]),
                        "missing name but ID remains",
                    )
                    r["cleanup"] = "ABSENT"
                    self.save()
                    continue
                require(len(found) == 1, "ambiguous resource")
                obj = inspect(r["kind"], next(iter(found)))
                self.own(r, obj)
                ident = obj["Id"]
                r["id"] = ident
                self.save()
                if r["kind"] == "container":
                    for m in obj["Mounts"]:
                        if m["Type"] == "volume":
                            v = {
                                "kind": "unexpected_volume",
                                "name": m.get("Name"),
                                "id": None,
                            }
                            if v not in residual:
                                residual.append(v)
                    require(
                        not obj["State"].get("Paused"), "unexpected paused resource"
                    )
                    if obj["State"]["Running"]:
                        docker("container", "stop", "-t", "5", ident, timeout=12)
                    docker("container", "rm", ident, timeout=12)
                elif r["kind"] == "network":
                    require(not obj["Containers"], "network still in use")
                    docker("network", "rm", ident)
                else:
                    require(
                        not docker(
                            "container",
                            "ls",
                            "--all",
                            "--filter",
                            "ancestor=" + ident,
                            "--format",
                            "{{.ID}}",
                        ),
                        "image still in use",
                    )
                    docker("image", "rm", "--no-prune", ident)
                require(
                    ident not in self.ids(r["kind"])
                    and not self.by_name(r["kind"], r["name"]),
                    "resource still present",
                )
                r["cleanup"] = "ABSENT"
                self.save()
            except (
                Refusal,
                subprocess.TimeoutExpired,
                OSError,
                ValueError,
                KeyError,
                TypeError,
                RecursionError,
            ):
                residual.append(
                    {"name": r["name"], "id": r.get("id"), "kind": r["kind"]}
                )
        self.ledger["residual"] = residual
        self.ledger["cleanup"] = "BLOCKED" if residual else "CONFIRMED"
        self.save()
        require(not residual, "cleanup incomplete; see exact ledger")


def main():
    trial = None
    status = 1

    def interrupt(*_):
        raise Refusal("interrupted")

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt)
    try:
        require(len(sys.argv) == 1, "no caller-supplied input is supported")
        trial = Trial()
        print("LEDGER", trial.path, flush=True)
        trial.test()
        status = 0
    except (
        Refusal,
        OSError,
        ValueError,
        KeyError,
        TypeError,
        RecursionError,
        subprocess.TimeoutExpired,
    ) as exc:
        # Never disclose arbitrary Docker logs or paths derived from content.
        print(
            "PDF dry trial refused:",
            str(exc) if isinstance(exc, Refusal) else type(exc).__name__,
            file=sys.stderr,
        )
    finally:
        if trial:
            for sig in (signal.SIGINT, signal.SIGTERM):
                signal.signal(sig, signal.SIG_IGN)
            try:
                trial.cleanup()
            except (
                Refusal,
                OSError,
                ValueError,
                KeyError,
                TypeError,
                RecursionError,
                subprocess.TimeoutExpired,
            ):
                status = 1
                print("CLEANUP BLOCKED; see ledger", file=sys.stderr)
            if status == 0:
                print(
                    "PASS_REAL_ISOLATED_COMPONENT_ONLY; CLEANUP CONFIRMED; AUTHORITY NONE"
                )
    return status


if __name__ == "__main__":
    raise SystemExit(main())
