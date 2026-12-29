"""Mandatory generated-only PDF DB dry proof; separate genuine/control projects.

Uses the already reviewed M4.6 exact-ID resource ledger/cleanup, without changing
that runner or its workflow. No retained Docker volumes, production services,
real uploads, authority or caller-supplied fixture bytes. The separately hosted
controlled DB matrix is never a genuine scanner observation.
"""

import argparse
import base64
import hashlib
import importlib.util
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MOD = importlib.util.spec_from_file_location(
    "m46_resource_ledger", ROOT / "scripts/m46-owned-run.py"
)
base = importlib.util.module_from_spec(MOD)
MOD.loader.exec_module(base)
Error, check = base.Error, base.check
UUID = re.compile(
    r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"
)
REF = re.compile(r"inq-[a-f0-9]{24}")
HEX = re.compile(r"[a-f0-9]{64}")
CASES = {
    "pdf-text-1-two-pages-v1": (
        967,
        "93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1",
        2,
        2,
    ),
    "pdf-text-1-sixteen-pages-v1": (
        8351,
        "4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50",
        16,
        32,
    ),
}
ISOLATED = {
    "M46_ISOLATED_SCAN": "v1",
    "APP_ENV": "development",
    "NODE_ENV": "test",
    "M46_PDF_DB_DRY": "synthetic-observation-only",
}
GENUINE = {
    "m46-postgres",
    "m46-redis",
    "m46-init",
    "m46-api",
    "m46-signatures",
    "m46-clamd",
    "m46-pdf-monitor",
    "m46-pdf-raw",
    "m46-pdf-verifier",
    "m46-pdf-fixtures",
}
CONTROL = {"m46-postgres", "m46-init", "m46-pdf-control"}
NETWORKS = {
    "m46-postgres": {"m46-db"},
    "m46-redis": {"m46-cache"},
    "m46-init": {"m46-db"},
    "m46-api": {"m46-db", "m46-cache", "m46-stream"},
    "m46-signatures": {"m46-signature-egress"},
    "m46-clamd": {"m46-scan"},
    "m46-pdf-monitor": {"m46-db", "m46-scan"},
    "m46-pdf-raw": {"m46-db", "m46-scan", "m46-stream"},
    "m46-pdf-verifier": {"m46-db", "m46-scan"},
    "m46-pdf-fixtures": set(),
    "m46-pdf-control": {"m46-db"},
}
DRY_ROLES = {
    "raw": ("stdu_m46_pdf_scan_test", "M46_PDF_RAW_PASSWORD"),
    "verifier": ("stdu_m46_pdf_verifier_test", "M46_PDF_DB_VERIFIER_PASSWORD"),
    "monitor": ("stdu_m46_pdf_monitor_test", "M46_PDF_MONITOR_PASSWORD"),
}


def digest(value):
    return hashlib.sha256(value).hexdigest()


def canonical(value):
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True
    ).encode("ascii")


def unique(pairs):
    result = {}
    for key, value in pairs:
        check(key not in result, "duplicate JSON key")
        result[key] = value
    return result


def parse(value, maximum=131072):
    check(len(value.encode("utf-8")) <= maximum, "oversize bounded synthetic proof")
    return json.loads(value, object_pairs_hook=unique)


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
        extra = (
            {}
            if env is None
            else {k: v for k, v in env.items() if k.startswith("M46_")}
        )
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
        info = parse(
            isolated_run(["docker", "info", "--format", "{{json .}}"]), 1000000
        )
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
    rev = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=ROOT, text=True
    ).strip()
    check(re.fullmatch(r"[a-f0-9]{40}", rev), "invalid committed revision")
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


class PdfTrial(base.Trial):
    def __init__(self, mode, client, binary, revision):
        self.mode, self.client, self.binary = mode, client, binary
        super().__init__()
        self.ledger["mode"] = mode
        self.ledger["source_commit"] = revision
        self.ledger["authority"] = "NONE"
        self.ledger["documents"] = 0
        self.ledger["decoded_streams"] = 0
        self.ledger["evidence"] = (
            "GENUINE_PDF_DRY_ONLY" if mode == "genuine" else "CONTROLLED_DB_ONLY"
        )
        required = {"BUILD", "PDF", "PDF_DB"} | (
            {"API", "CLAM"} if mode == "genuine" else set()
        )
        self.owned_tags = {
            k: f"{self.project}-{k.lower().replace('_', '-')}:trial" for k in required
        }
        for k, tag in self.owned_tags.items():
            self.env["M46_" + k + "_IMAGE"] = tag
        for _, name in DRY_ROLES.values():
            self.env[name] = secrets.token_urlsafe(34)
        # Only the real Compose project files selected for this proof; no
        # old CSV/browser service or network is added to either trial.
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

    def expected_env(self, service):
        e = self.env
        dsn = lambda role, name: (
            f"postgresql://{role}:{e[name]}@m46-postgres/stdu_m46_isolated"
        )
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
        if service == "m46-pdf-fixtures":
            return {"HOME": "/tmp"}
        if service == "m46-init":
            return {
                **ISOLATED,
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
                    {"M46_PDF_DB_CONTRACT_TEST": "controlled-db-only"}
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
            "M46_PDF_RAW_DATABASE_URL": dsn(*DRY_ROLES["raw"]),
            "M46_PDF_DB_VERIFIER_DATABASE_URL": dsn(*DRY_ROLES["verifier"]),
            "M46_PDF_MONITOR_DATABASE_URL": dsn(*DRY_ROLES["monitor"]),
        }
        if service == "m46-pdf-control":
            return {
                **ISOLATED,
                **role_env,
                "HOME": "/tmp",
                "M46_PDF_DB_CONTRACT_TEST": "controlled-db-only",
                "M46_PDF_PROOF_OWNER_URL": owner,
                "M46_WORKER_DATABASE_URL": dsn(
                    "stdu_m46_scan_test", "M46_SCANNER_PASSWORD"
                ),
                "M46_VERIFIER_DATABASE_URL": dsn(
                    "stdu_m46_verifier_test", "M46_VERIFIER_PASSWORD"
                ),
                "M46_PROCESSOR_DATABASE_URL": dsn(
                    "stdu_m46_processor_test", "M46_PROCESSOR_PASSWORD"
                ),
                "STAFF_DATABASE_URL": dsn("stdu_runtime", "M46_APP_PASSWORD"),
            }
        key = {
            "m46-pdf-raw": "M46_PDF_RAW_DATABASE_URL",
            "m46-pdf-monitor": "M46_PDF_MONITOR_DATABASE_URL",
            "m46-pdf-verifier": "M46_PDF_DB_VERIFIER_DATABASE_URL",
        }[service]
        return {
            **ISOLATED,
            key: role_env[key],
            **({"HOME": "/tmp"} if service == "m46-pdf-verifier" else {}),
        }

    def expected_mounts(self, name):
        if name == "m46-init":
            return {
                "/repo/scripts/" + p: str(base.ROOT / "scripts" / p)
                for p in ("m46-init.mjs", "m46-synthetic.mjs", "m46-pdf-db-init.mjs")
            }
        if name == "m46-api":
            return {
                "/app/m46-pdf-db-http.mjs": str(
                    base.ROOT / "scripts/m46-pdf-db-http.mjs"
                )
            }
        if name == "m46-pdf-fixtures":
            return {
                "/opt/m46/generate.py": str(
                    base.ROOT / "scripts/m46-pdf-db-fixtures.py"
                )
            }
        if name in ("m46-signatures", "m46-clamd"):
            return {"/var/lib/clamav": str(self.sig)}
        return {}

    def inspect_config(self):
        config = parse(
            base.run(self.compose + ["config", "--format", "json"], env=self.env),
            1000000,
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
                and s.get("network_mode")
                == ("none" if name == "m46-pdf-fixtures" else None),
                "unexpected service network",
            )
            check(
                s.get("environment", {}) == self.expected_env(name),
                "unexpected credential/flag in service " + name,
            )
            actual = {}
            for m in s.get("volumes", []):
                check(
                    m["type"] == "bind"
                    and (m.get("read_only") or name == "m46-signatures"),
                    "unexpected writable data mount",
                )
                actual[m["target"]] = m["source"]
            check(actual == self.expected_mounts(name), "unexpected service mount")
            if name in ("m46-pdf-verifier", "m46-pdf-control"):
                check(
                    s.get("platform") == "linux/amd64"
                    and s.get("user") == "65532:65532"
                    and s.get("read_only") is True
                    and s.get("cap_drop") == ["ALL"]
                    and s.get("security_opt") == ["no-new-privileges:true"]
                    and s.get("ipc") == "none"
                    and int(s.get("mem_limit", 0))
                    == int(s.get("memswap_limit", 0))
                    == 512 * 1024**2
                    and float(s.get("cpus", 0)) == 1
                    and s.get("tmpfs")
                    == ["/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777"]
                    and (name != "m46-pdf-verifier" or s.get("pids_limit") == 16),
                    "invalid verifier resource boundary",
                )
            if name == "m46-api":
                check(
                    s["networks"]["m46-stream"].get("aliases") == ["m46-api-stream"],
                    "private API stream alias missing",
                )
        for kind in ("container", "network"):
            check(
                not self.list_ids(
                    kind, "label=com.docker.compose.project=" + self.project
                ),
                "project identity collision",
            )
        check(not any(self.sig.iterdir()), "signature scratch not empty")
        self.config = config
        self.observed(
            "exact private generated-only Compose topology, no published ports or retained volumes"
        )

    def build_pdf(self, role, dockerfile, parent=None):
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
                "reviewed PDF base image changed",
            )
            args += ["--build-arg", "PDF_BASE=" + p]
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
                "reviewed PDF base changed during build",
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
        self.build_pdf("PDF", "services/m46-pdf-profile/Dockerfile")
        self.build_pdf("PDF_DB", "services/m46-pdf-profile/db_verify/Dockerfile", "PDF")
        for s in ("m46-postgres", "m46-redis"):
            if s in base.SERVICES:
                image = self.config["services"][s]["image"]
                self.intent("pull-shared-image", image)
                base.run(["docker", "pull", image], timeout=210)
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
                check(
                    image["Id"] == self.images[config["image"]], "built image changed"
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

    def attest(self):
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
            if name == "m46-pdf-fixtures":
                check(
                    host.get("NetworkMode") == "none"
                    and actual_networks in (set(), {"none"}),
                    "credentialless fixture must have no network",
                )
            else:
                check(
                    actual_networks == {self.project + "_" + n for n in NETWORKS[name]},
                    "actual service network mismatch",
                )
            actual = {
                m["Destination"]: m["Source"]
                for m in x.get("Mounts", [])
                if m["Type"] == "bind"
            }
            check(
                actual == self.expected_mounts(name)
                and all(
                    m["Type"] in ("bind", "tmpfs")
                    and (
                        m["Type"] != "bind"
                        or not m.get("RW")
                        or name == "m46-signatures"
                    )
                    for m in x.get("Mounts", [])
                ),
                "actual data mount mismatch",
            )
            if name in ("m46-pdf-verifier", "m46-pdf-control"):
                check(
                    x["Config"].get("User") == "65532:65532"
                    and host.get("ReadonlyRootfs") is True
                    and host.get("CapDrop") == ["ALL"]
                    and not host.get("CapAdd")
                    and host.get("SecurityOpt") == ["no-new-privileges:true"]
                    and host.get("IpcMode") == "none"
                    and host.get("Memory") == host.get("MemorySwap") == 512 * 1024**2
                    and host.get("NanoCpus") == 1000000000
                    and (name != "m46-pdf-verifier" or host.get("PidsLimit") == 16),
                    "actual verifier resource boundary mismatch",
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
        tables = (
            "pdf_dry_claim_binding",
            "pdf_dry_challenge",
            "pdf_dry_raw_evidence",
            "pdf_dry_verifier_evidence",
            "pdf_dry_receipt",
            "pdf_dry_health",
            "pdf_dry_corpus",
            "pdf_dry_expected_stream",
        )
        funcs = {
            "raw": [
                "m46.pdf_dry_claim(uuid,bytea,uuid)",
                "m46.pdf_dry_record_raw(text)",
                "m46.pdf_dry_close(uuid,integer,bytea,uuid)",
            ],
            "verifier": [
                "m46.pdf_dry_snapshot(uuid)",
                "m46.pdf_dry_record_verifier(text,bigint)",
            ],
            "monitor": [
                "m46.pdf_dry_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint)"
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
                *(
                    f"NOT has_function_privilege(session_user,'{fn}','EXECUTE')"
                    for fn in old
                ),
            ]
            if kind == "raw":
                assertions += [
                    "pg_has_role(session_user,'stdu_scan_worker','MEMBER')",
                    "NOT pg_has_role(session_user,'stdu_scan_worker','USAGE')",
                    "NOT pg_has_role(session_user,'stdu_scan_worker','SET')",
                ]
            sql = (
                "SELECT "
                + " AND ".join(assertions)
                + "; DO $$ BEGIN BEGIN PERFORM 1 FROM m46.pdf_dry_receipt; RAISE EXCEPTION 'UNEXPECTED_READ'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; BEGIN UPDATE m46.pdf_dry_receipt SET receipt=receipt WHERE false; RAISE EXCEPTION 'UNEXPECTED_WRITE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;"
            )
            args = [
                "docker",
                "exec",
                "-i",
                "-e",
                "PGPASSWORD=" + self.env[password],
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
            check(base.run(args, data=sql) == "t", "actual PDF role isolation refused")
        self.observed(
            "actual distinct TCP logins: only scoped dry functions, raw old MEMBER without USAGE/SET/old EXECUTE, all deny direct receipt tables"
        )

    def validate_generated(self, fixtures):
        check(
            type(fixtures) is list and len(fixtures) == 2,
            "fixture inventory not exactly two",
        )
        for f, (fid, (size, sha, pages, streams)) in zip(
            fixtures, CASES.items(), strict=True
        ):
            check(
                set(f)
                == {"fixture_id", "size", "sha", "pages", "source_b64", "manifest"}
                and (f["fixture_id"], f["size"], f["sha"], f["pages"])
                == (fid, size, sha, pages),
                "wrong sealed fixture metadata",
            )
            source = base64.b64decode(f["source_b64"], validate=True)
            check(
                len(source) == size
                and digest(source) == sha
                and len(f["manifest"]) == streams,
                "sealed fixture bytes/manifest mismatch",
            )
            for n, m in enumerate(f["manifest"], 1):
                check(
                    set(m)
                    == {
                        "ordinal",
                        "object_id",
                        "page",
                        "raw_offset",
                        "raw_size",
                        "raw_sha",
                        "decoded_size",
                        "decoded_sha",
                    }
                    and m["ordinal"] == n
                    and all(
                        type(m[k]) is int and m[k] > 0
                        for k in (
                            "ordinal",
                            "object_id",
                            "page",
                            "raw_offset",
                            "raw_size",
                            "decoded_size",
                        )
                    )
                    and HEX.fullmatch(m["raw_sha"])
                    and HEX.fullmatch(m["decoded_sha"])
                    and digest(
                        source[m["raw_offset"] : m["raw_offset"] + m["raw_size"]]
                    )
                    == m["raw_sha"],
                    "independent exact stream coordinates/hash mismatch",
                )
            expected = parse(
                self.sql(
                    f"SELECT jsonb_agg(jsonb_build_object('ordinal',ordinal,'object_id',object_id,'page',page,'raw_offset',raw_offset,'raw_size',raw_size,'raw_sha',encode(raw_sha,'hex'),'decoded_size',decoded_size,'decoded_sha',encode(decoded_sha,'hex')) ORDER BY ordinal) FROM m46.pdf_dry_expected_stream WHERE fixture_id='{fid}';"
                )
            )
            check(
                expected == f["manifest"],
                "actual DB sealed inventory differs from independent source recipe",
            )
        self.observed(
            "independent generated source exactly 967/8351 bytes, SHA and all 34 physical member metadata match sealed DB corpus"
        )

    def http(self, mode, body):
        result = subprocess.run(
            [
                self.binary,
                "exec",
                "-i",
                self.service("m46-api"),
                "node",
                "/app/m46-pdf-db-http.mjs",
                mode,
            ],
            input=json.dumps(body),
            text=True,
            capture_output=True,
            env=self.client,
            cwd=base.ROOT,
            timeout=75,
            check=False,
        )
        if result.returncode:
            safe = [
                x
                for x in result.stderr.splitlines()
                if re.fullmatch(r"PDF_HTTP_STAGE:[a-z-]+:[A-Za-z0-9_]{1,120}", x)
            ]
            raise Error(
                "actual PDF HTTP check refused: " + (safe[-1] if safe else mode)
            )
        return result.stdout.strip()

    def upload(self, fixture):
        result = parse(
            self.http(
                "upload",
                {
                    "fixture_id": fixture["fixture_id"],
                    "source_b64": fixture["source_b64"],
                },
            )
        )
        check(
            set(result) == {"reference", "intentId", "sha", "size"}
            and REF.fullmatch(result["reference"])
            and UUID.fullmatch(result["intentId"])
            and (result["sha"], result["size"]) == (fixture["sha"], fixture["size"]),
            "actual public receipt identity mismatch",
        )
        rows = parse(
            self.sql(
                f"""SELECT jsonb_agg(jsonb_build_object('documentId',d.id,'inquiryId',d.inquiry_id,'sha',encode(d.sha256,'hex'),'size',d.size_bytes,'state',d.safety_state,'mime',d.detected_mime_type)) FROM public.inquiry_source_document d JOIN public.inquiry i ON i.id=d.inquiry_id WHERE i.public_reference='{result["reference"]}' AND d.upload_intent_id='{result["intentId"]}';"""
            )
        )
        check(
            isinstance(rows, list)
            and len(rows) == 1
            and rows[0]["sha"] == fixture["sha"]
            and rows[0]["size"] == fixture["size"]
            and rows[0]["state"] == "QUARANTINED"
            and rows[0]["mime"] == "application/pdf"
            and all(UUID.fullmatch(rows[0][k]) for k in ("documentId", "inquiryId")),
            "actual quarantined source receipt mismatch",
        )
        return {k: rows[0][k] for k in ("documentId", "inquiryId")}

    def raw_verifier(self, doc):
        # MaxThreads=1: wait actual raw-recorded state before independent
        # verifier raw+all decoded INSTREAM; raw only waits for current monitor/peer close.
        self.assert_target()
        log = self.scratch / "pdf-raw.log"
        with log.open("w", encoding="utf-8") as output:
            raw = subprocess.Popen(
                [
                    self.binary,
                    "exec",
                    self.service("m46-pdf-raw"),
                    "node",
                    "dist/scan-worker/m46-pdf-dry-raw.js",
                    doc,
                ],
                cwd=base.ROOT,
                env=self.client,
                stdout=output,
                stderr=subprocess.STDOUT,
                text=True,
            )
            try:
                deadline = time.monotonic() + 175
                while time.monotonic() < deadline:
                    check(
                        raw.poll() is None,
                        "raw worker exited before recording actual original",
                    )
                    if (
                        "PDF_DRY_RAW_RECORDED"
                        in log.read_text(encoding="utf-8").splitlines()
                    ):
                        break
                    time.sleep(0.1)
                else:
                    raise Error("actual raw original observation timed out")
                check(
                    self.sql(
                        f"SELECT count(*) FROM m46.pdf_dry_claim_binding b JOIN m46.pdf_dry_raw_evidence r USING(job_id,job_version) WHERE b.document_id='{doc}' AND r.observation->>'raw_reply'='NO_DETECTION' AND r.observation->>'complete_trailer'='true';"
                    )
                    == "1",
                    "raw worker did not commit actual fenced source proof",
                )
                check(
                    base.run(
                        [
                            "docker",
                            "exec",
                            self.service("m46-pdf-verifier"),
                            "python",
                            "-B",
                            "-m",
                            "db_verify.parent",
                            doc,
                        ],
                        timeout=max(1, deadline - time.monotonic()),
                    )
                    == "PDF_DRY_VERIFIER_RECORDED",
                    "independent decoded scanner worker refused",
                )
                raw.wait(timeout=max(1, deadline - time.monotonic()))
                check(raw.returncode == 0, "raw close refused current peer/monitor")
            finally:
                if raw.poll() is None:
                    raw.terminate()
                    try:
                        raw.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        raw.kill()
                        raw.wait(timeout=5)
        lines = log.read_text(encoding="utf-8").splitlines()
        bodies = [line for line in lines if line.startswith("{")]
        check(len(bodies) == 1, "missing real raw close receipt")
        return parse(bodies[0], 16384)

    def readback(self, fixture, identity, raw_receipt):
        doc, iq = identity["documentId"], identity["inquiryId"]
        rows = parse(
            self.sql(
                f"""SELECT jsonb_agg(jsonb_build_object('receipt',q.receipt,'receiptSha',encode(q.receipt_sha,'hex'),'raw',r.observation,'rawSha',encode(r.body_sha,'hex'),'verifier',v.candidate,'verifierSha',encode(v.body_sha,'hex'),'manifestSha',encode(v.manifest_sha,'hex'),'rawProducer',r.producer,'verifierProducer',v.producer,'challengeProducer',c.producer,'snapshotSha',encode(c.snapshot_sha,'hex'),'snapshotText',c.snapshot_text,'rawAfter',r.probe_after_ms,'verifierAfter',v.probe_after_ms,'healthAfter',h.probe_after_ms,'healthEpoch',h.epoch,'healthInstance',h.instance,'healthFingerprint',encode(h.fingerprint,'hex'),'healthReady',h.ready,'healthFresh',(h.observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp() AND h.probe_after_ms BETWEEN floor(extract(epoch FROM clock_timestamp())*1000)::bigint-5000 AND floor(extract(epoch FROM clock_timestamp())*1000)::bigint),'claimEpoch',b.health_epoch,'claimInstance',b.scanner_instance,'claimFingerprint',encode(b.fingerprint,'hex'),'claimFixture',b.fixture_id,'claimJobVersion',b.job_version,'claimSha',encode(b.sha,'hex'),'claimSize',b.size_bytes,'job',j.id,'jobStatus',j.status,'failure',j.failure_code,'jobVersion',j.version,'completedVersion',j.completed_job_version,'sameLease',j.completed_lease_token_hash=b.lease_hash,'released',j.lease_token_hash IS NULL AND j.lease_expires_at IS NULL,'sourceState',d.safety_state,'sourceSha',encode(d.sha256,'hex'),'sourceSize',d.size_bytes,'document',d.id,'inquiry',d.inquiry_id)) FROM m46.pdf_dry_claim_binding b JOIN m46.pdf_dry_raw_evidence r USING(job_id,job_version) JOIN m46.pdf_dry_challenge c USING(job_id,job_version) JOIN m46.pdf_dry_verifier_evidence v USING(job_id,job_version) JOIN m46.pdf_dry_receipt q USING(job_id,job_version) JOIN public.inquiry_source_document_scan_job j ON j.id=b.job_id JOIN public.inquiry_source_document d ON d.id=b.document_id CROSS JOIN m46.pdf_dry_health h WHERE b.document_id='{doc}' AND h.singleton;"""
            )
        )
        check(
            isinstance(rows, list) and len(rows) == 1,
            "missing unique bound dry receipt",
        )
        x = rows[0]
        receipt = x["receipt"]
        raw = x["raw"]
        verifier = x["verifier"]
        check(
            receipt == raw_receipt
            and receipt["authority"] == "NONE"
            and receipt["schema"] == "m46-pdf-db-dry-receipt-v1"
            and receipt["profile"] == "PDF-TEXT-1"
            and receipt["document_id"] == doc
            and receipt["inquiry_id"] == iq
            and receipt["job_id"] == x["job"]
            and receipt["fixture_id"] == fixture["fixture_id"] == x["claimFixture"]
            and receipt["source_sha256"]
            == fixture["sha"]
            == x["claimSha"]
            == x["sourceSha"]
            and receipt["source_size"]
            == fixture["size"]
            == x["claimSize"]
            == x["sourceSize"]
            and x["document"] == doc
            and x["inquiry"] == iq,
            "receipt source/claim identity mismatch",
        )
        check(
            receipt["receipt_sha256"]
            == x["receiptSha"]
            == digest(
                canonical({k: v for k, v in receipt.items() if k != "receipt_sha256"})
            )
            and receipt["raw_body_sha256"]
            == x["rawSha"]
            == raw["body_sha256"]
            == digest(canonical({k: v for k, v in raw.items() if k != "body_sha256"}))
            and receipt["verifier_body_sha256"]
            == x["verifierSha"]
            == verifier["body_sha256"]
            == digest(
                canonical({k: v for k, v in verifier.items() if k != "body_sha256"})
            )
            and x["snapshotSha"] == digest(x["snapshotText"].encode("ascii")),
            "immutable observation/receipt digest mismatch",
        )
        streams = [
            {
                "object_id": m["object_id"],
                "page": m["page"],
                "raw_offset": m["raw_offset"],
                "raw_size": m["raw_size"],
                "raw_sha256": m["raw_sha"],
                "decoded_size": m["decoded_size"],
                "decoded_sha256": m["decoded_sha"],
                "scanner_reply": "NO_DETECTION",
            }
            for m in fixture["manifest"]
        ]
        manifest = {
            "profile": "PDF-TEXT-1",
            "original_sha256": fixture["sha"],
            "original_size": fixture["size"],
            "pages": fixture["pages"],
            "original_reply": "NO_DETECTION",
            "streams": streams,
        }
        check(
            verifier["manifest"] == manifest
            and receipt["manifest_sha256"]
            == x["manifestSha"]
            == verifier["manifest_sha256"]
            == digest(canonical(manifest))
            and raw["raw_reply"] == "NO_DETECTION"
            and raw["complete_trailer"] is True
            and raw["authority"] == "NONE"
            and raw["schema"] == "m46-pdf-raw-observation-v1"
            and raw["profile"] == "PDF-TEXT-1"
            and raw["fixture_id"] == fixture["fixture_id"]
            and raw["job_id"] == x["job"]
            and raw["document_id"] == doc
            and raw["inquiry_id"] == iq
            and raw["source_sha256"] == fixture["sha"]
            and raw["source_size"] == fixture["size"]
            and verifier["schema"] == "m46-pdf-observation-candidate-v1"
            and verifier["authority"] == "NONE"
            and verifier["requires_db_reread"] is True
            and verifier["observed_environment"] == "ISOLATED_SIDECAR"
            and canonical(verifier["lease_snapshot"]).decode("ascii")
            == x["snapshotText"],
            "independent exact raw/decoded member observation mismatch",
        )
        check(
            x["rawProducer"] == DRY_ROLES["raw"][0]
            and x["verifierProducer"]
            == x["challengeProducer"]
            == DRY_ROLES["verifier"][0]
            and x["healthReady"] is True
            and x["healthFresh"] is True
            and x["healthAfter"] > max(x["rawAfter"], x["verifierAfter"])
            and receipt["health_epoch"] == x["claimEpoch"] == x["healthEpoch"]
            and receipt["scanner_instance"] == x["claimInstance"] == x["healthInstance"]
            and receipt["scanner_fingerprint"]
            == x["claimFingerprint"]
            == x["healthFingerprint"]
            == verifier["scanner"]["fingerprint"]
            and raw["scanner_instance"]
            == x["claimInstance"]
            == verifier["scanner"]["instance"]
            and raw["probe_after_ms"] == x["rawAfter"]
            and verifier["scanner"]["probe_after_ms"] == x["verifierAfter"],
            "distinct producer and post-both same epoch/instance readiness mismatch",
        )
        check(
            receipt["job_status"] == x["jobStatus"] == "STOPPED"
            and receipt["source_state"] == x["sourceState"] == "SCAN_ERROR"
            and x["failure"] == "ENCRYPTED_OR_UNSCANNABLE"
            and x["sameLease"]
            and x["released"]
            and receipt["completed_job_version"]
            == x["completedVersion"]
            == x["claimJobVersion"]
            and receipt["current_job_version"]
            == x["jobVersion"]
            == x["claimJobVersion"] + 1,
            "fixed negative terminal outcome mismatch",
        )
        self.observed(
            "real private original plus independent decoded scanner proof, exact immutable NONE receipt and STOPPED/SCAN_ERROR for "
            + fixture["fixture_id"]
        )
        return (
            receipt["health_epoch"],
            receipt["scanner_instance"],
            receipt["scanner_fingerprint"],
        )

    def genuine(self):
        self.start("m46-postgres", "m46-redis", "m46-signatures", "m46-pdf-fixtures")
        self.healthy("m46-postgres", 75)
        self.start("m46-init")
        self.finish("m46-init", 250)
        self.finish("m46-pdf-fixtures", 30)
        generated = parse(
            base.run(["docker", "logs", self.service("m46-pdf-fixtures")]), 131072
        )
        self.validate_generated(generated)
        self.login_acl()
        self.finish("m46-signatures", 420)
        self.start("m46-clamd")
        self.healthy("m46-clamd", 180)
        self.start("m46-api", "m46-pdf-monitor", "m46-pdf-raw", "m46-pdf-verifier")
        self.attest()
        self.wait_ready_api()
        self.wait_sql(
            "SELECT count(*) FROM m46.pdf_dry_health WHERE singleton AND ready AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();",
            "1",
            timeout=40,
            description="real dedicated monitor readiness",
        )
        epoch = None
        for fixture in generated:
            identity = self.upload(fixture)
            receipt = self.raw_verifier(identity["documentId"])
            current = self.readback(fixture, identity, receipt)
            check(
                epoch is None or epoch == current,
                "monitor epoch/instance changed across genuine fixtures",
            )
            epoch = current
            check(
                self.http("deny", identity)
                == "PASS actual assigned engineer PDF deny and L0",
                "real staff negative admission/L0 failed",
            )
        check(
            self.sql("SELECT count(*) FROM m46.pdf_dry_receipt;") == "2"
            and self.sql(
                "SELECT COALESCE(sum(jsonb_array_length(candidate->'manifest'->'streams')),0) FROM m46.pdf_dry_verifier_evidence;"
            )
            == "34"
            and all(
                self.sql("SELECT count(*) FROM m46." + table + ";") == "0"
                for table in (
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
            "unexpected positive authority/extraction or lost receipt",
        )
        self.ledger["documents"] = 2
        self.ledger["decoded_streams"] = 34
        self.ledger["result"] = "PASS_REAL_ISOLATED_DB_DRY_ONLY"
        self.observed(
            "two actual PDF no-authority receipts, all 34 independently decoded streams, no CLEAN/qualification/profile/grant/extraction and actual staff original denial"
        )

    def controlled(self):
        self.start("m46-postgres")
        self.healthy("m46-postgres", 75)
        self.start("m46-init")
        self.finish("m46-init", 250)
        check(
            self.sql("SELECT count(*) FROM public.inquiry_source_document;") == "0"
            and self.sql("SELECT count(*) FROM m46.pdf_dry_claim_binding;") == "0"
            and self.sql("SELECT count(*) FROM m46.pdf_dry_corpus WHERE enabled;")
            == "0",
            "controlled proof DB was not fresh/disabled",
        )
        self.start("m46-pdf-control")
        self.attest()
        self.finish("m46-pdf-control", 240)
        logs = base.run(["docker", "logs", self.service("m46-pdf-control")])
        check(
            "CONTROLLED DB CONTRACT ONLY: immutable challenge/pair/negative close, old processing denied, no CLEAN PASS"
            in logs.splitlines(),
            "controlled DB matrix completion missing",
        )
        self.ledger["result"] = "PASS_CONTROLLED_DB_CONTRACT_ONLY"
        self.observed(
            "separate fresh controlled PostgreSQL contract matrix passed; no scanner evidence claimed"
        )

    def test(self):
        (self.genuine if self.mode == "genuine" else self.controlled)()

    def clean(self):
        # Base ledger recovers partial owned images. Order derived PDF before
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
    scratch = Path(
        tempfile.mkdtemp(
            prefix="stdu-pdf-db-" + mode + "-", dir=os.getenv("RUNNER_TEMP")
        )
    )
    client, binary = establish_client(scratch)
    context, revision = committed_source(scratch)
    base.ROOT = context
    base.SERVICES = GENUINE if options.genuine else CONTROL
    base.NETS = (
        {"m46-db", "m46-cache", "m46-stream", "m46-scan", "m46-signature-egress"}
        if options.genuine
        else {"m46-db"}
    )
    base.FILES = (
        [
            context / "infra/isolated-clam/compose.yaml",
            context / "infra/compose/compose.m46-ci-overrides.yaml",
            context / "infra/compose/compose.m46-pdf-db-dry.yaml",
        ]
        if options.genuine
        else [context / "infra/compose/compose.m46-pdf-db-control.yaml"]
    )
    trial = PdfTrial(mode, client, binary, revision)

    def interrupt(*_):
        raise Error("PDF trial interrupted")

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt)
    try:
        trial.begin()
        trial.test()
    finally:
        try:
            trial.clean()
        except BaseException:
            trial.ledger["cleanup"] = "BLOCKED"
            trial.save()
            raise
        finally:
            print(
                "PDF DB RESOURCE REPORT: "
                + json.dumps(trial.ledger, separators=(",", ":")),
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
            "PDF DB trial failed: "
            + (str(e) if isinstance(e, Error) else type(e).__name__),
            file=sys.stderr,
        )
        sys.exit(1)
