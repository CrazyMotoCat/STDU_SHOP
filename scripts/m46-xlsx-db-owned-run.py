"""Mandatory generated-only XLSX DB dry proof; separate genuine/control projects.

Uses the already reviewed M4.6 exact-ID resource ledger/cleanup, without changing
that runner or its workflow. No retained Docker volumes, production services,
real uploads, authority or caller-supplied fixture bytes. The separately hosted
controlled DB matrix is never a genuine scanner observation.
"""

# ruff: noqa: E501 -- fixed SQL predicates and closed receipt/schema strings

import argparse
import base64
import hashlib
import importlib.util
import json
import os
import re
import secrets
import selectors
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from decimal import Decimal, InvalidOperation
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
MOD = importlib.util.spec_from_file_location(
    "m46_resource_ledger", ROOT / "scripts/m46-owned-run.py"
)
base = importlib.util.module_from_spec(MOD)
MOD.loader.exec_module(base)
Error, check = base.Error, base.check
UUID = re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
REF = re.compile(r"inq-[a-f0-9]{24}")
HEX = re.compile(r"[a-f0-9]{64}")
CASES = {
    "e2e07-store": (
        4073,
        "960f1c729e7ea3ec119eae8ea638cbd15c5a12165cc56eb75d4aa3c7e6c6633d",
        6,
        183,
    ),
    "e2e07-deflate": (
        2209,
        "6182c4b7a2ae54d1c5f7cecee2368bfad9178cf9d767ea8bec0032065954d258",
        7,
        183,
    ),
    "av-control": (
        2280,
        "e39eccfc992a0d8904599126ec93351d40cd1dfdb489b38b98883003cd83859f",
        7,
        239,
    ),
}
PROFILE = "XLSX-TEXT-1-LITERAL-1"
MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
SCANNER_IP = "172.30.46.10"
SCANNER_NET = "172.30.46.0/24"
PINNED_SHARED_IMAGES = {
    "postgres:18.6-bookworm": "sha256:107127087bab983e534546e8c30085e2ae04e4d805da656d1aee9340e5957fac",
    "redis:8.10.1-alpine3.23": "sha256:d1e21a26915a35a6eb5d820018cd55adfcda02e02f7d629e1f42df397d5494ad",
}
ORACLE_SPEC = importlib.util.spec_from_file_location(
    "xlsx_literal_source_oracle", ROOT / "scripts/m46-xlsx-literal-ledger-check.py"
)
check(ORACLE_SPEC is not None and ORACLE_SPEC.loader is not None, "source oracle missing")
oracle = importlib.util.module_from_spec(ORACLE_SPEC)
ORACLE_SPEC.loader.exec_module(oracle)
RECEIPT_KEYS = frozenset(
    [
        "authority",
        "calibration",
        "claim_audit_id",
        "claim_request",
        "claimed_ms",
        "close_audit_id",
        "close_request",
        "closed_at_ms",
        "completed_job_version",
        "corpus_generation",
        "current_job_version",
        "databaseProof",
        "deadline_ms",
        "document",
        "document_id",
        "fixture_id",
        "genuineScannerEvidence",
        "health_epoch",
        "inquiry_id",
        "installation_run",
        "job_id",
        "job_status",
        "lease_expires_ms",
        "manifest_sha256",
        "mode",
        "negative_generation",
        "occurrence_inventory_sha256",
        "old_job_version",
        "outcome",
        "policy",
        "positiveAdmission",
        "profile",
        "projection_sha256",
        "raw_body_sha256",
        "raw_reply",
        "raw_signature",
        "raw_stream_id",
        "receipt_sha256",
        "scanner_db_date",
        "scanner_db_version",
        "scanner_engine",
        "scanner_fingerprint",
        "scanner_instance",
        "schema",
        "snapshot_sha256",
        "source_mime",
        "source_sha256",
        "source_size",
        "source_state",
        "upload_intent_id",
        "verifier_body_sha256",
    ]
)
ISOLATED = {
    "M46_ISOLATED_SCAN": "v1",
    "APP_ENV": "development",
    "NODE_ENV": "test",
    "M46_XLSX_DB_DRY": "synthetic-observation-only",
}
GENUINE = {
    "m46-postgres",
    "m46-redis",
    "m46-init",
    "m46-api",
    "m46-signatures",
    "m46-clamd",
    "m46-xlsx-monitor",
    "m46-xlsx-raw",
    "m46-xlsx-verifier",
    "m46-xlsx-fixtures",
}
CONTROL = {"m46-postgres", "m46-init", "m46-xlsx-control"}
NETWORKS = {
    "m46-postgres": {"m46-db"},
    "m46-redis": {"m46-cache"},
    "m46-init": {"m46-db"},
    "m46-api": {"m46-db", "m46-cache", "m46-stream"},
    "m46-signatures": {"m46-signature-egress"},
    "m46-clamd": {"m46-scan"},
    "m46-xlsx-monitor": {"m46-db", "m46-scan"},
    "m46-xlsx-raw": {"m46-db", "m46-scan", "m46-stream"},
    "m46-xlsx-verifier": {"m46-db", "m46-scan"},
    "m46-xlsx-fixtures": set(),
    "m46-xlsx-control": {"m46-db"},
}
DRY_ROLES = {
    "raw": ("stdu_m46_xlsx_scan_test", "M46_XLSX_RAW_PASSWORD"),
    "verifier": ("stdu_m46_xlsx_verifier_test", "M46_XLSX_DB_VERIFIER_PASSWORD"),
    "monitor": ("stdu_m46_xlsx_monitor_test", "M46_XLSX_MONITOR_PASSWORD"),
}


def digest(value):
    return hashlib.sha256(value).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode(
        "ascii"
    )


def unique(pairs):
    result = {}
    for key, value in pairs:
        check(key not in result, "duplicate JSON key")
        result[key] = value
    return result


def parse(value, maximum=131072):
    check(len(value.encode("utf-8")) <= maximum, "oversize bounded synthetic proof")
    return json.loads(
        value,
        object_pairs_hook=unique,
        parse_float=oracle.dry.not_integer,
        parse_constant=oracle.dry.not_integer,
    )


def parse_compose_config(value):
    """Trusted, local Docker Compose output is not proof/receipt JSON.

    Compose's normalized resource quantities include genuine decimal CPU
    counts (0.5). Keep them exact and never relax the closed evidence decoder.
    The caller has already capped raw stdout before UTF-8 decoding.
    """
    check(0 < len(value.encode("utf-8")) <= 1000000, "oversize bounded Compose configuration")
    try:
        config = json.loads(
            value,
            object_pairs_hook=unique,
            parse_float=Decimal,
            parse_constant=oracle.dry.not_integer,
        )
    except (ValueError, InvalidOperation, OverflowError):
        raise Error("invalid trusted Compose configuration JSON") from None
    check(type(config) is dict, "unexpected Compose configuration root")
    return config


def quantity_equals(value, expected):
    # Compose emits resource numbers as JSON integers/decimals (or occasionally
    # strings); reject booleans, coercions and float rounding/truncation.
    if type(value) is str:
        if len(value) > 32 or not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value):
            return False
    elif type(value) not in (int, Decimal):
        return False
    try:
        q = Decimal(value)
        return q.is_finite() and q == Decimal(str(expected))
    except InvalidOperation:
        return False


def establish_client(scratch):
    original = base.endpoint()
    binary = shutil.which("docker")
    check(binary is not None, "Docker CLI unavailable")
    conf, home = scratch / "docker-client", scratch / "docker-home"
    conf.mkdir(mode=0o700)
    home.mkdir(mode=0o700)
    (conf / "config.json").write_text("{}\n", encoding="utf-8")
    (conf / "config.json").chmod(0o600)
    client = {
        "PATH": str(Path(binary).parent) + ":/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": str(home),
        "DOCKER_CONFIG": str(conf),
        "DOCKER_HOST": original[1],
        "LANG": "C.UTF-8",
        "TZ": "UTC",
    }

    def isolated_run(args, *, env=None, data=None, timeout=15, check_code=True):
        check(args[0] == "docker", "unexpected resource command")
        extra = {} if env is None else {k: v for k, v in env.items() if k.startswith("M46_")}
        p = subprocess.run(
            [binary, *args[1:]],
            cwd=base.ROOT,
            check=False,
            capture_output=True,
            text=True,
            input=data,
            timeout=timeout,
            env={**client, **extra},
        )
        if check_code and p.returncode:
            # Never include argv, stdout or stderr; they may contain test-only credentials.
            raise Error(f"Docker {args[1]} exited {p.returncode}")
        return p.stdout.strip()

    def endpoint():
        info = parse(isolated_run(["docker", "info", "--format", "{{json .}}"]), 1000000)
        check(
            info.get("ID") == original[2]
            and info.get("OSType") == "linux"
            and info.get("Architecture") in ("x86_64", "amd64")
            and info.get("CgroupVersion") == "2",
            "local linux/amd64 cgroup-v2 endpoint changed",
        )
        return ["isolated-client", original[1], original[2]]

    base.run, base.endpoint = isolated_run, endpoint
    endpoint()
    return client, binary


def committed_source(scratch):
    result = subprocess.run(
        ["git", "status", "--porcelain"],
        cwd=ROOT,
        capture_output=True,
        check=True,
        text=True,
    )
    check(not result.stdout.strip(), "run from a clean committed checkout")
    rev = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    check(re.fullmatch(r"[a-f0-9]{40}", rev), "invalid committed revision")
    if os.getenv("GITHUB_ACTIONS") == "true":
        check(os.getenv("GITHUB_SHA") == rev, "wrong exact candidate")

    archive, context = scratch / "source.tar", scratch / "source"
    context.mkdir(mode=0o700)
    with archive.open("xb") as output:
        subprocess.run(
            ["git", "archive", "--format=tar", rev],
            cwd=ROOT,
            check=True,
            stdout=output,
            stderr=subprocess.PIPE,
        )
    with tarfile.open(archive, "r") as contents:
        contents.extractall(context, filter="data")
    return context, rev


def _remaining(stop):
    left = stop - time.monotonic()
    check(left > 0, "absolute job/operation deadline expired")
    return left


def _read_output(proc, stop, limit, marker=None):
    seen = bytearray()
    fd = proc.stdout.fileno()
    with selectors.DefaultSelector() as sel:
        sel.register(fd, selectors.EVENT_READ)
        while True:
            check(sel.select(timeout=_remaining(stop)), "bounded output deadline expired")
            # Markers are tiny; a byte-at-a-time read avoids swallowing a
            # following receipt. All other stdout is read in bounded chunks.
            chunk = os.read(fd, min(1 if marker else 16384, limit + 1 - len(seen)))
            if not chunk:
                check(marker is None, "expected progress marker absent")
                return bytes(seen)
            check(len(chunk) <= limit - len(seen), "bounded output exceeds cap")
            seen.extend(chunk)
            if marker is not None and seen.endswith(marker):
                return bytes(seen)


HTTP_STAGES = {
    "upload": {"setup", "guest-create", "guest-intent", "guest-content"},
    "deny": {
        "setup",
        "staff-login",
        "staff-identity",
        "staff-detail",
        "staff-manager",
        "staff-transition",
        "staff-engineer",
        "staff-documents",
        "staff-extract",
        "staff-extractions",
        "staff-download",
        "guest-download",
        "staff-logout",
    },
}
HTTP_CAUSES = {"STATUS_MISMATCH", "ASSERTION", "TIMEOUT", "MALFORMED", "TYPE_ERROR", "ERROR"}
HTTP_CODES = {
    "NO_CODE",
    "VALIDATION_ERROR",
    "AUTH_REQUIRED",
    "INVALID_CREDENTIALS",
    "FORBIDDEN",
    "PASSWORD_CHANGE_REQUIRED",
    "CSRF_INVALID",
    "ORIGIN_FORBIDDEN",
    "NOT_FOUND",
    "FILE_NOT_ACCESSIBLE",
    "VERSION_CONFLICT",
    "INVALID_STATE_TRANSITION",
    "ALREADY_AUTHENTICATED",
    "RATE_LIMITED",
    "UNSUPPORTED_MEDIA_TYPE",
    "FILE_TOO_LARGE",
    "FILE_REJECTED",
    "IDEMPOTENCY_KEY_REUSED",
    "AUDIT_UNAVAILABLE",
    "DEPENDENCY_UNAVAILABLE",
    "INTERNAL_ERROR",
}


def http_failure(mode, out):
    # ONLY a failed fixed HTTP helper may emit this diagnostic to stdout.
    # The whole bounded response must consist of one recognized line; never
    # print arbitrary output (including Docker errors or unknown API codes).
    fallback = f"XLSX HTTP {mode} refused: no recognized diagnostic"
    if mode not in HTTP_STAGES or type(out) is not bytes or len(out) > 160:
        return fallback
    match = re.fullmatch(rb"XLSX_HTTP_STAGE:([a-z-]+):([A-Z_]+):(0|[1-5][0-9]{2}):([A-Z_]+)\n", out)
    if not match:
        return fallback
    stage, cause, status, code = (v.decode("ascii") for v in match.groups())
    if stage not in HTTP_STAGES[mode] or cause not in HTTP_CAUSES or code not in HTTP_CODES:
        return fallback
    return f"XLSX HTTP {mode} refused: {stage}:{cause}:{status}:{code}"


def exact_http_denial(value):
    return (
        type(value) is dict
        and all(type(v) is int for v in value.values())
        and value == {"staffDenied": 404, "guestDenied": 401, "extractionDenied": 404}
    )


def attest_scanner_attachment(
    scanner, network, *, container_id, network_id, project, run, require_running=False
):
    """Distinguish a CREATE request from its START-time network allocation.

    Compose's EndpointSettings requests a static IP at create; the owned
    network exists by exact ID, but NetworkID/EndpointID may remain empty
    on a never-started container. No scanner consumer starts before a second,
    strict RUNNING attestation proves actual allocation and network membership.
    """
    name = project + "_m46-scan"
    settings = scanner.get("NetworkSettings") or {}
    mapped = settings.get("Networks") or {}
    endpoint = mapped.get(name) or {}
    state = scanner.get("State") or {}
    stable = all(state.get(key) is False for key in ("Paused", "Restarting", "Dead"))
    created = stable and state.get("Status") == "created" and state.get("Running") is False
    running = stable and state.get("Status") == "running" and state.get("Running") is True
    requested = (endpoint.get("IPAMConfig") or {}).get("IPv4Address") == SCANNER_IP
    id_matches = endpoint.get("NetworkID") == network_id
    id_empty = endpoint.get("NetworkID") == ""
    actual_matches = endpoint.get("IPAddress") == SCANNER_IP
    actual_empty = endpoint.get("IPAddress") == ""
    endpoint_id = endpoint.get("EndpointID")
    endpoint_bound = type(endpoint_id) is str and HEX.fullmatch(endpoint_id) is not None
    labels = network.get("Labels") or {}
    subnets = (network.get("IPAM") or {}).get("Config") or []
    owned = (
        type(network_id) is str
        and HEX.fullmatch(network_id) is not None
        and network.get("Id") == network_id
        and network.get("Name") == name
        and network.get("Internal") is True
        and network.get("Driver") == "bridge"
        and network.get("Scope") == "local"
        and labels.get(base.LABEL) == run
        and labels.get("com.stdu.task") == base.TASK
        and labels.get("com.docker.compose.project") == project
        and labels.get("com.docker.compose.network") == "m46-scan"
        and type(subnets) is list
        and len(subnets) == 1
        and type(subnets[0]) is dict
        and subnets[0].get("Subnet") == SCANNER_NET
    )
    members = network.get("Containers") or {}
    member = members.get(container_id) or {}
    membership = (
        endpoint_bound
        and member.get("EndpointID") == endpoint_id
        and member.get("Name") == project + "-m46-clamd-1"
        and member.get("IPv4Address") == SCANNER_IP + "/24"
    )
    conflict = any(
        key != container_id and value.get("IPv4Address") == SCANNER_IP + "/24"
        for key, value in members.items()
    )
    created_endpoint = (endpoint_id == "" and container_id not in members) or membership
    valid = (
        scanner.get("Id") == container_id
        and set(mapped) == {name}
        and owned
        and requested
        and not conflict
        and (
            (
                not require_running
                and created
                and (id_matches or id_empty)
                and (actual_matches or actual_empty)
                and created_endpoint
            )
            or (running and id_matches and actual_matches and membership)
        )
    )
    if not valid:
        # Publish only fixed boolean predicates, never raw inspect/config/IDs.
        print(
            "SCANNER_NETWORK_ATTEST "
            + " ".join(
                f"{key}={int(bool(value))}"
                for key, value in (
                    ("created", created),
                    ("running", running),
                    ("require_running", require_running),
                    ("conflict", conflict),
                    ("requested", requested),
                    ("id_match", id_matches),
                    ("id_empty", id_empty),
                    ("ip_match", actual_matches),
                    ("ip_empty", actual_empty),
                    ("endpoint", endpoint_bound),
                    ("member", membership),
                    ("owned", owned),
                    ("single_network", set(mapped) == {name}),
                    ("container", scanner.get("Id") == container_id),
                )
            ),
            file=sys.stderr,
            flush=True,
        )
    check(valid, "scanner address allocation not bound to exact owned network")


class XlsxTrial(base.Trial):
    def __init__(self, mode, client, binary, revision):
        self.mode, self.client, self.binary = mode, client, binary
        super().__init__()
        self.env = {
            k: self.env[k]
            for k in (
                "M46_RUN_ID",
                "M46_REPO_ROOT",
                "M46_SIG_DIR",
                "M46_PG_PASSWORD",
                "M46_REDIS_PASSWORD",
                "M46_APP_PASSWORD",
                "M46_SCANNER_PASSWORD",
                "M46_VERIFIER_PASSWORD",
                "M46_PROCESSOR_PASSWORD",
                "M46_ENGINEER_PASSWORD",
                "M46_SESSION_KEY",
                "M46_RATE_KEY",
            )
        }
        self.installation_run = str(uuid.UUID(hex=self.id))
        self.env["M46_XLSX_RUN_ID"] = self.installation_run
        self.ledger.update(
            mode=mode,
            source_commit=revision,
            profile=PROFILE,
            authority="NONE",
            positiveAdmission=False,
            databaseProof=False,
            documents=0,
            decoded_members=0,
            occurrences=0,
            baselineVerified=False,
            evidence="GENUINE_SEALED_XLSX_LITERAL_DB_DRY_ONLY"
            if mode == "genuine"
            else "CONTROLLED_XLSX_LITERAL_DB_ONLY",
            installation=None,
            receipts=[],
            ownerReadback=[],
            roleAcl={},
            controlChecks={},
            sharedImages={},
        )
        required = {"BUILD", "XLSX", "XLSX_LITERAL", "XLSX_DB"} | (
            {"API", "CLAM"} if mode == "genuine" else set()
        )
        self.owned_tags = {
            k: f"{self.project}-{k.lower().replace('_', '-')}:trial" for k in required
        }
        for k, tag in self.owned_tags.items():
            self.env["M46_" + k + "_IMAGE"] = tag
        for _, name in DRY_ROLES.values():
            self.env[name] = secrets.token_urlsafe(34)
        self.compose = [
            "docker",
            "compose",
            "--project-directory",
            str(base.ROOT),
            "-p",
            self.project,
        ]
        for f in base.FILES:
            self.compose += ["-f", str(f)]
        self.save()

    def save(self):
        raw = json.dumps(self.ledger, indent=2, ensure_ascii=True, allow_nan=False).encode("ascii")
        check(0 < len(raw) <= 512 * 1024, "host ledger exceeds bound")
        temp = self.ledger_path.with_suffix(".tmp")
        with temp.open("wb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, self.ledger_path)

    def expected_env(self, service):
        e = self.env
        scoped = {**ISOLATED, "M46_XLSX_RUN_ID": self.installation_run}

        def dsn(role, name):
            return f"postgresql://{role}:{e[name]}@m46-postgres/stdu_m46_isolated"

        owner = dsn("postgres", "M46_PG_PASSWORD")
        if service == "m46-postgres":
            return {
                "POSTGRES_DB": "stdu_m46_isolated",
                "POSTGRES_PASSWORD": e["M46_PG_PASSWORD"],
            }
        if service == "m46-redis":
            return {"REDIS_PASSWORD": e["M46_REDIS_PASSWORD"]}
        if service == "m46-signatures":
            return {"M46_RUN_ID": self.id}
        if service == "m46-clamd":
            return {"TZ": "UTC"}
        if service == "m46-xlsx-fixtures":
            return {"HOME": "/tmp"}
        if service == "m46-init":
            return {
                **scoped,
                "HOME": "/tmp",
                "XDG_CACHE_HOME": "/tmp/cache",
                "MIGRATION_DATABASE_URL": owner,
                "STDU_RUNTIME_PASSWORD": e["M46_APP_PASSWORD"],
                **{
                    k: e[k]
                    for k in (
                        "M46_SCANNER_PASSWORD",
                        "M46_VERIFIER_PASSWORD",
                        "M46_PROCESSOR_PASSWORD",
                        "M46_ENGINEER_PASSWORD",
                        *(v[1] for v in DRY_ROLES.values()),
                    )
                },
                **(
                    {"M46_XLSX_DB_CONTRACT_TEST": "controlled-db-only"}
                    if self.mode == "controlled"
                    else {}
                ),
            }
        if service == "m46-api":
            return {
                "M46_ISOLATED_SCAN": "v1",
                "APP_ENV": "development",
                "NODE_ENV": "test",
                "COOKIE_PROFILE": "loopback",
                "HOST": "127.0.0.1",
                "PORT": "3001",
                "STAFF_ORIGINS": "http://127.0.0.1:3000",
                "SESSION_HMAC_KEY": e["M46_SESSION_KEY"],
                "RATE_LIMIT_KEY": e["M46_RATE_KEY"],
                "STAFF_DATABASE_URL": dsn("stdu_runtime", "M46_APP_PASSWORD"),
                "REDIS_URL": f"redis://default:{e['M46_REDIS_PASSWORD']}@m46-redis:6379/0",
                "M46_ENGINEER_PASSWORD": e["M46_ENGINEER_PASSWORD"],
                "INQUIRY_PUBLIC_ENABLED": "true",
                "INQUIRY_UPLOAD_PROFILE": "MVP_SAFE",
                "FILE_STORAGE_ROOT": "/data/files",
            }
        role_env = {
            "M46_XLSX_RAW_DATABASE_URL": dsn(*DRY_ROLES["raw"]),
            "M46_XLSX_DB_VERIFIER_DATABASE_URL": dsn(*DRY_ROLES["verifier"]),
            "M46_XLSX_MONITOR_DATABASE_URL": dsn(*DRY_ROLES["monitor"]),
        }
        if service == "m46-xlsx-control":
            return {
                **scoped,
                **role_env,
                "HOME": "/tmp",
                "M46_XLSX_DB_CONTRACT_TEST": "controlled-db-only",
                "M46_XLSX_PROOF_OWNER_URL": owner,
                "M46_WORKER_DATABASE_URL": dsn("stdu_m46_scan_test", "M46_SCANNER_PASSWORD"),
                "M46_VERIFIER_DATABASE_URL": dsn("stdu_m46_verifier_test", "M46_VERIFIER_PASSWORD"),
                "M46_PROCESSOR_DATABASE_URL": dsn(
                    "stdu_m46_processor_test", "M46_PROCESSOR_PASSWORD"
                ),
                "STAFF_DATABASE_URL": dsn("stdu_runtime", "M46_APP_PASSWORD"),
            }
        key = {
            "m46-xlsx-raw": "M46_XLSX_RAW_DATABASE_URL",
            "m46-xlsx-monitor": "M46_XLSX_MONITOR_DATABASE_URL",
            "m46-xlsx-verifier": "M46_XLSX_DB_VERIFIER_DATABASE_URL",
        }[service]
        return {
            **scoped,
            "M46_XLSX_SCANNER_IPV4": SCANNER_IP,
            key: role_env[key],
            **({"HOME": "/tmp"} if service == "m46-xlsx-verifier" else {}),
        }

    def expected_mounts(self, name):
        if name == "m46-init":
            return {
                "/repo/scripts/" + p: str(base.ROOT / "scripts" / p)
                for p in ("m46-init.mjs", "m46-synthetic.mjs", "m46-xlsx-db-init.mjs")
            }
        if name == "m46-api":
            return {"/app/m46-xlsx-db-http.mjs": str(base.ROOT / "scripts/m46-xlsx-db-http.mjs")}
        if name == "m46-xlsx-fixtures":
            return {"/opt/m46/generate.py": str(base.ROOT / "scripts/m46-xlsx-db-fixtures.py")}
        if name in ("m46-signatures", "m46-clamd"):
            return {"/var/lib/clamav": str(self.sig)}
        return {}

    def inspect_config(self):
        config = parse_compose_config(
            self.bounded(
                self.compose[1:] + ["config", "--format", "json"],
                limit=1000000,
                compose_config=True,
            )
        )
        check(
            set(config["services"]) == base.SERVICES
            and set(config["networks"]) == base.NETS
            and not config.get("volumes"),
            "unexpected Compose resource set",
        )
        for name, net in config["networks"].items():
            check(
                net.get("internal", False) == (name != "m46-signature-egress")
                and not net.get("external")
                and net.get("labels", {}).get(base.LABEL) == self.id,
                "unexpected network scope",
            )
        for name, s in config["services"].items():
            check(
                not any(
                    s.get(k)
                    for k in (
                        "ports",
                        "privileged",
                        "devices",
                        "device_requests",
                        "pid",
                        "extra_hosts",
                        "cap_add",
                    )
                )
                and s.get("labels", {}).get(base.LABEL) == self.id,
                "unexpected host access/identity",
            )
            check(
                set(s.get("networks", {})) == NETWORKS[name]
                and s.get("network_mode") == ("none" if name == "m46-xlsx-fixtures" else None),
                "unexpected service network",
            )
            check(
                s.get("environment", {}) == self.expected_env(name),
                "unexpected credential/flag in service " + name,
            )
            actual = {}
            for m in s.get("volumes", []):
                check(
                    m["type"] == "bind" and (m.get("read_only") or name == "m46-signatures"),
                    "unexpected writable data mount",
                )
                actual[m["target"]] = m["source"]
            check(actual == self.expected_mounts(name), "unexpected service mount")
            if name in ("m46-xlsx-raw", "m46-xlsx-monitor", "m46-xlsx-fixtures"):
                fixture = name == "m46-xlsx-fixtures"
                memory = 128 if fixture else 256
                check(
                    s.get("read_only") is True
                    and s.get("cap_drop") == ["ALL"]
                    and s.get("security_opt") == ["no-new-privileges:true"]
                    and s.get("ipc") == "none"
                    and s.get("user") == ("65532:65532" if fixture else "1000:1000")
                    and quantity_equals(s.get("mem_limit"), memory * 1024**2)
                    and quantity_equals(s.get("memswap_limit"), memory * 1024**2)
                    and quantity_equals(s.get("cpus"), "0.5")
                    and s.get("pids_limit") == (16 if fixture else 64)
                    and s.get("tmpfs") == ["/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777"],
                    "invalid dedicated raw monitor or fixture resource boundary",
                )
            if name in ("m46-xlsx-verifier", "m46-xlsx-control"):
                check(
                    s.get("platform") == "linux/amd64"
                    and s.get("user") == "65532:65532"
                    and s.get("read_only") is True
                    and s.get("cap_drop") == ["ALL"]
                    and s.get("security_opt") == ["no-new-privileges:true"]
                    and s.get("ipc") == "none"
                    and quantity_equals(s.get("mem_limit"), 512 * 1024**2)
                    and quantity_equals(s.get("memswap_limit"), 512 * 1024**2)
                    and quantity_equals(s.get("cpus"), 1)
                    and s.get("tmpfs") == ["/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777"]
                    and s.get("pids_limit") == 16,
                    "invalid verifier resource boundary",
                )
            if name == "m46-api":
                check(
                    s["networks"]["m46-stream"].get("aliases") == ["m46-api-stream"],
                    "private API stream alias missing",
                )
        if self.mode == "genuine":
            check(
                config["networks"]["m46-scan"].get("ipam", {}).get("config")
                == [{"subnet": SCANNER_NET}]
                and config["services"]["m46-clamd"]["networks"]["m46-scan"].get("ipv4_address")
                == SCANNER_IP,
                "scanner network/address not fixed",
            )
        for kind in ("container", "network"):
            check(
                not self.list_ids(kind, "label=com.docker.compose.project=" + self.project),
                "project identity collision",
            )
        check(not any(self.sig.iterdir()), "signature scratch not empty")
        self.config = config
        self.observed(
            "exact private generated-only Compose topology, no published ports or retained volumes"
        )

    def build_xlsx(self, role, dockerfile, parent=None, arg=None):
        tag = self.owned_tags[role]
        check(
            not base.run(["docker", "image", "ls", "--format", "{{.ID}}", tag]),
            "image tag collision",
        )
        self.intent("build", tag)
        self.assert_target()
        args = [
            "docker",
            "build",
            "--platform",
            "linux/amd64",
            "--label",
            f"{base.LABEL}={self.id}",
            "--label",
            "com.stdu.task=" + base.TASK,
            "-t",
            tag,
            "-f",
            str(base.ROOT / dockerfile),
        ]
        if parent:
            p = self.owned_tags[parent]
            check(
                self.get("image", p)["Id"] == self.images[p],
                "reviewed XLSX base image changed",
            )
            args += ["--build-arg", arg + "=" + p]
        base.run(args + [str(base.ROOT)], timeout=720)
        image = self.get("image", tag)
        check(
            image["Config"].get("Labels", {}).get(base.LABEL) == self.id
            and set(image.get("RepoTags") or []) == {tag},
            "owned image identity changed",
        )
        if parent:
            check(
                self.get("image", p)["Id"] == self.images[p],
                "reviewed XLSX base changed during build",
            )
        self.images[tag] = image["Id"]
        self.ledger["images"][tag] = image["Id"]
        self.save()

    def begin(self):
        self.inspect_config()
        self.build("BUILD", "apps/api/Dockerfile", "build")
        if self.mode == "genuine":
            self.build("API", "apps/api/Dockerfile", "runtime")
            self.build("CLAM", "infra/isolated-clam/Dockerfile")
        self.build_xlsx("XLSX", "services/m46-xlsx-evaluation/hosted/Dockerfile")
        self.build_xlsx(
            "XLSX_LITERAL",
            "services/m46-xlsx-evaluation/hosted/literal.Dockerfile",
            "XLSX",
            "PDF_BASE",
        )
        self.build_xlsx(
            "XLSX_DB",
            "services/m46-xlsx-evaluation/db_verify/Dockerfile",
            "XLSX_LITERAL",
            "XLSX_LITERAL_BASE",
        )
        for s in ("m46-postgres", "m46-redis"):
            if s in base.SERVICES:
                image = self.config["services"][s]["image"]
                self.intent("pull-shared-image", image)
                base.run(["docker", "pull", image], timeout=210)
                shared_id = self.get("image", image)["Id"]
                check(
                    PINNED_SHARED_IMAGES.get(image) == shared_id,
                    "shared image differs from reviewed exact pinned ID",
                )
                self.ledger["sharedImages"][image] = shared_id
                self.save()
        self.expected_images = {}
        for s, config in self.config["services"].items():
            image = self.get("image", config["image"])
            targets = {v.split(":", 1)[0] for v in config.get("tmpfs", [])} | {
                v["target"] for v in config.get("volumes", [])
            }
            check(
                set(image["Config"].get("Volumes") or {}) <= targets,
                "implicit image volume refused",
            )
            if config["image"] in self.images:
                check(image["Id"] == self.images[config["image"]], "built image changed")
            elif s in ("m46-postgres", "m46-redis"):
                check(
                    image["Id"] == self.ledger["sharedImages"][config["image"]],
                    "shared version-pinned image changed",
                )
            self.expected_images[s] = image["Id"]
        self.intent(
            "compose-create",
            {
                "services": sorted(base.SERVICES),
                "networks": sorted(base.NETS),
                "volumes": [],
            },
        )
        self.assert_target()
        self.start_create = True
        base.run(
            self.compose + ["create", "--no-build", "--pull", "never"],
            env=self.env,
            timeout=120,
        )
        self.collect()
        check(
            set(self.containers) == base.SERVICES and set(self.networks) == base.NETS,
            "owned resource creation incomplete",
        )
        self.attest()
        self.observed(
            "exact disposable container/network identities and image/environment attested before execution"
        )

    def attest(self, *, require_running_scanner=False):
        for name, cid in self.containers.items():
            x = self.get("container", cid)
            image = self.get("image", self.expected_images[name])
            env = dict(item.split("=", 1) for item in image["Config"].get("Env", []))
            env.update(self.expected_env(name))
            supplied = x["Config"].get("Env", [])
            host = x["HostConfig"]
            check(
                x["Image"] == self.expected_images[name]
                and len(supplied) == len(env)
                and set(supplied) == {k + "=" + v for k, v in env.items()}
                and not any(
                    host.get(k)
                    for k in (
                        "PortBindings",
                        "Privileged",
                        "Devices",
                        "DeviceRequests",
                        "PidMode",
                    )
                )
                and host.get("IpcMode") != "host",
                "actual container identity or credential scope mismatch",
            )
            actual_networks = set(x["NetworkSettings"]["Networks"])
            if name == "m46-xlsx-fixtures":
                check(
                    host.get("NetworkMode") == "none" and actual_networks in (set(), {"none"}),
                    "credentialless fixture must have no network",
                )
            else:
                check(
                    actual_networks == {self.project + "_" + n for n in NETWORKS[name]},
                    "actual service network mismatch",
                )
            actual = {
                m["Destination"]: m["Source"] for m in x.get("Mounts", []) if m["Type"] == "bind"
            }
            check(
                actual == self.expected_mounts(name)
                and all(
                    m["Type"] in ("bind", "tmpfs")
                    and (m["Type"] != "bind" or not m.get("RW") or name == "m46-signatures")
                    for m in x.get("Mounts", [])
                ),
                "actual data mount mismatch",
            )
            if name in ("m46-xlsx-raw", "m46-xlsx-monitor", "m46-xlsx-fixtures"):
                fixture = name == "m46-xlsx-fixtures"
                memory = 128 if fixture else 256
                check(
                    x["Config"].get("User") == ("65532:65532" if fixture else "1000:1000")
                    and host.get("ReadonlyRootfs") is True
                    and host.get("CapDrop") == ["ALL"]
                    and not host.get("CapAdd")
                    and host.get("SecurityOpt") == ["no-new-privileges:true"]
                    and host.get("IpcMode") == "none"
                    and host.get("Memory") == host.get("MemorySwap") == memory * 1024**2
                    and host.get("NanoCpus") == 500000000
                    and host.get("PidsLimit") == (16 if fixture else 64)
                    and host.get("Tmpfs") == {"/tmp": "rw,noexec,nosuid,nodev,size=16m,mode=1777"},
                    "actual dedicated raw monitor or fixture resource boundary mismatch",
                )
            if name in ("m46-xlsx-verifier", "m46-xlsx-control"):
                check(
                    x["Config"].get("User") == "65532:65532"
                    and host.get("ReadonlyRootfs") is True
                    and host.get("CapDrop") == ["ALL"]
                    and not host.get("CapAdd")
                    and host.get("SecurityOpt") == ["no-new-privileges:true"]
                    and host.get("IpcMode") == "none"
                    and host.get("Memory") == host.get("MemorySwap") == 512 * 1024**2
                    and host.get("NanoCpus") == 1000000000
                    and host.get("PidsLimit") == 16
                    and host.get("Tmpfs") == {"/tmp": "rw,noexec,nosuid,nodev,size=64m,mode=1777"},
                    "actual verifier resource boundary mismatch",
                )
        if self.mode == "genuine":
            scanner_id = self.service("m46-clamd")
            scanner_network_id = self.networks["m46-scan"]
            attest_scanner_attachment(
                self.get("container", scanner_id),
                self.get("network", scanner_network_id),
                container_id=scanner_id,
                network_id=scanner_network_id,
                project=self.project,
                run=self.id,
                require_running=require_running_scanner,
            )
        for name, nid in self.networks.items():
            net = self.get("network", nid)
            check(
                net.get("Internal") == (name != "m46-signature-egress")
                and set(net.get("Containers", {}))
                <= {self.service(s) for s in base.SERVICES if name in NETWORKS[s]},
                "foreign network member",
            )

    def wait_ready_api(self):
        until = time.monotonic() + 60
        while time.monotonic() < until:
            output = base.run(
                [
                    "docker",
                    "exec",
                    self.service("m46-api"),
                    "node",
                    "-e",
                    "fetch('http://127.0.0.1:3001/health/ready',{signal:AbortSignal.timeout(2000)}).then(r=>console.log(r.status)).catch(()=>{})",
                ],
                check_code=False,
            )
            if output == "200":
                return
            time.sleep(0.5)
        raise Error("real API readiness refused")

    def login_acl(self):
        # Actual TCP login to this exact disposable DB, not SET ROLE by owner.
        # Each invocation uses only one generated test password; no adapter
        # receives another principal's credential or owner capability.
        tables = tuple(
            "xlsx_dry_" + x
            for x in (
                "installation",
                "claim_binding",
                "challenge",
                "raw_evidence",
                "verifier_evidence",
                "receipt",
                "health",
                "corpus",
                "expected_member",
                "expected_occurrence",
            )
        ) + (
            "fixture_corpus",
            "profile_proof",
            "processing_grant",
            "qualified_source",
            "extraction_run",
        )
        funcs = {
            "raw": [
                "m46.xlsx_dry_claim(uuid,bytea,uuid)",
                "m46.xlsx_dry_record_raw(text)",
                "m46.xlsx_dry_close(uuid,integer,bytea,uuid)",
            ],
            "verifier": [
                "m46.xlsx_dry_snapshot(uuid)",
                "m46.xlsx_dry_record_verifier(text,bigint)",
            ],
            "monitor": [
                "m46.xlsx_dry_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint)"
            ],
        }
        old = [
            "public.inquiry_scan_claim(bytea,uuid)",
            "public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)",
            "m46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)",
            "m46.note_scanner_readiness(boolean,text,text,timestamptz,bytea)",
            "public.inquiry_scan_read_authorized(uuid,integer,bytea)",
        ]
        for kind, (role, password) in DRY_ROLES.items():
            assertions = [
                f"current_user='{role}' AND session_user=current_user AND current_database()='stdu_m46_isolated'",
                *(
                    f"NOT has_table_privilege(session_user,'m46.{t}','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')"
                    for t in tables
                ),
                *(
                    f"{' ' if kind == family else 'NOT '}has_function_privilege(session_user,'{fn}','EXECUTE')"
                    for family, fs in funcs.items()
                    for fn in fs
                ),
                *(f"NOT has_function_privilege(session_user,'{fn}','EXECUTE')" for fn in old),
            ]
            assertions += [
                "has_function_privilege(session_user,'m46.xlsx_dry_identity()','EXECUTE')",
                "NOT pg_has_role(session_user,'stdu_m46_xlsx_dry_owner','MEMBER')",
                "NOT pg_has_role(session_user,'stdu_runtime','MEMBER')",
                "NOT pg_has_role(session_user,'stdu_m46_processor','MEMBER')",
                "NOT pg_has_role(session_user,'stdu_m46_verifier','MEMBER')",
                "NOT pg_has_role(session_user,'stdu_scan_operator','MEMBER')",
                "EXISTS (SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))",
            ]
            if kind == "raw":
                assertions += [
                    "pg_has_role(session_user,'stdu_scan_worker','MEMBER')",
                    "NOT pg_has_role(session_user,'stdu_scan_worker','USAGE')",
                    "NOT pg_has_role(session_user,'stdu_scan_worker','SET')",
                ]
            else:
                assertions.append("NOT pg_has_role(session_user,'stdu_scan_worker','MEMBER')")
            sql = (
                "SELECT "
                + " AND ".join(assertions)
                + f" AND EXISTS (SELECT 1 FROM m46.xlsx_dry_identity() i WHERE i.installation_run='{self.installation_run}'::uuid AND i.mode='{self.mode.upper()}' AND i.profile='{PROFILE}' AND i.schema='m46-xlsx-literal-db-dry-installation-v1')"
                + "; DO $$ BEGIN BEGIN PERFORM 1 FROM m46.xlsx_dry_receipt; RAISE EXCEPTION 'UNEXPECTED_READ'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; BEGIN UPDATE m46.xlsx_dry_receipt SET receipt=receipt WHERE false; RAISE EXCEPTION 'UNEXPECTED_WRITE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;"
            )
            args = [
                "docker",
                "exec",
                "-i",
                "-e",
                "PGPASSWORD=" + self.env[password],
                "-e",
                "PGCONNECT_TIMEOUT=3",
                "-e",
                "PGOPTIONS=-c lock_timeout=1500 -c statement_timeout=3500 "
                "-c transaction_timeout=5000 -c idle_in_transaction_session_timeout=1000",
                self.service("m46-postgres"),
                "psql",
                "-X",
                "-w",
                "-v",
                "ON_ERROR_STOP=1",
                "-h",
                "127.0.0.1",
                "-U",
                role,
                "-d",
                "stdu_m46_isolated",
                "-Atq",
            ]
            check(base.run(args, data=sql) == "t", "actual XLSX role isolation refused")
            self.ledger["roleAcl"][kind] = True
            self.save()
        self.observed(
            "actual distinct TCP logins: only scoped dry functions, raw old MEMBER without USAGE/SET/old EXECUTE, all deny direct receipt tables"
        )

    def confirmed_installation(self):
        installation = parse(
            self.sql(
                "SELECT jsonb_build_object('installation_run',installation_run,'mode',mode,'profile',profile,'schema',schema) FROM m46.xlsx_dry_installation WHERE singleton;"
            )
        )
        check(
            installation
            == {
                "installation_run": self.installation_run,
                "mode": self.mode.upper(),
                "profile": PROFILE,
                "schema": "m46-xlsx-literal-db-dry-installation-v1",
            },
            "wrong immutable installation identity",
        )
        self.ledger["installation"] = installation
        self.save()

    def expected_fixtures(self):
        result = []
        for recipe, (size, sha, count, literal_bytes) in CASES.items():
            man = oracle.dry.expected_manifest(recipe)
            parts = oracle.dry.expected_parts(recipe)
            occ = oracle.source_occurrences(recipe, man, parts)
            check(
                (
                    man["originalSize"],
                    man["originalSha256"],
                    len(man["members"]),
                    sum(x["literalSize"] for x in occ),
                )
                == (size, sha, count, literal_bytes)
                and len(occ) == 32,
                "independent sealed source oracle mismatch",
            )
            result.append(
                {
                    "fixtureId": recipe,
                    "originalSize": size,
                    "originalSha256": sha,
                    "manifestSha256": digest(canonical(man)),
                    "projectionSha256": digest(canonical(man["sheets"])),
                    "occurrenceInventorySha256": digest(canonical(occ)),
                    "literalBytes": literal_bytes,
                    "members": man["members"],
                    "occurrences": occ,
                }
            )
        return result

    def verify_seed(self, expected, generated=None):
        # Owner binds exact independent source oracle to every committed schema row.
        # Neither the evaluator nor the owner uses a raw worker's observations here.
        for f in expected:
            recipe = f["fixtureId"]
            row = parse(
                self.sql(f"""
              SELECT jsonb_build_object('fixtureId',c.fixture_id,'originalSize',c.size_bytes,
                'originalSha256',encode(c.sha,'hex'),'manifestSha256',encode(c.manifest_sha,'hex'),
                'projectionSha256',encode(c.projection_sha,'hex'),
                'occurrenceInventorySha256',encode(c.occurrence_inventory_sha,'hex'),'literalBytes',c.literal_bytes,
                'members',(SELECT jsonb_agg(metadata ORDER BY index) FROM m46.xlsx_dry_expected_member WHERE fixture_id=c.fixture_id),
                'occurrences',(SELECT jsonb_agg(metadata ORDER BY ordinal) FROM m46.xlsx_dry_expected_occurrence WHERE fixture_id=c.fixture_id))
              FROM m46.xlsx_dry_corpus c JOIN m46.fixture_corpus n USING(sha,size_bytes)
              WHERE c.fixture_id='{recipe}' AND c.enabled AND c.generation=2
                AND n.profile='NEGATIVE-SCAN-1' AND n.enabled AND n.generation=2;
            """),
                128 * 1024,
            )
            check(canonical(row) == canonical(f), "seed metadata/source oracle mismatch")
        if generated is not None:
            check(
                type(generated) is list and len(generated) == 3,
                "missing credentialless fixture inventory",
            )
            for g, f in zip(generated, expected, strict=True):
                check(
                    type(g) is dict
                    and set(g) == set(f) | {"source_b64"}
                    and canonical({k: g[k] for k in f}) == canonical(f),
                    "credentialless fixture mismatch",
                )
                src = base64.b64decode(g["source_b64"], validate=True)
                check(
                    len(src) == f["originalSize"] and digest(src) == f["originalSha256"],
                    "generated source seal mismatch",
                )
        counts = parse(
            self.sql("""
          SELECT jsonb_build_object('corpus',(SELECT count(*) FROM m46.xlsx_dry_corpus),
            'members',(SELECT count(*) FROM m46.xlsx_dry_expected_member),
            'occurrences',(SELECT count(*) FROM m46.xlsx_dry_expected_occurrence),
            'legacy',(SELECT count(*) FROM m46.fixture_corpus),
            'baseline',(SELECT count(*) FROM m46.fixture_corpus n
              WHERE NOT EXISTS(SELECT 1 FROM m46.xlsx_dry_corpus c WHERE (c.sha,c.size_bytes)=(n.sha,n.size_bytes))
                AND n.enabled AND n.generation=1))
        """)
        )
        check(
            counts == {"corpus": 3, "members": 20, "occurrences": 96, "legacy": 6, "baseline": 3},
            "unexpected seed cardinality",
        )
        legacy = parse(
            self.sql("""
          SELECT jsonb_agg(jsonb_build_object('sha',encode(n.sha,'hex'),'size',size_bytes,'profile',profile) ORDER BY encode(n.sha,'hex'))
          FROM m46.fixture_corpus n WHERE NOT EXISTS(SELECT 1 FROM m46.xlsx_dry_corpus c WHERE (c.sha,c.size_bytes)=(n.sha,n.size_bytes))
        """)
        )
        baseline = [
            {"sha": digest(b), "size": len(b), "profile": p}
            for b, p in (
                (b"sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n", "CSV-ASCII-1"),
                (b"sku,quantity,unit\nMX19,not-a-number,pcs\n", "CSV-ASCII-1"),
                (b'sku,quantity,unit\n"MX18",1.25,pcs\n', "NEGATIVE-SCAN-1"),
            )
        ]
        check(legacy == sorted(baseline, key=lambda f: f["sha"]), "bootstrap corpus changed")
        self.ledger["baselineVerified"] = True
        self.save()
        self.observed(
            "independent owner seed readback: exact 3 originals, 20 members, 96 occurrences and unchanged bootstrap corpus"
        )

    def bounded(
        self,
        args,
        *,
        data=None,
        limit=96 * 1024,
        deadline=None,
        compose_config=False,
        http_mode=None,
    ):
        # Evidence only. Read raw bytes before decoding; stderr is never retained.
        # A local Docker exec client can die before its process inside the owned
        # service; full trial failure still removes the exact owned container.
        stop = deadline if deadline is not None else time.monotonic() + 15
        # The only operation needing Compose interpolation is the exact read-only
        # candidate configuration inspection. All other bounded evidence/worker
        # invocations retain the existing clean client without any extra env.
        environment = self.client
        if http_mode is not None:
            check(
                http_mode in HTTP_STAGES
                and not compose_config
                and args
                == [
                    "exec",
                    "-i",
                    self.service("m46-api"),
                    "node",
                    "/app/m46-xlsx-db-http.mjs",
                    http_mode,
                ]
                and type(data) is bytes
                and limit == 8192,
                "unexpected bounded HTTP invocation",
            )
        if compose_config:
            check(
                args == self.compose[1:] + ["config", "--format", "json"]
                and data is None
                and limit == 1000000,
                "unexpected bounded Compose invocation",
            )
            environment = {
                **self.client,
                **{k: v for k, v in self.env.items() if k.startswith("M46_")},
            }
        with tempfile.TemporaryFile() as inp:
            if data is not None:
                check(
                    type(data) is bytes and len(data) <= 128 * 1024, "oversized fixed command input"
                )
                inp.write(data)
                inp.seek(0)
            with subprocess.Popen(
                [self.binary, *args],
                cwd=base.ROOT,
                env=environment,
                stdin=inp,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                close_fds=True,
            ) as proc:
                try:
                    out = _read_output(proc, stop, limit)
                    code = proc.wait(timeout=_remaining(stop))
                    if code != 0 and http_mode is not None:
                        raise Error(http_failure(http_mode, out))
                    check(code == 0, "bounded operation refused")
                    return out.decode("utf-8").strip()
                finally:
                    if proc.poll() is None:
                        proc.kill()

    def owner_query(self, query, stop, limit=256 * 1024):
        # Independent TCP/local DB backend in the owned DB container. No raw
        # role connection, stdout logs or lease secrets are used for readback.
        return self.bounded(
            [
                "exec",
                "-i",
                self.service("m46-postgres"),
                "psql",
                "-X",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "postgres",
                "-d",
                "stdu_m46_isolated",
                "-Atq",
            ],
            data=("SET statement_timeout='3500ms'; SET lock_timeout='1500ms';\n" + query).encode(
                "ascii"
            ),
            limit=limit,
            deadline=stop,
        )

    def sql(self, statement, timeout=15):
        return self.owner_query(statement, time.monotonic() + timeout)

    def http(self, mode, body):
        check(mode in ("upload", "deny"), "invalid exact HTTP action")
        return self.bounded(
            ["exec", "-i", self.service("m46-api"), "node", "/app/m46-xlsx-db-http.mjs", mode],
            data=canonical(body),
            limit=8192,
            deadline=time.monotonic() + 75,
            http_mode=mode,
        )

    def upload(self, fixture):
        result = parse(
            self.http(
                "upload", {"fixture_id": fixture["fixtureId"], "source_b64": fixture["source_b64"]}
            ),
            8192,
        )
        check(
            set(result) == {"reference", "intentId", "sha", "size"}
            and REF.fullmatch(result["reference"])
            and UUID.fullmatch(result["intentId"])
            and (result["sha"], result["size"])
            == (fixture["originalSha256"], fixture["originalSize"]),
            "actual HTTP public receipt mismatch",
        )
        r = parse(
            self.sql(f"""
          SELECT jsonb_build_object('documentId',d.id,'inquiryId',d.inquiry_id,'intentId',d.upload_intent_id,
             'jobId',j.id,'sha',encode(d.sha256,'hex'),'size',d.size_bytes)
          FROM public.inquiry_source_document d JOIN public.inquiry i ON i.id=d.inquiry_id
          JOIN public.inquiry_upload_intent ui ON ui.id=d.upload_intent_id AND ui.inquiry_id=d.inquiry_id
          JOIN public.inquiry_source_document_scan_job j ON j.source_document_id=d.id
          WHERE i.public_reference='{result["reference"]}' AND ui.id='{result["intentId"]}'
            AND d.detected_mime_type='{MIME}' AND d.original_filename='{fixture["fixtureId"]}.xlsx'
            AND ui.state='CONSUMED' AND ui.declared_mime_type='{MIME}' AND ui.declared_size_bytes=d.size_bytes
            AND ui.expected_sha256=d.sha256 AND j.source_sha256=d.sha256 AND j.source_size_bytes=d.size_bytes
            AND j.source_storage_key=d.storage_key AND d.safety_state='QUARANTINED'
            AND j.status='PENDING' AND j.version=1 AND j.attempt_count=0
            AND j.lease_token_hash IS NULL AND j.lease_expires_at IS NULL;
        """)
        )
        check(
            set(r) == {"documentId", "inquiryId", "intentId", "jobId", "sha", "size"}
            and all(UUID.fullmatch(r[k]) for k in ("documentId", "inquiryId", "intentId", "jobId"))
            and r["intentId"] == result["intentId"]
            and (r["sha"], r["size"]) == (result["sha"], result["size"]),
            "actual source/job/private intent fence missing",
        )
        return {k: r[k] for k in ("documentId", "inquiryId", "intentId", "jobId")}

    def raw_verifier(self, identity):
        doc, job = identity["documentId"], identity["jobId"]
        self.assert_target()
        # The preliminary budget covers acquiring the immutable DB deadline.
        initial_stop = time.monotonic() + 175
        argv = [
            self.binary,
            "exec",
            self.service("m46-xlsx-raw"),
            "node",
            "dist/scan-worker/m46-xlsx-dry-raw.js",
            doc,
        ]
        with subprocess.Popen(
            argv,
            cwd=base.ROOT,
            env=self.client,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            close_fds=True,
        ) as raw:
            try:
                # Read only fixed progress markers; never relay raw output.
                prefix = _read_output(
                    raw, initial_stop, 128 * 1024, marker=b"XLSX_DRY_RAW_RECORDED\n"
                )
                lines = prefix.splitlines(keepends=False)
                check(
                    lines
                    == [("XLSX_DRY_CLAIMED " + job).encode("ascii"), b"XLSX_DRY_RAW_RECORDED"],
                    "raw worker marker/claim mismatch",
                )
                started = time.monotonic()
                bound = parse(
                    self.owner_query(
                        f"""
                 SELECT jsonb_build_object(
                    'claimed_ms',floor(extract(epoch from b.claimed_at)*1000)::bigint,
                    'deadline_ms',floor(extract(epoch from least(b.claimed_at+interval '180 seconds',b.lease_expires_at-interval '60 seconds'))*1000)::bigint,
                    'now_ms',floor(extract(epoch from clock_timestamp())*1000)::bigint)
                 FROM m46.xlsx_dry_claim_binding b JOIN m46.xlsx_dry_raw_evidence r USING(job_id,job_version)
                 WHERE b.document_id='{doc}' AND b.job_id='{job}' AND r.observation->>'complete_trailer'='true';
                """,
                        initial_stop,
                    ),
                    8192,
                )
                check(
                    set(bound) == {"claimed_ms", "deadline_ms", "now_ms"}
                    and all(type(v) is int for v in bound.values())
                    and bound["deadline_ms"] == bound["claimed_ms"] + 180000
                    and bound["now_ms"] >= bound["claimed_ms"],
                    "bound DB absolute job deadline missing",
                )
                # Conservative: subtract the full readback round-trip from the
                # same DB deadline, not an independent fresh per-process timer.
                stop = min(initial_stop, started + (bound["deadline_ms"] - bound["now_ms"]) / 1000)
                check(
                    _remaining(stop) > 3,
                    "no time left for independent proof and committed readback",
                )
                out = self.bounded(
                    [
                        "exec",
                        self.service("m46-xlsx-verifier"),
                        "python",
                        "-I",
                        "-B",
                        "/opt/m46/services/m46-xlsx-evaluation/db_verify/parent.py",
                        doc,
                    ],
                    limit=256,
                    deadline=stop - 2,
                )
                check(out == "XLSX_DRY_VERIFIER_RECORDED", "independent actual verifier refused")
                raw_body = _read_output(raw, stop, 128 * 1024 - len(prefix))
                check(
                    raw.wait(timeout=_remaining(stop)) == 0,
                    "raw closing current evidence pair refused",
                )
                check(
                    raw_body.endswith(b"\n") and raw_body.count(b"\n") == 1,
                    "missing unique receipt from raw close",
                )
                return parse(raw_body.decode("ascii"), 128 * 1024), stop, bound
            finally:
                if raw.poll() is None:
                    raw.kill()

    def readback(self, fixture, identity, raw_receipt, stop, bound):
        doc, job = identity["documentId"], identity["jobId"]
        current = parse(
            self.owner_query(
                f"""
          SELECT jsonb_build_object('receipt',q.receipt,'receiptSha',encode(q.receipt_sha,'hex'),
            'raw',r.observation,'rawSha',encode(r.body_sha,'hex'),'verifier',v.candidate,'verifierSha',encode(v.body_sha,'hex'),
            'manifestSha',encode(v.manifest_sha,'hex'),'snapshotText',c.snapshot_text,'snapshotSha',encode(c.snapshot_sha,'hex'),
            'rawProducer',r.producer,'verifierProducer',v.producer,'challengeProducer',c.producer,
            'rawAfter',r.probe_after_ms,'verifierAfter',v.probe_after_ms,'healthAfter',h.probe_after_ms,
            'claimScanner',jsonb_build_object('health_epoch',b.health_epoch,'scanner_instance',b.scanner_instance,
             'scanner_engine',b.engine,'scanner_db_version',b.db_version,
             'scanner_db_date',to_char(b.db_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
             'scanner_fingerprint',encode(b.fingerprint,'hex'),'negative_generation',b.negative_generation,
             'corpus_generation',b.corpus_generation),
            'observed_ms',floor(extract(epoch from clock_timestamp())*1000)::bigint,
            'facts', b.installation_run='{self.installation_run}'::uuid AND b.mode='GENUINE'
            AND b.job_id=j.id AND b.document_id=d.id AND b.inquiry_id=d.inquiry_id AND d.inquiry_id='{identity["inquiryId"]}'::uuid
            AND b.upload_intent_id=ui.id AND d.upload_intent_id=ui.id AND ui.id='{identity["intentId"]}'::uuid
            AND b.fixture_id='{fixture["fixtureId"]}' AND b.sha=d.sha256 AND b.sha=j.source_sha256 AND ui.expected_sha256=b.sha
            AND b.storage_key=d.storage_key AND b.storage_key=j.source_storage_key
            AND b.size_bytes=d.size_bytes AND b.size_bytes=j.source_size_bytes AND b.size_bytes=ui.declared_size_bytes
            AND ui.state='CONSUMED' AND d.detected_mime_type='{MIME}' AND ui.declared_mime_type='{MIME}'
            AND d.original_filename='{fixture["fixtureId"]}.xlsx'
            AND j.status='STOPPED' AND j.failure_code='ENCRYPTED_OR_UNSCANNABLE' AND d.safety_state='SCAN_ERROR'
            AND j.version=b.job_version+1 AND j.completed_job_version=b.job_version AND j.completed_lease_token_hash=b.lease_hash
            AND j.lease_token_hash IS NULL AND j.lease_expires_at IS NULL AND j.attempt_count=1
            AND n.enabled AND n.generation=b.negative_generation AND x.enabled AND x.generation=b.corpus_generation
            AND b.health_epoch=h.epoch AND b.scanner_instance=h.instance AND b.fingerprint=h.fingerprint AND h.ready
            AND h.probe_after_ms>greatest(r.probe_after_ms,v.probe_after_ms)
            AND h.observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp()
            AND h.probe_after_ms BETWEEN floor(extract(epoch from clock_timestamp())*1000)::bigint-5000 AND floor(extract(epoch from clock_timestamp())*1000)::bigint,
            'claimAudit', (SELECT jsonb_agg(jsonb_build_object('id',a.id,'request',a.request_id,'outcome',a.outcome,'reason',a.reason_code,'changes',a.changes,'actor',a.actor_kind,'label',a.operator_label,'entityType',a.entity_type))
               FROM public.audit_event a WHERE a.entity_id=j.id AND a.action='inquiry.document.scan_job_control_changed'),
            'closeAudit', (SELECT jsonb_agg(jsonb_build_object('id',a.id,'request',a.request_id,'outcome',a.outcome,'reason',a.reason_code,'changes',a.changes,'actor',a.actor_kind,'label',a.operator_label,'entityType',a.entity_type))
               FROM public.audit_event a WHERE a.entity_id=d.id AND a.action='inquiry.document.scan_state_changed'))
          FROM m46.xlsx_dry_claim_binding b JOIN m46.xlsx_dry_raw_evidence r USING(job_id,job_version)
          JOIN m46.xlsx_dry_verifier_evidence v USING(job_id,job_version)
          JOIN m46.xlsx_dry_challenge c USING(job_id,job_version) JOIN m46.xlsx_dry_receipt q USING(job_id,job_version)
          JOIN public.inquiry_source_document_scan_job j ON j.id=b.job_id JOIN public.inquiry_source_document d ON d.id=b.document_id
          JOIN public.inquiry_upload_intent ui ON ui.id=b.upload_intent_id
          JOIN m46.fixture_corpus n ON n.sha=b.sha AND n.size_bytes=b.size_bytes AND n.profile='NEGATIVE-SCAN-1'
          JOIN m46.xlsx_dry_corpus x ON x.fixture_id=b.fixture_id CROSS JOIN m46.xlsx_dry_health h
          WHERE b.document_id='{doc}' AND b.job_id='{job}' AND h.singleton;
        """,
                stop,
            ),
            256 * 1024,
        )
        receipt, raw, ver = current["receipt"], current["raw"], current["verifier"]
        check(
            type(receipt) is dict and set(receipt) == RECEIPT_KEYS,
            "receipt keys outside approved evidence",
        )
        check(
            current["facts"] is True and receipt == raw_receipt and time.monotonic() < stop,
            "committed exact owner readback refused",
        )
        observed_ms = current["observed_ms"]
        check(
            type(observed_ms) is int
            and receipt["claimed_ms"] == bound["claimed_ms"]
            and receipt["deadline_ms"] == bound["deadline_ms"]
            and receipt["closed_at_ms"] <= observed_ms < bound["deadline_ms"],
            "independent committed readback missed original DB deadline",
        )
        for field, value in {
            "schema": "m46-xlsx-literal-db-dry-receipt-v1",
            "authority": "NONE",
            "profile": PROFILE,
            "policy": "spec-processing-v1",
            "positiveAdmission": False,
            "databaseProof": True,
            "genuineScannerEvidence": True,
            "mode": "GENUINE",
            "installation_run": self.installation_run,
            "document_id": doc,
            "job_id": job,
            "inquiry_id": identity["inquiryId"],
            "upload_intent_id": identity["intentId"],
            "fixture_id": fixture["fixtureId"],
            "source_sha256": fixture["originalSha256"],
            "source_size": fixture["originalSize"],
            "source_mime": MIME,
            "manifest_sha256": fixture["manifestSha256"],
            "projection_sha256": fixture["projectionSha256"],
            "occurrence_inventory_sha256": fixture["occurrenceInventorySha256"],
            "job_status": "STOPPED",
            "source_state": "SCAN_ERROR",
            "old_job_version": 1,
            "completed_job_version": 2,
            "current_job_version": 3,
        }.items():
            check(
                canonical(receipt[field]) == canonical(value),
                "receipt field disagrees with source/job/mode",
            )
        check(
            receipt["receipt_sha256"]
            == current["receiptSha"]
            == digest(canonical({k: v for k, v in receipt.items() if k != "receipt_sha256"}))
            and receipt["raw_body_sha256"]
            == current["rawSha"]
            == raw["body_sha256"]
            == digest(canonical({k: v for k, v in raw.items() if k != "body_sha256"}))
            and receipt["verifier_body_sha256"]
            == current["verifierSha"]
            == ver["bodySha256"]
            == digest(canonical({k: v for k, v in ver.items() if k != "bodySha256"}))
            and receipt["snapshot_sha256"]
            == current["snapshotSha"]
            == ver["snapshotSha256"]
            == digest(current["snapshotText"].encode("ascii"))
            and canonical(ver["snapshot"]) == current["snapshotText"].encode("ascii")
            and receipt["manifest_sha256"] == current["manifestSha"]
            and canonical(receipt["document"]) == canonical(ver["document"])
            and receipt["calibration"] == ver["calibration"],
            "readback immutable byte/hash evidence mismatch",
        )
        check(
            current["rawProducer"] == DRY_ROLES["raw"][0]
            and current["verifierProducer"]
            == current["challengeProducer"]
            == DRY_ROLES["verifier"][0]
            and raw["complete_trailer"] is True
            and raw["raw_reply"] == receipt["raw_reply"] == receipt["document"]["originalReply"]
            and raw["raw_signature"]
            == receipt["raw_signature"]
            == receipt["document"]["originalSignature"]
            and raw["scanner_instance"]
            == receipt["scanner_instance"]
            == receipt["document"]["instance"]
            and raw["probe_after_ms"] == current["rawAfter"]
            and receipt["document"]["probeAfterMs"] == current["verifierAfter"]
            and current["healthAfter"] > max(current["rawAfter"], current["verifierAfter"]),
            "actual original and independent verifier resource/reply mismatch",
        )
        check(
            canonical(current["claimScanner"])
            == canonical(
                {
                    k: receipt[k]
                    for k in (
                        "health_epoch",
                        "scanner_instance",
                        "scanner_engine",
                        "scanner_db_version",
                        "scanner_db_date",
                        "scanner_fingerprint",
                        "negative_generation",
                        "corpus_generation",
                    )
                }
            ),
            "receipt differs from actual claim scanner/generation identity",
        )
        check(
            current["claimAudit"]
            == [
                {
                    "id": receipt["claim_audit_id"],
                    "request": receipt["claim_request"],
                    "outcome": "SUCCESS",
                    "reason": "SCAN_ATTEMPT_CLAIMED",
                    "actor": "OPERATOR",
                    "label": "inquiry-scanner-worker",
                    "entityType": "InquirySourceDocumentScanJob",
                    "changes": {"version": 2},
                }
            ]
            and current["closeAudit"]
            == [
                {
                    "id": receipt["close_audit_id"],
                    "request": receipt["close_request"],
                    "outcome": "FAILURE",
                    "reason": "INTERNAL_ERROR",
                    "actor": "OPERATOR",
                    "label": "inquiry-scanner-worker",
                    "entityType": "InquirySourceDocument",
                    "changes": {
                        "previousState": "QUARANTINED",
                        "state": "SCAN_ERROR",
                        "version": 3,
                    },
                }
            ],
            "exact legacy audit rows absent/duplicated/wrong",
        )
        # Host-side projection verifies every member's *full* physical metadata
        # and every distinct occurrence independently; original checker then
        # validates the compact form, exact numbering/signatures and all 3 epochs.
        document = receipt["document"]
        check(
            canonical([document["pingId"], document["startVersionId"], document["terminalEof"]])
            == canonical([1, 2, True]),
            "session terminal proof absent",
        )
        check(len(document["members"]) == len(fixture["members"]), "member count changed")
        for actual, expected in zip(document["members"], fixture["members"], strict=True):
            check(
                set(actual) == set(expected) | {"streamId", "scannerReply", "signature"}
                and canonical({k: actual[k] for k in expected}) == canonical(expected),
                "physical member inventory changed",
            )
        check(len(document["occurrences"]) == 32, "occurrence coverage changed")
        for actual, expected in zip(document["occurrences"], fixture["occurrences"], strict=True):
            check(
                set(actual) == set(expected) | {"streamId", "scannerReply", "signature"}
                and canonical({k: actual[k] for k in expected}) == canonical(expected),
                "occurrence identity changed",
            )
        self.observed(
            "actual independent timely committed negative receipt verified for "
            + fixture["fixtureId"]
        )
        return receipt, {
            "fixture_id": fixture["fixtureId"],
            "receipt_sha256": receipt["receipt_sha256"],
            "observed_ms": observed_ms,
            "observed_before_deadline": True,
            "raw_body_sha256": receipt["raw_body_sha256"],
            "verifier_body_sha256": receipt["verifier_body_sha256"],
            "snapshot_sha256": receipt["snapshot_sha256"],
            "job_audit_exact": True,
        }

    def no_positive(self):
        check(
            all(
                self.sql("SELECT count(*) FROM m46." + t + ";") == "0"
                for t in (
                    "profile_proof",
                    "qualified_source",
                    "processing_grant",
                    "extraction_run",
                    "extraction_result",
                    "extraction_candidate",
                )
            )
            and self.sql(
                "SELECT count(*) FROM public.inquiry_source_document WHERE safety_state='CLEAN';"
            )
            == "0",
            "unexpected positive authority/extraction",
        )
        return True

    def validate_component_observations(self, receipts):
        docs = []
        for r in receipts:
            d = {
                k: v
                for k, v in r["document"].items()
                if k not in ("pingId", "startVersionId", "terminalEof")
            }
            d["members"] = [
                {
                    k: m[k]
                    for k in (
                        "index",
                        "path",
                        "decodedSize",
                        "decodedSha256",
                        "streamId",
                        "scannerReply",
                        "signature",
                    )
                }
                for m in d["members"]
            ]
            docs.append(d)
        oracle.check_documents(
            {
                "profile": PROFILE,
                "authority": "NONE",
                "databaseProof": False,
                "positiveAdmission": False,
                "result": oracle.OBSERVED,
                "documents": docs,
                "calibration": receipts[-1]["calibration"],
            },
            int(time.time() * 1000),
            oracle.OBSERVED,
        )
        check(
            all(r["calibration"] is None for r in receipts[:2]),
            "ancillary control attached to ordinary receipt",
        )

    def networkless_private_tests(self):
        # This is the exact independently built DB evaluator image, with no
        # DB/monitor credential, no file source mount, and network_mode:none.
        # All success markers require the precise reviewed group with no skips.
        self.attest()
        command = (
            "import io,platform,pyexpat,sys,unittest,zlib; "
            "assert (platform.python_version(),pyexpat.EXPAT_VERSION,zlib.ZLIB_RUNTIME_VERSION)"
            "==('3.12.16','expat_2.9.0','1.2.13'); "
            "sys.path.insert(0,'/opt/m46/services/m46-xlsx-evaluation'); "
            "suite=unittest.TestLoader().loadTestsFromName('db_verify.test_private'); "
            "result=unittest.TextTestRunner(stream=io.StringIO()).run(suite); "
            "assert result.wasSuccessful() and result.testsRun==8 and not (result.skipped or "
            "result.expectedFailures or result.unexpectedSuccesses); "
            "print('XLSX_DB_PRIVATE_TESTS:8')"
        )
        result = self.bounded(
            ["exec", self.service("m46-xlsx-fixtures"), "python", "-I", "-B", "-c", command],
            limit=256,
            deadline=time.monotonic() + 80,
        )
        check(
            result == "XLSX_DB_PRIVATE_TESTS:8",
            "pinned networkless DB verifier controls incomplete",
        )
        self.observed(
            "exact pinned networkless XLSX DB verifier tests 8/8, no skips and no authority"
        )

    def genuine(self):
        self.start("m46-postgres", "m46-redis", "m46-signatures", "m46-xlsx-fixtures")
        self.healthy("m46-postgres", 75)
        self.start("m46-init")
        self.finish("m46-init", 250)
        self.confirmed_installation()
        self.networkless_private_tests()
        expected = self.expected_fixtures()
        generated = parse(
            self.bounded(
                [
                    "exec",
                    self.service("m46-xlsx-fixtures"),
                    "python",
                    "-I",
                    "-B",
                    "/opt/m46/generate.py",
                ],
                limit=128 * 1024,
                deadline=time.monotonic() + 30,
            ),
            128 * 1024,
        )
        self.verify_seed(expected, generated)
        self.login_acl()
        self.finish("m46-signatures", 420)
        marker = self.sig / ".m46-update-ok"
        check(
            marker.is_file()
            and not marker.is_symlink()
            and 0 <= time.time() - int(marker.read_text().strip()) < 3600,
            "fresh official signature marker missing",
        )
        self.start("m46-clamd")
        self.healthy("m46-clamd", 180)
        self.attest(require_running_scanner=True)
        self.start("m46-api", "m46-xlsx-monitor", "m46-xlsx-raw", "m46-xlsx-verifier")
        self.attest(require_running_scanner=True)
        self.wait_ready_api()
        self.wait_sql(
            "SELECT count(*) FROM m46.xlsx_dry_health WHERE singleton AND ready AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();",
            "1",
            timeout=40,
            description="real dedicated monitor readiness",
        )
        receipts, readbacks = [], []
        for fixture in generated:
            identity = self.upload(fixture)
            candidate, stop, bound = self.raw_verifier(identity)
            receipt, readback = self.readback(fixture, identity, candidate, stop, bound)
            denial = parse(
                self.http("deny", {k: identity[k] for k in ("documentId", "inquiryId")}), 8192
            )
            check(
                exact_http_denial(denial),
                "actual staff/guest download or processing denial missing",
            )
            readback.update(no_positive=self.no_positive(), staff_denied=True, guest_denied=True)
            receipts.append(receipt)
            readbacks.append(readback)
        self.validate_component_observations(receipts)
        check(
            self.sql("SELECT count(*) FROM m46.xlsx_dry_receipt;") == "3"
            and self.sql(
                "SELECT coalesce(sum(jsonb_array_length(candidate->'document'->'members')),0) FROM m46.xlsx_dry_verifier_evidence;"
            )
            == "20"
            and self.sql(
                "SELECT coalesce(sum(jsonb_array_length(candidate->'document'->'occurrences')),0) FROM m46.xlsx_dry_verifier_evidence;"
            )
            == "96"
            and self.sql("SELECT count(*) FROM public.inquiry_source_document;") == "3"
            and self.no_positive(),
            "lost/excess receipt, physical observation or unexpected positive authority",
        )
        self.ledger.update(
            receipts=receipts,
            ownerReadback=readbacks,
            documents=3,
            decoded_members=20,
            occurrences=96,
            databaseProof=True,
            result="PASS_SEALED_XLSX_LITERAL_DB_DRY_NO_AUTHORITY",
        )
        self.observed(
            "three actual no-authority receipts, 20 decoded members and 96 occurrences, exact E20 detection and real staff guest denial"
        )

    def controlled(self):
        self.start("m46-postgres")
        self.healthy("m46-postgres", 75)
        self.start("m46-init")
        self.finish("m46-init", 250)
        self.confirmed_installation()
        check(
            self.sql("SELECT count(*) FROM public.inquiry_source_document;") == "0"
            and self.sql("SELECT count(*) FROM m46.xlsx_dry_claim_binding;") == "0",
            "controlled setup not fresh",
        )
        self.verify_seed(self.expected_fixtures())
        self.login_acl()
        self.start("m46-xlsx-control")
        self.attest()
        self.finish("m46-xlsx-control", 360)
        logs = self.bounded(["logs", self.service("m46-xlsx-control")], limit=16384)
        # Controlled probe emits one compact, closed, explicit synthetic-only
        # result. Never accept a GENUINE receipt or scanner evidence here.
        control = parse(logs, 16384)
        check(
            type(control) is dict
            and set(control) == {"mode", "genuineScannerEvidence", "installation_run", "checks"}
            and control["mode"] == "CONTROLLED"
            and control["genuineScannerEvidence"] is False
            and control["installation_run"] == self.installation_run
            and type(control["checks"]) is dict
            and 29 <= len(control["checks"]) <= 100
            and all(
                type(k) is str and re.fullmatch(r"[a-zA-Z][a-zA-Z0-9]{0,80}", k) and v is True
                for k, v in control["checks"].items()
            ),
            "controlled SQL matrix completion missing",
        )
        self.ledger["controlChecks"] = control
        check(self.no_positive(), "controlled matrix minted authority")
        self.ledger["result"] = "PASS_CONTROLLED_XLSX_LITERAL_DB_CONTRACT_ONLY"
        self.observed(
            "separate fresh controlled PostgreSQL contract matrix passed; no scanner evidence claimed"
        )

    def test(self):
        (self.genuine if self.mode == "genuine" else self.controlled)()

    def clean(self):
        # Base ledger recovers partial owned images. Order derived XLSX before
        # its exact built base; never delete shared pulled base images or volumes.
        self.assert_target()
        for intent in self.ledger["creation_intents"]:
            if intent["kind"] != "build":
                continue
            tag = intent["identity"]
            if tag not in self.images and base.run(
                ["docker", "image", "ls", "--format", "{{.ID}}", tag]
            ):
                image = self.get("image", tag)
                check(
                    image["Config"].get("Labels", {}).get(base.LABEL) == self.id,
                    "ambiguous build result",
                )
                self.images[tag] = image["Id"]
                self.ledger["images"][tag] = image["Id"]
                self.save()
        self.images = dict(reversed(list(self.images.items())))
        super().clean()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--genuine", action="store_true")
    modes.add_argument("--controlled", action="store_true")
    options = parser.parse_args()
    mode = "genuine" if options.genuine else "controlled"
    check(
        (
            os.environ.get("GITHUB_ACTIONS") == "true"
            and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
        )
        or os.environ.get("M46_DISPOSABLE_VM") == "isolated-synthetic-only",
        "requires expressly selected disposable VM or GitHub-hosted runner",
    )
    with tempfile.TemporaryDirectory(
        prefix="stdu-xlsx-db-client-" + mode + "-", dir="/tmp"
    ) as scratch:
        _run_trial(mode, Path(scratch))


def _run_trial(mode, scratch):
    client, binary = establish_client(scratch)
    context, revision = committed_source(scratch)
    base.ROOT = context
    base.SERVICES = GENUINE if mode == "genuine" else CONTROL
    base.NETS = (
        {"m46-db", "m46-cache", "m46-stream", "m46-scan", "m46-signature-egress"}
        if mode == "genuine"
        else {"m46-db"}
    )
    base.FILES = (
        [
            context / "infra/isolated-clam/compose.yaml",
            context / "infra/compose/compose.m46-ci-overrides.yaml",
            context / "infra/compose/compose.m46-xlsx-db-dry.yaml",
        ]
        if mode == "genuine"
        else [context / "infra/compose/compose.m46-xlsx-db-control.yaml"]
    )
    trial = XlsxTrial(mode, client, binary, revision)

    def interrupt(*_):
        raise Error("XLSX trial interrupted")

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt)
    try:
        trial.begin()
        trial.test()
    finally:
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, signal.SIG_IGN)
        try:
            trial.clean()
        except BaseException:
            trial.ledger["cleanup"] = "BLOCKED"
            trial.save()
            raise
        finally:
            print(
                "XLSX DB RESOURCE REPORT: "
                + json.dumps(
                    {
                        k: v
                        for k, v in trial.ledger.items()
                        if k not in ("receipts", "ownerReadback")
                    },
                    separators=(",", ":"),
                ),
                flush=True,
            )


if __name__ == "__main__":
    try:
        main()
    except (
        Error,
        OSError,
        subprocess.SubprocessError,
        ValueError,
        KeyError,
        TypeError,
        AssertionError,
    ) as e:
        print(
            "XLSX DB trial failed: "
            + (
                str(e)
                if isinstance(e, Error) and re.fullmatch(r"[A-Za-z0-9_ .:/-]{1,160}", str(e))
                else type(e).__name__
            ),
            file=sys.stderr,
        )
        sys.exit(1)
