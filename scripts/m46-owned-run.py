"""Isolated guest-upload to local-scanner to processing admission trial.

Runs on a disposable Linux Docker host only. No host ports, original mounts on
the worker, production DB URLs, external file processing, or destructive sweeps.
Evidence is generated from actual live services and is never optional.
"""

import json
import os
import re
import secrets
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

from m46_public_final import run_public_acceptance
from m46_restore import restore_acceptance

ROOT = Path(__file__).resolve().parents[1]
HEX_ID = re.compile(r"[0-9a-f]{64}")
DOC = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
FILES = [
    ROOT / "infra/isolated-clam/compose.yaml",
    ROOT / "infra/compose/compose.m46-admission.yaml",
    ROOT / "infra/compose/compose.m46-ci-overrides.yaml",
]
SERVICES = {
    "m46-signatures",
    "m46-clamd",
    "m46-scanner-smoke",
    "m46-postgres",
    "m46-redis",
    "m46-init",
    "m46-db-proof",
    "m46-api",
    "m46-parser",
    "m46-browser",
    "m46-verifier",
    "m46-worker",
    "m46-readiness",
}
NETS = {
    "m46-scan",
    "m46-signature-egress",
    "m46-stream",
    "m46-db",
    "m46-cache",
    "m46-parse",
    "m46-web",
}
LABEL = "com.stdu.run"
TASK = "M4.6"
TIMEOUT = 15


class Error(RuntimeError):
    pass


def check(ok, text):
    if not ok:
        raise Error(text)


def run(args, *, env=None, data=None, timeout=TIMEOUT, check_code=True):
    # Never echo commands (some config arguments contain disposable credentials).
    # Bounded CLI waits even while cleaning up interrupted Docker operations.
    result = subprocess.run(
        args,
        check=False,
        cwd=ROOT,
        env=env,
        input=data,
        capture_output=True,
        timeout=timeout,
        text=True,
    )
    if check_code and result.returncode:
        # CLI stderr from customer-facing code/config is not safe logging input.
        raise Error(f"{Path(args[0]).name} {args[1]} failed (exit {result.returncode})")
    return result.stdout.strip()


def endpoint():
    context = run(["docker", "context", "show"])
    if os.getenv("DOCKER_CONTEXT") or not os.getenv("DOCKER_HOST"):
        host = run(
            [
                "docker",
                "context",
                "inspect",
                context,
                "--format",
                "{{.Endpoints.docker.Host}}",
            ]
        )
    else:
        host = os.environ["DOCKER_HOST"]
    check(
        host.startswith("unix:///") and "@" not in host,
        "local Unix Docker daemon required",
    )
    daemon = run(["docker", "info", "--format", "{{.ID}}"])
    check(bool(daemon), "Docker daemon identity unavailable")
    return [context, host, daemon]


def real_time():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class Trial:
    def __init__(self):
        # A host operator can opt into this only on a disposable, isolated VM.
        # Merely running in an arbitrary developer's current Docker context is not enough.
        check(
            (
                os.environ.get("GITHUB_ACTIONS") == "true"
                and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted"
            )
            or os.environ.get("M46_DISPOSABLE_VM") == "isolated-synthetic-only",
            "requires GitHub-hosted runner or explicitly selected disposable VM",
        )
        self.target = endpoint()
        self.started_monotonic = time.monotonic()
        self.id = uuid.uuid4().hex
        self.project = "stdu-m46-" + self.id
        self.scratch = Path(
            tempfile.mkdtemp(prefix=self.project + "-", dir=os.getenv("RUNNER_TEMP"))
        )
        self.sig = self.scratch / "signatures"
        self.sig.mkdir(mode=0o755)
        self.ledger_path = self.scratch / "ledger.json"
        self.ledger = {
            "task": TASK,
            "run": self.id,
            "project": self.project,
            "context": self.target[0],
            "endpoint": self.target[1],
            "daemon": self.target[2],
            "started": real_time(),
            "creation_intents": [],
            "containers": {},
            "networks": {},
            "images": {},
            "volumes": [],
            "residual": [],
            "observations": [],
        }
        self.env = dict(
            os.environ,
            M46_RUN_ID=self.id,
            M46_REPO_ROOT=str(ROOT),
            M46_SIG_DIR=str(self.sig),
        )
        self.owned_tags = {}
        for role in ["API", "BUILD", "CLAM", "PARSER", "BROWSER"]:
            self.env["M46_" + role + "_IMAGE"] = f"{self.project}-{role.lower()}:trial"
            self.owned_tags[role] = self.env["M46_" + role + "_IMAGE"]
        for name in [
            "PG_PASSWORD",
            "REDIS_PASSWORD",
            "APP_PASSWORD",
            "SCANNER_PASSWORD",
            "VERIFIER_PASSWORD",
            "PROCESSOR_PASSWORD",
            "ENGINEER_PASSWORD",
        ]:
            self.env["M46_" + name] = secrets.token_urlsafe(34)
        self.env["M46_PARSER_TOKEN"] = secrets.token_urlsafe(32)
        for key in ["SESSION_KEY", "RATE_KEY"]:
            self.env["M46_" + key] = secrets.token_hex(32)
        self.compose = [
            "docker",
            "compose",
            "--project-directory",
            str(ROOT),
            "-p",
            self.project,
            "--profile",
            "scanner-smoke",
        ]
        for f in FILES:
            self.compose += ["-f", str(f)]
        self.config = None
        self.containers = {}
        self.networks = {}
        self.images = {}
        self.start_create = False
        if type(self) is Trial:
            revision = run(["git", "rev-parse", "HEAD"])
            check(re.fullmatch(r"[a-f0-9]{40}", revision), "source commit unavailable")
            check(
                not run(["git", "status", "--porcelain", "--untracked-files=all"]),
                "tracked source tree must be clean",
            )
            self.ledger["source_commit"] = revision
        self.save()

    def save(self):
        tmp = self.ledger_path.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as file:
            json.dump(self.ledger, file, indent=2)
            file.flush()
            os.fsync(file.fileno())
        os.replace(tmp, self.ledger_path)

    def intent(self, kind, value):
        self.ledger["creation_intents"].append(
            {"kind": kind, "identity": value, "at": real_time()}
        )
        self.save()

    def observed(self, note):
        self.ledger["observations"].append(note)
        self.save()
        print("PASS " + note, flush=True)

    def assert_target(self):
        check(
            endpoint() == self.target,
            "Docker context, endpoint or daemon changed; refusing mutation",
        )

    def get(self, kind, identity):
        return json.loads(run(["docker", kind, "inspect", identity]))[0]

    def list_ids(self, kind, *filters):
        args = ["docker", kind, "ls", "--no-trunc", "--format", "{{.ID}}"]
        if kind == "container":
            args.append("--all")
        for f in filters:
            args.extend(["--filter", f])
        return set(run(args).splitlines())

    def service(self, name):
        return self.containers[name]

    def inspect_config(self):
        config = json.loads(
            run(self.compose + ["config", "--format", "json"], env=self.env)
        )
        services = config["services"]
        check(set(services) == SERVICES, "unexpected compose service set")
        check(not config.get("volumes"), "named Docker volumes forbidden in this trial")
        check(set(config["networks"]) == NETS, "unexpected networks")
        for net, data in config["networks"].items():
            check(
                data.get("internal", False) == (net != "m46-signature-egress"),
                "wrong network isolation",
            )
            check(
                data.get("labels", {}).get(LABEL) == self.id
                and not data.get("external"),
                "unowned network",
            )
        priv = {
            "m46-worker": {"m46-db", "m46-scan", "m46-stream"},
            "m46-readiness": {"m46-db", "m46-scan"},
            "m46-api": {"m46-db", "m46-stream", "m46-cache", "m46-parse", "m46-web"},
            "m46-browser": {"m46-web"},
            "m46-parser": {"m46-parse"},
            "m46-verifier": {"m46-db"},
            "m46-init": {"m46-db"},
            "m46-db-proof": {"m46-db"},
            "m46-postgres": {"m46-db"},
            "m46-redis": {"m46-cache"},
            "m46-clamd": {"m46-scan"},
            "m46-scanner-smoke": {"m46-scan"},
            "m46-signatures": {"m46-signature-egress"},
        }
        mounts = {
            "m46-init": {
                "/repo/scripts/m46-final-init.mjs": str(
                    ROOT / "scripts/m46-final-init.mjs"
                ),
                "/repo/scripts/m46-public-fixture.mjs": str(
                    ROOT / "scripts/m46-public-fixture.mjs"
                ),
                "/repo/scripts/m46-handoff-init.mjs": str(
                    ROOT / "scripts/m46-handoff-init.mjs"
                ),
                "/repo/scripts/m46-init.mjs": str(ROOT / "scripts/m46-init.mjs"),
                "/repo/scripts/m46-synthetic.mjs": str(
                    ROOT / "scripts/m46-synthetic.mjs"
                ),
            },
            "m46-api": {
                "/app/m46-restore-storage.mjs": str(
                    ROOT / "scripts/m46-restore-storage.mjs"
                ),
                "/app/m46-api-check.mjs": str(ROOT / "scripts/m46-api-check.mjs"),
                "/app/m46-browser-relay.mjs": str(
                    ROOT / "scripts/m46-browser-relay.mjs"
                ),
                "/app/m46-synthetic.mjs": str(ROOT / "scripts/m46-synthetic.mjs"),
            },
            "m46-clamd": {"/var/lib/clamav": str(self.sig)},
            "m46-signatures": {"/var/lib/clamav": str(self.sig)},
        }
        for name, s in services.items():
            env = s.get("environment", {})
            check(
                env.get("M46_HANDOFF_ISOLATED") == "v1"
                if name in ("m46-init", "m46-api")
                else "M46_HANDOFF_ISOLATED" not in env,
                "handoff runtime flag escaped isolated API/init",
            )
            check(
                env.get("M46_FINAL_ISOLATED") == "v1"
                if name == "m46-init"
                else "M46_FINAL_ISOLATED" not in env,
                "final negative fixture flag escaped isolated initializer",
            )
            check(
                not (
                    s.get("ports")
                    or s.get("network_mode")
                    or s.get("privileged")
                    or s.get("devices")
                    or s.get("pid")
                    or s.get("ipc")
                    or s.get("extra_hosts")
                ),
                "unexpected host access",
            )
            check(
                set(s.get("networks", {})) == priv[name], "unexpected service network"
            )
            check(
                s.get("labels", {}).get(LABEL) == self.id,
                "missing container ownership label",
            )
            if name == "m46-browser":
                check(
                    s.get("environment")
                    == {"M46_ENGINEER_PASSWORD": self.env["M46_ENGINEER_PASSWORD"]}
                    and s.get("read_only") is True
                    and s.get("cap_drop") == ["ALL"]
                    and s.get("security_opt") == ["no-new-privileges:true"]
                    and s.get("user") == "1000:1000"
                    and s.get("pids_limit") == 192
                    and int(s.get("mem_limit", 0)) == 3 * 1024**3
                    and int(s.get("shm_size", 0)) == 1024**3
                    and float(s.get("cpus", 0)) == 2
                    and s.get("tmpfs")
                    == [
                        "/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777",
                        "/repo/apps/web/.next/standalone/apps/web/.next/cache:rw,noexec,nosuid,nodev,size=64m,uid=1000,gid=1000",
                        "/m46-dev:rw,noexec,nosuid,nodev,size=384m,uid=1000,gid=1000,mode=0700",
                    ],
                    "browser boundary or resource limits changed",
                )
            if name == "m46-scanner-smoke":
                check(
                    s.get("environment")
                    == {
                        "NODE_ENV": "test",
                        "APP_ENV": "development",
                        "M46_ISOLATED_SCAN": "v1",
                    },
                    "scanner transport smoke must be credentialless",
                )
            if name == "m46-parser":
                check(
                    s.get("environment")
                    == {
                        "NODE_ENV": "test",
                        "APP_ENV": "development",
                        "M46_ISOLATED_SCAN": "v1",
                        "M46_PARSER_TOKEN": self.env["M46_PARSER_TOKEN"],
                        "PYTHONDONTWRITEBYTECODE": "1",
                    }
                    and s.get("read_only") is True
                    and s.get("cap_drop") == ["ALL"]
                    and s.get("pids_limit") == 64
                    and int(s.get("mem_limit", 0)) == 768 * 1024 * 1024
                    and float(s.get("cpus", 0)) == 1
                    and s.get("platform") == "linux/amd64"
                    and s.get("security_opt") == ["no-new-privileges:true"]
                    and s.get("tmpfs")
                    == ["/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777"],
                    "parser boundary or resource limits changed",
                )
            elif name == "m46-api":
                check(
                    s["networks"]["m46-web"].get("aliases") == ["m46-api-web"],
                    "invalid fixed private browser alias",
                )
                check(
                    s.get("environment", {}).get("M46_PARSER_TOKEN")
                    == self.env["M46_PARSER_TOKEN"]
                    and s.get("environment", {}).get("M46_PARSER_URL")
                    == "http://m46-parser:8000",
                    "missing fixed private parser endpoint and scoped credential",
                )
            else:
                check(
                    "M46_PARSER_TOKEN" not in s.get("environment", {}),
                    "parser credential in unrelated service",
                )
            actual = {}
            for m in s.get("volumes", []):
                check(
                    m["type"] == "bind"
                    and (m.get("read_only") or name == "m46-signatures"),
                    "unexpected writable mount",
                )
                actual[m["target"]] = m["source"]
            check(actual == mounts.get(name, {}), "unexpected file mount")
        check(not any(self.sig.iterdir()), "signature scratch must be initially empty")
        self.config = config
        for kind in ["container", "network"]:
            check(
                not self.list_ids(
                    kind, "label=com.docker.compose.project=" + self.project
                ),
                "project identity collision",
            )
        self.observed(
            "isolated topology: no published ports, shared data volumes, external scanner or worker storage mount"
        )

    def build(self, role, dockerfile, target=None):
        tag = self.owned_tags[role]
        check(
            not run(["docker", "image", "ls", "--format", "{{.ID}}", tag]),
            "image tag collision",
        )
        self.intent("build", tag)
        self.assert_target()
        args = [
            "docker",
            "build",
            "--label",
            f"{LABEL}={self.id}",
            "--label",
            "com.stdu.task=" + TASK,
            "-t",
            tag,
            "-f",
            str(ROOT / dockerfile),
        ]
        if role == "PARSER":
            args += ["--platform", "linux/amd64"]
        if target:
            args += ["--target", target]
        run(args + ["."], timeout=720)
        item = self.get("image", tag)
        check(
            item["Config"].get("Labels", {}).get(LABEL) == self.id,
            "build identity not verified",
        )
        self.images[tag] = item["Id"]
        self.ledger["images"][tag] = item["Id"]
        self.save()

    def collect(self):
        # Reconcile a partial create with pre-recorded exact project/label/name
        # intents. Never sweep a prefix or delete an unknown resource.
        if not self.start_create:
            return
        self.assert_target()
        known = {}
        for cid in self.list_ids(
            "container", "label=com.docker.compose.project=" + self.project
        ):
            x = self.get("container", cid)
            labels = x["Config"]["Labels"]
            service = labels.get("com.docker.compose.service")
            check(
                HEX_ID.fullmatch(cid)
                and service in SERVICES
                and labels.get(LABEL) == self.id
                and labels.get("com.stdu.task") == TASK
                and x["Name"] == "/" + self.project + "-" + service + "-1",
                "unexpected container identity",
            )
            check(
                service not in known and self.containers.get(service, cid) == cid,
                "container ID changed",
            )
            check(
                not any(m["Type"] == "volume" for m in x["Mounts"]),
                "unexpected implicit named/anonymous volume",
            )
            known[service] = cid
            self.containers[service] = cid
            self.ledger["containers"][service] = {"id": cid, "image_id": x["Image"]}
            self.save()
        for nid in self.list_ids(
            "network", "label=com.docker.compose.project=" + self.project
        ):
            x = self.get("network", nid)
            labels = x["Labels"]
            net = labels.get("com.docker.compose.network")
            check(
                HEX_ID.fullmatch(nid)
                and net in NETS
                and x["Name"] == self.project + "_" + net
                and labels.get(LABEL) == self.id
                and labels.get("com.stdu.task") == TASK,
                "unexpected network identity",
            )
            check(self.networks.get(net, nid) == nid, "network ID changed")
            self.networks[net] = nid
            self.ledger["networks"][net] = nid
            self.save()

    def begin(self):
        self.inspect_config()
        self.build("BUILD", "apps/api/Dockerfile", "build")
        self.build("API", "apps/api/Dockerfile", "runtime")
        self.build("CLAM", "infra/isolated-clam/Dockerfile")
        self.build("PARSER", "infra/compose/Dockerfile.m46-parser")
        self.build("BROWSER", "infra/compose/Dockerfile.m46-browser")
        for s in ["m46-postgres", "m46-redis"]:
            ref = self.config["services"][s]["image"]
            self.intent("pull-shared-image", ref)
            run(["docker", "pull", ref], timeout=210)
        for service in self.config["services"].values():
            info = self.get("image", service["image"])
            targets = {v.split(":", 1)[0] for v in service.get("tmpfs", [])} | {
                v["target"] for v in service.get("volumes", [])
            }
            check(
                set(info["Config"].get("Volumes") or {}) <= targets,
                "image would implicitly allocate a volume",
            )
        self.intent(
            "compose-create",
            {"services": sorted(SERVICES), "networks": sorted(NETS), "volumes": []},
        )
        self.assert_target()
        self.start_create = True
        run(
            self.compose + ["create", "--no-build", "--pull", "never"],
            env=self.env,
            timeout=120,
        )
        self.collect()
        check(
            set(self.containers) == SERVICES and set(self.networks) == NETS,
            "missing isolated resources",
        )
        self.observed("exact identity ledger captured before starting any service")

    def start(self, *names):
        self.assert_target()
        run(["docker", "start", *[self.service(s) for s in names]], timeout=25)

    def finish(self, s, timeout):
        cid = self.service(s)
        code = run(["docker", "wait", cid], timeout=timeout)
        if code != "0":
            # Never include app/SDK/CI output verbatim. Return only safe stage/category.
            logs = run(["docker", "logs", "--tail", "100", cid], check_code=False)
            facts = [
                l
                for l in logs.splitlines()
                if l.startswith(("M46 runtime:", "PASS ")) and len(l) < 220
            ]
            raise Error(
                s
                + " failed (exit "
                + code
                + "); last completed check: "
                + (facts[-1] if facts else "none")
            )

    def wait_marker(self, name, timeout=120):
        check(re.fullmatch(r"[a-z-]+", name), "invalid marker")
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            x = self.get("container", self.service("m46-api"))
            check(x["State"]["Running"], "application exited before " + name)
            value = run(
                ["docker", "exec", self.service("m46-api"), "cat", "/tmp/m46-" + name],
                check_code=False,
            )
            if value:
                return value
            time.sleep(0.25)
        raise Error("application marker timed out: " + name)

    def mark(self, name):
        check(re.fullmatch(r"[a-z-]+", name), "invalid marker")
        run(["docker", "exec", self.service("m46-api"), "touch", "/tmp/m46-" + name])

    def mark_uuid(self, name, value):
        check(
            re.fullmatch(r"[a-z-]+", name) and DOC.fullmatch(value),
            "invalid coordination UUID",
        )
        run(
            [
                "docker",
                "exec",
                self.service("m46-api"),
                "node",
                "-e",
                "const fs=require('node:fs');const p=process.argv[1];fs.writeFileSync(p+'.new',process.argv[2],{flag:'wx',mode:0o600});fs.renameSync(p+'.new',p)",
                "/tmp/m46-" + name,
                value,
            ]
        )

    def healthy(self, s, timeout):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            state = self.get("container", self.service(s))["State"]
            check(state["Running"], s + " not running")
            if state.get("Health", {}).get("Status") == "healthy":
                return
            time.sleep(2)
        raise Error(s + " failed readiness")

    def sql(self, statement, timeout=15):
        return run(
            [
                "docker",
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
            data=statement,
            timeout=timeout,
        )

    def scan(self, expected, timeout=220):
        self.start("m46-worker")
        self.finish("m46-worker", timeout)
        # Containers may retain output from their earlier start. Read last line of
        # current worker, then check independently persisted actual DB facts.
        result = run(["docker", "logs", "--tail", "1", self.service("m46-worker")])
        check(
            result == expected,
            "real worker did not report "
            + expected
            + "; got "
            + (
                result
                if result in {"CLEAN", "SCAN_ERROR", "RETRY", "NO_JOB", "REJECTED"}
                else "unspecified"
            ),
        )

    def verify_scan(self, doc, fixture, timeout=220):
        check(DOC.fullmatch(doc), "expected internal source ID")
        verified = run(
            [
                "docker",
                "exec",
                "-i",
                self.service("m46-verifier"),
                "node",
                "dist/scan-worker/m46-verifier-main.js",
                doc,
            ],
            data=fixture,
            timeout=15,
        )
        check(
            verified == "FIXTURE_PROFILE_VERIFIED", "missing independent scoped proof"
        )
        self.scan("CLEAN", timeout=timeout)
        ok = self.sql(
            f"""SELECT count(*) FROM m46.qualified_source q
                JOIN public.inquiry_source_document_scan_job j ON j.id=q.job_id
                WHERE q.document_id='{doc}'::uuid AND j.engine_version='ClamAV 1.4.7'
                 AND j.signature_database_date BETWEEN clock_timestamp()-interval '24 hours' AND clock_timestamp();"""
        )
        check(ok == "1", "missing exact source + recent real scanner/independent proof")

    def extraction_facts(self, key):
        check(DOC.fullmatch(key), "expected UUID extraction command")
        return self.sql(
            f"""SELECT g.state || '|' || coalesce(z.status,'-') || '|' || coalesce(z.candidate_count,0)::text || '|' ||
            (SELECT count(*) FROM m46.extraction_candidate c WHERE c.run_id=r.id)::text || '|' ||
            (SELECT count(*) FROM m46.access_event a WHERE a.grant_id=g.id AND a.operation='DISPATCH' AND a.outcome='OK')::text
            FROM m46.extraction_run r JOIN m46.processing_grant g ON g.id=r.grant_id
            LEFT JOIN m46.extraction_result z ON z.run_id=r.id WHERE r.request_id='{key}'::uuid;"""
        )

    def wait_sql(
        self, predicate, expected, timeout=16, description="database observation"
    ):
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            if self.sql(predicate) == expected:
                return
            time.sleep(0.1)
        raise Error(description + " timed out")

    def extraction_persistence(self, doc, bad):
        # The app checks RBAC, provenance, read model and concurrent replay itself;
        # owner-side readback independently proves one persisted run and dispatch.
        positive = self.wait_marker("extraction-positive", timeout=60)
        check(
            self.extraction_facts(positive) == "COMPLETE|CANDIDATES_ONLY|3|3|1",
            "initial extraction not exactly one durable result/dispatch",
        )
        warning_doc = self.wait_marker("warning-document")
        check(
            DOC.fullmatch(warning_doc) and warning_doc not in {doc, bad},
            "unexpected warning fixture identity",
        )
        self.verify_scan(warning_doc, "sku,quantity,unit\nMX19,not-a-number,pcs\n")
        self.mark("warning-scanned")

        outage = self.wait_marker("parser-outage-key")
        self.assert_target()
        run(["docker", "stop", "-t", "5", self.service("m46-parser")], timeout=10)
        self.mark("parser-outage")
        self.wait_marker("outage-done", timeout=40)
        check(
            self.extraction_facts(outage) == "FAILED|-|0|0|1",
            "real parser outage left a result or no recorded dispatch",
        )
        self.start("m46-parser")
        self.healthy("m46-parser", 50)
        self.mark("parser-restored")

        abort_key = self.wait_marker("extraction-abort-key")
        check(DOC.fullmatch(abort_key), "expected cancellation request ID")
        self.assert_target()
        # Suspend the same real owned parser so the genuine dispatch cannot
        # outrun a deterministic cancellation observation; no synthetic verdict.
        run(["docker", "pause", self.service("m46-parser")], timeout=10)
        self.mark("parser-paused")
        self.wait_sql(
            f"SELECT count(*) FROM m46.extraction_run r JOIN m46.processing_grant g ON g.id=r.grant_id WHERE r.request_id='{abort_key}'::uuid AND g.state='DISPATCHED';",
            "1",
            timeout=14,
            description="in-flight actual parser dispatch before cancellation",
        )
        self.mark("cancel-extraction")
        self.wait_marker("abort-done", timeout=35)
        check(
            self.extraction_facts(abort_key) == "CANCELLED|-|0|0|1",
            "cancelled extraction left result or wrong durable state",
        )
        self.assert_target()
        run(["docker", "unpause", self.service("m46-parser")], timeout=10)
        # New process life avoids racing a previously disconnected child.
        run(["docker", "stop", "-t", "5", self.service("m46-parser")], timeout=10)
        self.start("m46-parser")
        self.healthy("m46-parser", 50)
        self.mark("parser-resumed")

        revoke_key = self.wait_marker("extraction-revoke-key")
        check(DOC.fullmatch(revoke_key), "expected revocation request ID")
        self.assert_target()
        run(["docker", "pause", self.service("m46-parser")], timeout=10)
        self.mark("parser-revoke-paused")
        self.wait_sql(
            f"SELECT count(*) FROM m46.extraction_run r JOIN m46.processing_grant g ON g.id=r.grant_id WHERE r.request_id='{revoke_key}'::uuid AND g.state='DISPATCHED';",
            "1",
            timeout=14,
            description="dispatched extraction before current actor revocation",
        )
        revoke_run = self.sql(
            f"SELECT id FROM m46.extraction_run WHERE request_id='{revoke_key}'::uuid;"
        )
        self.mark_uuid("revoke-run", revoke_run)
        self.wait_marker("revoke-done", timeout=35)
        check(
            self.extraction_facts(revoke_key) == "REVOKED|-|0|0|1",
            "revoked extraction left result or wrong durable state",
        )
        self.assert_target()
        run(["docker", "unpause", self.service("m46-parser")], timeout=10)
        run(["docker", "stop", "-t", "5", self.service("m46-parser")], timeout=10)
        self.start("m46-parser")
        self.healthy("m46-parser", 50)
        self.mark("parser-revoke-resumed")

        rollback_key = self.wait_marker("rollback-key")
        check(DOC.fullmatch(rollback_key), "expected rollback request ID")
        # Hold a real PG table lock on candidate insertion only, after the
        # result insert. Its natural bounded timeout proves rollback of both.
        self.assert_target()
        run(
            [
                "docker",
                "exec",
                "-d",
                "-e",
                "PGAPPNAME=m46-runtime-lock",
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
                "-c",
                "BEGIN; LOCK TABLE m46.extraction_candidate IN SHARE MODE; SELECT pg_sleep(20); ROLLBACK;",
            ],
            timeout=10,
        )
        held = """SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
                  WHERE a.application_name='m46-runtime-lock' AND l.relation='m46.extraction_candidate'::regclass
                   AND l.mode='ShareLock' AND l.granted;"""
        self.wait_sql(held, "1", timeout=5, description="candidate-only table lock")
        self.mark("candidate-locked")
        blocked = """SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
                     WHERE a.application_name='m46-processing-broker' AND l.relation='m46.extraction_candidate'::regclass
                      AND l.mode='RowExclusiveLock' AND NOT l.granted;"""
        self.wait_sql(
            blocked,
            "1",
            timeout=14,
            description="actual parser settlement blocked on candidate insert",
        )
        self.wait_marker("rollback-done", timeout=35)
        check(
            self.extraction_facts(rollback_key) == "FAILED|-|0|0|1",
            "real candidate lock failure left partial result",
        )
        self.wait_sql(
            held, "0", timeout=25, description="owned bounded lock session release"
        )
        self.mark("candidate-lock-released")

        manual = self.wait_marker("manual-success", timeout=45)
        check(
            self.extraction_facts(manual) == "COMPLETE|NEEDS_MANUAL_REVIEW|2|2|1",
            "explicit parser warning not retained exactly once",
        )
        for failed_key, state in [
            (outage, "FAILED"),
            (abort_key, "CANCELLED"),
            (revoke_key, "REVOKED"),
            (rollback_key, "FAILED"),
        ]:
            check(
                self.extraction_facts(failed_key) == state + "|-|0|0|1",
                "retry changed terminal extraction or dispatched again",
            )
        check(
            self.extraction_facts(positive) == "COMPLETE|CANDIDATES_ONLY|3|3|1",
            "earlier extraction was overwritten",
        )
        check(
            self.sql(
                f"""SELECT count(*) FROM m46.extraction_run r JOIN public.inquiry_source_document d ON d.id=r.document_id
             JOIN public.inquiry_source_document_scan_job j ON j.id=r.job_id
             JOIN m46.extraction_result z ON z.run_id=r.id
             WHERE r.request_id IN ('{positive}'::uuid,'{manual}'::uuid)
              AND r.inquiry_id=d.inquiry_id AND r.sha=d.sha256 AND r.size_bytes=d.size_bytes
              AND r.job_version=j.completed_job_version AND r.scan_fingerprint=j.finalize_fingerprint
              AND z.header->'original'=jsonb_build_object('sha256',encode(d.sha256,'hex'),'size_bytes',d.size_bytes,'format','CSV')
              AND (SELECT sha256(convert_to(string_agg(c.candidate->>'original_text','' ORDER BY c.ordinal),'UTF8'))
                   FROM m46.extraction_candidate c WHERE c.run_id=r.id)=d.sha256;"""
            )
            == "2",
            "durable parser provenance does not reconstruct exact source",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.extraction_run WHERE document_id='{bad}'::uuid OR actor_id<>'46000000-0000-4000-8000-000000000022'::uuid;"
            )
            == "0",
            "unqualified original or foreign actor created extraction run",
        )
        access = set(
            self.sql(
                "SELECT operation||':'||outcome FROM m46.extraction_access_event GROUP BY operation,outcome;"
            ).splitlines()
        )
        check(
            {"START:OK", "START:DENIED", "READ:OK", "READ:DENIED"} <= access,
            "incomplete durable scoped extraction access audit",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.extraction_access_event WHERE request_id='{positive}'::uuid AND operation='START' AND outcome='DENIED' AND run_id IS NULL;"
            )
            == "1",
            "conflicting request reuse not durably denied",
        )
        self.observed(
            "real FastAPI parser, exact persisted row provenance, warning retention, scoped reads, idempotency, actual outage/cancellation/revocation and PostgreSQL write rollback"
        )

        # ACL proof via actual restricted-role statements (no data mutation).
        for role in [
            "stdu_runtime",
            "stdu_m46_processor_test",
            "stdu_m46_scan_test",
            "stdu_m46_verifier_test",
        ]:
            self.sql(f"""SET ROLE {role}; DO $$ BEGIN
              BEGIN PERFORM 1 FROM m46.extraction_result; RAISE EXCEPTION 'UNEXPECTED_READ'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              BEGIN UPDATE m46.extraction_candidate SET ordinal=ordinal WHERE false; RAISE EXCEPTION 'UNEXPECTED_WRITE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              BEGIN DELETE FROM m46.extraction_run WHERE false; RAISE EXCEPTION 'UNEXPECTED_DELETE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              END $$; RESET ROLE;""")
        self.observed(
            "actual isolated PostgreSQL roles cannot bypass scoped extraction procedures or write history directly"
        )

    def matching_acceptance(self):
        run_id = self.wait_marker("matching-complete", timeout=155)
        check(
            DOC.fullmatch(run_id),
            "expected exact extraction run ID for matching readback",
        )
        # Independent owner readback verifies immutable plan lineage, catalogue
        # revision, and exact original member quantities, not just HTTP responses.
        chain = self.sql(f"""SELECT string_agg(p.number::text,',' ORDER BY p.number)
           FROM m46.match_plan p LEFT JOIN m46.match_plan prev ON prev.id=p.predecessor_id AND prev.run_id=p.run_id
           WHERE p.run_id='{run_id}'::uuid AND ((p.number=1 AND p.predecessor_id IS NULL) OR prev.number=p.number-1);""")
        check(
            chain == "1,2,3,4,5,6,7",
            "missing or duplicate immutable matching plan version",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.match_plan WHERE run_id='{run_id}'::uuid;"
            )
            == "7",
            "unexpected matching command produced a plan",
        )
        states = self.sql(f"""SELECT number::text||'|'||command_kind||'|'||jsonb_array_length(projection->'selectedGroupIds')::text
          FROM m46.match_plan WHERE run_id='{run_id}'::uuid ORDER BY number;""").splitlines()
        check(
            states
            == [
                "1|REFRESH|0",
                "2|REFRESH|0",
                "3|MANUAL_IDENTIFICATION|0",
                "4|MANUAL_IDENTIFICATION|0",
                "5|GROUP|1",
                "6|UNGROUP|0",
                "7|MARK_UNRESOLVED|0",
            ],
            "matching command or selected group history changed",
        )
        audit = set(
            self.sql(
                "SELECT operation||':'||outcome FROM m46.spec_workflow_event GROUP BY operation,outcome;"
            ).splitlines()
        )
        check(
            {
                "START:DENIED",
                "LIST:OK",
                "READ:OK",
                "READ:DENIED",
                "PLAN:OK",
                "PLAN:DENIED",
                "DECISION:OK",
                "DECISION:DENIED",
                "GROUP:OK",
                "GROUP:DENIED",
                "CANCEL:OK",
                "CANCEL:DENIED",
            }
            <= audit,
            "missing durable scoped HTTP specification audit",
        )
        check(
            self.sql("SELECT count(*) FROM m46.cancel_extraction_command;") == "1",
            "HTTP cancellation replay created extra command history",
        )

        groups = self.sql(f"""SELECT p.number::text||'|'||g.quantity_decimal||'|'||g.unit||'|'||
             string_agg(m.ordinal::text||':'||m.quantity_decimal,',' ORDER BY m.ordinal)
            FROM m46.match_plan p JOIN m46.duplicate_group g ON g.plan_id=p.id AND g.run_id=p.run_id
             JOIN m46.duplicate_member m ON m.plan_id=p.id AND m.group_id=g.id AND m.run_id=p.run_id
             JOIN public.catalog_product cp ON cp.id=g.product_id AND cp.published_revision_id=g.product_revision_id
             JOIN m46.extraction_candidate c ON c.run_id=m.run_id AND c.ordinal=m.ordinal
            WHERE p.run_id='{run_id}'::uuid AND c.candidate->'parsed_fields'->>'quantity_decimal'=m.quantity_decimal
            GROUP BY p.number,g.quantity_decimal,g.unit,g.id ORDER BY p.number;""").splitlines()
        check(
            groups
            == [
                "4|3.375|pcs|2:1.125,3:2.25",
                "5|3.375|pcs|2:1.125,3:2.25",
                "6|3.375|pcs|2:1.125,3:2.25",
            ],
            "group history lost exact source rows, decimal lexemes or published revision",
        )
        check(
            self.sql(f"""SELECT count(DISTINCT m.ordinal) FROM m46.match_decision m
          JOIN public.catalog_product p ON p.id=m.product_id AND p.published_revision_id=m.product_revision_id
          WHERE m.run_id='{run_id}'::uuid AND m.kind='MANUAL_IDENTIFICATION'
           AND m.actor_id='46000000-0000-4000-8000-000000000022'::uuid;""")
            == "2",
            "missing durable responsible engineer identity decisions",
        )
        check(
            self.sql(f"""SELECT count(*) FROM m46.match_decision m JOIN m46.match_plan p ON p.id=m.plan_id
          WHERE m.run_id='{run_id}'::uuid AND p.number=7 AND m.ordinal=3 AND m.kind='MARK_UNRESOLVED'
           AND m.product_id IS NULL AND m.product_revision_id IS NULL
           AND m.actor_id='46000000-0000-4000-8000-000000000022'::uuid;""")
            == "1",
            "missing explicit durable unresolved decision without inferred product identity",
        )

        check(
            self.sql(
                f"SELECT count(*) FROM m46.extraction_candidate WHERE run_id='{run_id}'::uuid;"
            )
            == "3",
            "grouping destroyed original candidates",
        )
        check(
            self.sql(
                "SELECT (SELECT count(*) FROM m46.technical_revision)+(SELECT count(*) FROM m46.technical_event);"
            )
            == "0",
            "matching must not introduce technical approval",
        )
        for role in [
            "stdu_runtime",
            "stdu_m46_processor_test",
            "stdu_m46_scan_test",
            "stdu_m46_verifier_test",
        ]:
            self.sql(f"""SET ROLE {role}; DO $$ BEGIN
              BEGIN PERFORM 1 FROM m46.match_plan; RAISE EXCEPTION 'UNEXPECTED_READ'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              BEGIN UPDATE m46.duplicate_group SET quantity_decimal=quantity_decimal WHERE false; RAISE EXCEPTION 'UNEXPECTED_WRITE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              BEGIN DELETE FROM m46.match_decision WHERE false; RAISE EXCEPTION 'UNEXPECTED_DELETE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              END $$; RESET ROLE;""")
        self.observed(
            "actual HTTP catalogue/revision publication, unresolved SKU ambiguity, scoped manual identity, exact decimal grouping with reversible immutable versions, source rows and ACL retained"
        )

    def engineering_acceptance(self, fixture, result):
        run_id = fixture["runId"]
        expected = {
            "runId",
            "firstRevisionId",
            "firstDigest",
            "firstHandoffId",
            "firstHandoffDigest",
            "firstHandoffRequestId",
            "firstHandoffEventDigest",
            "secondRevisionId",
            "secondDigest",
            "secondHandoffId",
            "secondHandoffDigest",
            "secondHandoffRequestId",
            "secondHandoffEventDigest",
            "staleRevisionId",
            "managerId",
            "questionId",
            "alternateProductId",
            "alternateOldRevisionId",
            "alternateNewRevisionId",
            "controlReceipts",
        }
        check(
            set(result) == expected
            and result["runId"] == run_id
            and all(
                (HEX_ID if field.endswith("Digest") else DOC).fullmatch(value)
                for field, value in result.items()
                if field != "controlReceipts"
            ),
            "invalid actual browser identities",
        )
        first = result["firstRevisionId"]
        second = result["secondRevisionId"]
        stale = result["staleRevisionId"]
        first_digest = result["firstDigest"]
        second_digest = result["secondDigest"]
        runner = "46000000-0000-4000-8000-000000000022"
        check(
            self.sql(
                f"""SELECT count(*) FROM m46.technical_event e JOIN m46.technical_revision r ON r.id=e.revision_id AND r.digest=e.revision_digest WHERE e.run_id='{run_id}' AND e.action='APPROVE' AND e.actor_id='{runner}' AND ((r.id='{first}' AND encode(r.digest,'hex')='{first_digest}') OR (r.id='{second}' AND encode(r.digest,'hex')='{second_digest}'));"""
            )
            == "2",
            "approvals did not bind exact responsible engineer and revision digest",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.technical_revision WHERE run_id='{run_id}' AND ((id='{second}' AND predecessor_id='{first}') OR (id='{stale}' AND predecessor_id='{second}'));"
            )
            == "2",
            "technical predecessor chain lost",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.technical_event WHERE run_id='{run_id}' AND revision_id='{stale}' AND action='APPROVE';"
            )
            == "0",
            "new stale revision inherited approval",
        )
        manager = result["managerId"]
        question = result["questionId"]
        check(
            self.sql(
                f"SELECT count(*) FROM m46.technical_event WHERE run_id='{run_id}' AND action='ADD_DISCUSSION' AND request_id='{question}';"
            )
            == "1",
            "cross-actor discussion UUID duplicated",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.technical_event WHERE run_id='{run_id}' AND action='ADD_DISCUSSION' AND actor_id='{manager}';"
            )
            == "1",
            "missing actual distinct assigned manager comment",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.technical_event WHERE run_id='{run_id}' AND action='ADD_DISCUSSION' AND payload->>'text' LIKE 'Synthetic concurrent comment %';"
            )
            == "1",
            "same-head race appended twice",
        )
        alt = result["alternateProductId"]
        new = result["alternateNewRevisionId"]
        check(
            self.sql(
                f"SELECT count(*) FROM public.catalog_product WHERE id='{alt}' AND published_revision_id='{new}';"
            )
            == "1"
            and result["alternateOldRevisionId"] != new,
            "actual alternate catalogue republish absent",
        )
        warning = fixture["warningRunId"]
        check(
            self.sql(
                f"SELECT count(DISTINCT revision_digest) FROM m46.technical_event WHERE run_id='{run_id}' AND action='APPROVE';"
            )
            == "2",
            "two explicit immutable approvals not persisted",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.technical_event WHERE run_id='{warning}' AND action='APPROVE';"
            )
            == "0",
            "warning run approved",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.extraction_candidate WHERE run_id='{run_id}';"
            )
            == "3",
            "source candidates not conserved",
        )
        for role in [
            "stdu_runtime",
            "stdu_m46_processor_test",
            "stdu_m46_scan_test",
            "stdu_m46_verifier_test",
        ]:
            self.sql(f"""SET ROLE {role}; DO $$ BEGIN
              BEGIN PERFORM 1 FROM m46.technical_revision; RAISE EXCEPTION 'UNEXPECTED_READ'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              BEGIN UPDATE m46.technical_event SET action=action WHERE false; RAISE EXCEPTION 'UNEXPECTED_WRITE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              END $$; RESET ROLE;""")
        self.observed(
            "actual existing Next browser, manual approvals, immutable revisions, warning denial and isolated PostgreSQL ACL"
        )

    def handoff_acceptance(self, fixture, result):
        rid = fixture["runId"]
        engineer = "46000000-0000-4000-8000-000000000022"
        # Browser identity/hex fields already validated by engineering_acceptance.
        for prefix in ("first", "second"):
            handoff = result[prefix + "HandoffId"]
            revision = result[prefix + "RevisionId"]
            revision_digest = result[prefix + "Digest"]
            event_digest = result[prefix + "HandoffEventDigest"]
            request = result[prefix + "HandoffRequestId"]
            digest = result[prefix + "HandoffDigest"]
            check(
                self.sql(f"""SELECT count(*) FROM m46.technical_handoff h
              JOIN m46.technical_revision r ON r.run_id=h.run_id AND r.id=h.revision_id AND r.digest=h.revision_digest
              JOIN m46.technical_event a ON a.run_id=h.run_id AND a.revision_id=h.revision_id AND a.action='APPROVE' AND a.event_digest=h.approval_event_digest
              JOIN m46.technical_event e ON e.run_id=h.run_id AND e.seq=h.event_sequence AND e.event_digest=h.event_head_digest
              JOIN m46.extraction_run x ON x.id=h.run_id AND x.document_id=h.document_id AND x.inquiry_id=h.inquiry_id
              JOIN m46.extraction_result z ON z.run_id=x.id
              JOIN m46.match_plan p ON p.run_id=h.run_id AND p.id=h.plan_id
              WHERE h.run_id='{rid}' AND h.id='{handoff}' AND h.revision_id='{revision}' AND encode(h.revision_digest,'hex')='{revision_digest}'
               AND h.request_id='{request}' AND h.actor_id='{engineer}' AND a.actor_id='{engineer}' AND encode(h.event_head_digest,'hex')='{event_digest}'
               AND encode(h.receipt_digest,'hex')='{digest}' AND h.receipt->>'handoffDigest'='{digest}'
               AND h.receipt->>'scope'='SINGLE_EXTRACTION_RUN' AND h.receipt->>'wholeInquiryCoverage'='NOT_ESTABLISHED' AND h.receipt->'eligibleForQuote'='false'::jsonb
               AND h.receipt->>'handoffId'=h.id::text AND h.receipt->>'runId'=h.run_id::text AND h.receipt->>'inquiryId'=h.inquiry_id::text
               AND h.receipt->>'documentId'=h.document_id::text AND h.receipt->>'revisionId'=h.revision_id::text
               AND h.receipt->>'planId'=h.plan_id::text AND h.receipt->>'planDigest'=encode(p.digest,'hex')
               AND h.receipt->>'catalogDigest'=m46.handoff_hash(jsonb_build_array(p.catalog_snapshot,r.snapshot->'targets'))
               AND h.receipt->>'handoffDigest'=m46.handoff_hash(h.receipt-'handoffDigest')
               AND h.receipt->>'eventHeadDigest'=encode(h.event_head_digest,'hex') AND h.receipt->>'approvalEventDigest'=encode(h.approval_event_digest,'hex')
               AND (h.receipt->>'eventSequence')::int=h.event_sequence AND (h.receipt->>'inquiryVersion')::int=h.inquiry_version
               AND h.receipt->'source'->>'sha256'=encode(x.sha,'hex') AND (h.receipt->'source'->>'sizeBytes')::bigint=x.size_bytes
               AND h.receipt->'source'->>'extractionDigest'=encode(z.digest,'hex') AND (h.receipt->'source'->>'candidateCount')::int=z.candidate_count
               AND jsonb_array_length(h.receipt->'lines')=2;""")
                == "1",
                "handoff exact persisted approved event/source/plan identity mismatch",
            )
        check(
            self.sql(f"""SELECT count(*) FROM m46.technical_handoff h JOIN m46.technical_revision r ON r.run_id=h.run_id AND r.id=h.revision_id
             CROSS JOIN LATERAL jsonb_array_elements(h.receipt->'lines') x(j)
             JOIN LATERAL jsonb_array_elements(r.snapshot->'lines') y(l) ON j->'ordinal'=l->'row'->'ordinal'
             WHERE h.run_id='{rid}' AND j->>'rowRefDigest'=m46.handoff_hash(l->'row') AND j->>'candidateDigest'=l->'row'->>'candidateDigest' AND j->'originGroupId'=l->'originGroupId'
             AND j->>'productId'=l->'catalog'->>'productId' AND j->>'productRevisionId'=l->'catalog'->>'revisionId'
             AND j->>'quantityDecimal'=l->>'quantityDecimal' AND j->>'unitLiteral'=l->>'unitLiteral';""")
            == "4",
            "handoff lines not derived exactly from immutable approved technical rows",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.technical_handoff WHERE run_id='{rid}';"
            )
            == "2"
            and self.sql(
                f"SELECT count(*) FROM m46.technical_handoff WHERE run_id='{fixture['warningRunId']}';"
            )
            == "0",
            "handoff replay/negative attempts changed durable inventory",
        )
        for role in [
            "stdu_runtime",
            "stdu_m46_processor_test",
            "stdu_m46_scan_test",
            "stdu_m46_verifier_test",
        ]:
            self.sql(f"""SET ROLE {role}; DO $$ BEGIN
              BEGIN PERFORM 1 FROM m46.technical_handoff; RAISE EXCEPTION 'UNEXPECTED_READ'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              BEGIN UPDATE m46.technical_handoff SET receipt=receipt WHERE false; RAISE EXCEPTION 'UNEXPECTED_WRITE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              BEGIN DELETE FROM m46.technical_handoff WHERE false; RAISE EXCEPTION 'UNEXPECTED_DELETE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
              END $$; RESET ROLE;""")
        check(
            set(
                self.sql(
                    "SELECT DISTINCT operation||':'||outcome FROM m46.spec_workflow_event WHERE operation IN ('HANDOFF_ISSUE','HANDOFF_READ');"
                ).splitlines()
            )
            == {
                "HANDOFF_ISSUE:OK",
                "HANDOFF_ISSUE:DENIED",
                "HANDOFF_READ:OK",
                "HANDOFF_READ:DENIED",
            },
            "handoff positive/denied scope audit absent",
        )
        controls = result["controlReceipts"]
        check(
            isinstance(controls, list)
            and [x.get("kind") for x in controls]
            == ["catalog", "assignment", "status"],
            "missing independent still-approved stale controls",
        )
        seen = {rid, fixture["warningRunId"]}
        for control in controls:
            check(
                set(control)
                == {
                    "kind",
                    "runId",
                    "revisionId",
                    "revisionDigest",
                    "eventDigest",
                    "handoffId",
                    "handoffDigest",
                    "requestId",
                }
                and all(
                    (HEX_ID if field.endswith("Digest") else DOC).fullmatch(value)
                    for field, value in control.items()
                    if field != "kind"
                )
                and control["runId"] not in seen,
                "invalid independent control identities",
            )
            seen.add(control["runId"])
            crun = control["runId"]
            check(
                self.sql(
                    f"""SELECT count(*) FROM m46.technical_handoff h JOIN m46.technical_revision r ON r.run_id=h.run_id AND r.id=h.revision_id AND r.digest=h.revision_digest JOIN m46.technical_event e ON e.run_id=h.run_id AND e.revision_id=h.revision_id AND e.event_digest=h.event_head_digest AND e.action='APPROVE' WHERE h.run_id='{crun}' AND h.id='{control["handoffId"]}' AND h.revision_id='{control["revisionId"]}' AND encode(h.revision_digest,'hex')='{control["revisionDigest"]}' AND encode(h.event_head_digest,'hex')='{control["eventDigest"]}' AND encode(h.receipt_digest,'hex')='{control["handoffDigest"]}' AND h.request_id='{control["requestId"]}' AND h.actor_id='{engineer}' AND e.actor_id='{engineer}' AND e.seq=(SELECT max(seq) FROM m46.technical_event WHERE run_id='{crun}') AND h.document_id=(SELECT document_id FROM m46.extraction_run WHERE id='{rid}') AND h.inquiry_id='{fixture["inquiryId"]}' AND h.receipt->>'scope'='SINGLE_EXTRACTION_RUN' AND h.receipt->>'handoffDigest'=m46.handoff_hash(h.receipt-'handoffDigest');"""
                )
                == "1"
                and self.sql(
                    f"SELECT count(*) FROM m46.technical_event WHERE run_id='{crun}';"
                )
                == "3"
                and self.sql(
                    f"SELECT count(*) FROM m46.technical_revision WHERE run_id='{crun}';"
                )
                == "1"
                and self.sql(
                    f"SELECT count(*) FROM m46.technical_handoff WHERE run_id='{crun}';"
                )
                == "1",
                "independent stale proof did not preserve the exact still-approved historical head/receipt",
            )
        check(
            self.sql("SELECT count(*) FROM m46.technical_handoff;") == "5",
            "unexpected handoff rows outside exact positive controls",
        )
        self.observed(
            "actual independent still-approved handoff staled by catalog publication, assignment or explicit inquiry status alone, no new revision/event/receipt"
        )
        self.observed(
            "actual exact per-run handoff snapshots: two current approvals, persisted opaque lineage/rows, no whole-inquiry coverage, no stale/foreign/replay duplicates or direct table access"
        )

    def handoff_rollback(self, fixture, process):
        command = json.loads(
            self.browser_marker(process, "handoff-rollback-ready", 100)
        )
        check(
            set(command) == {"runId", "revisionId", "head", "eventDigest", "key"}
            and command["runId"] == fixture["runId"]
            and all(DOC.fullmatch(command[k]) for k in ("runId", "revisionId", "key"))
            and HEX_ID.fullmatch(command["eventDigest"])
            and type(command["head"]) is int
            and 0 < command["head"] <= 256,
            "invalid handoff rollback marker",
        )
        rid, revision, key, event = (
            command[k] for k in ("runId", "revisionId", "key", "eventDigest")
        )
        counters = f"SELECT (SELECT count(*) FROM m46.technical_revision WHERE run_id='{rid}')::text||'|'||(SELECT count(*) FROM m46.technical_event WHERE run_id='{rid}')::text||'|'||(SELECT count(*) FROM m46.technical_handoff WHERE run_id='{rid}')::text;"
        before = self.sql(counters)
        check(
            before.endswith(f"|{command['head']}|0")
            and self.sql(
                f"SELECT count(*) FROM m46.technical_event WHERE run_id='{rid}' AND revision_id='{revision}' AND seq={command['head']} AND action='APPROVE' AND encode(event_digest,'hex')='{event}';"
            )
            == "1",
            "handoff lock is not at exact current approved event",
        )
        self.assert_target()
        run(
            [
                "docker",
                "exec",
                "-d",
                "-e",
                "PGAPPNAME=m46-handoff-lock",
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
                "-c",
                "BEGIN; LOCK TABLE m46.technical_handoff IN SHARE MODE; SELECT pg_sleep(20); ROLLBACK;",
            ],
            timeout=10,
        )
        held = """SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name='m46-handoff-lock' AND l.relation='m46.technical_handoff'::regclass AND l.mode='ShareLock' AND l.granted;"""
        self.wait_sql(held, "1", timeout=5, description="technical handoff table lock")
        self.mark_browser("handoff-locked")
        blocked = """SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.usename='stdu_runtime' AND l.relation='m46.technical_handoff'::regclass AND l.mode='RowExclusiveLock' AND NOT l.granted;"""
        self.wait_sql(
            blocked, "1", timeout=14, description="actual handoff append blocked"
        )
        self.browser_marker(process, "handoff-rollback-done", 20)
        check(
            self.sql(counters) == before
            and self.sql(
                f"SELECT count(*) FROM m46.technical_handoff WHERE run_id='{rid}' AND request_id='{key}';"
            )
            == "0",
            "partial handoff or technical mutation survived actual transaction rollback",
        )
        self.wait_sql(
            held, "0", timeout=25, description="technical handoff lock natural expiry"
        )
        self.mark_browser("handoff-unlocked")
        self.observed(
            "actual PostgreSQL handoff append blocked, HTTP 503, zero partial handoff or technical mutations, exact retry permitted after release"
        )

    def browser_marker(self, process, name, timeout):
        check(re.fullmatch(r"[a-z-]+", name), "invalid browser marker")
        until = time.monotonic() + timeout
        while time.monotonic() < until:
            check(process.poll() is None, "browser exited before " + name)
            value = run(
                [
                    "docker",
                    "exec",
                    self.service("m46-browser"),
                    "cat",
                    "/tmp/m46-browser-" + name,
                ],
                check_code=False,
            )
            if value:
                return value
            time.sleep(0.1)
        raise Error("browser marker timed out: " + name)

    def mark_browser(self, name):
        check(re.fullmatch(r"[a-z-]+", name), "invalid browser marker")
        run(
            [
                "docker",
                "exec",
                self.service("m46-browser"),
                "touch",
                "/tmp/m46-browser-" + name,
            ]
        )

    def browser_rollback(self, fixture, process):
        command = json.loads(self.browser_marker(process, "rollback-ready", 240))
        check(
            set(command) == {"runId", "revisionId", "head", "number", "key"}
            and command["runId"] == fixture["runId"]
            and all(DOC.fullmatch(command[k]) for k in ["runId", "revisionId", "key"])
            and type(command["head"]) is int
            and type(command["number"]) is int
            and 0 < command["head"] <= 256
            and 0 < command["number"] <= 32,
            "invalid browser rollback receipt",
        )
        rid = command["runId"]
        revision = command["revisionId"]
        key = command["key"]
        counters = f"SELECT (SELECT count(*) FROM m46.technical_revision WHERE run_id='{rid}')::text||'|'||(SELECT count(*) FROM m46.technical_event WHERE run_id='{rid}')::text;"
        before = self.sql(counters)
        check(
            before == f"{command['number']}|{command['head']}"
            and self.sql(
                f"SELECT count(*) FROM m46.technical_event WHERE run_id='{rid}' AND revision_id='{revision}' AND seq={command['head']} AND action='APPROVE';"
            )
            == "1",
            "rollback scenario not at exact approved head",
        )
        self.assert_target()
        run(
            [
                "docker",
                "exec",
                "-d",
                "-e",
                "PGAPPNAME=m46-browser-lock",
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
                "-c",
                "BEGIN; LOCK TABLE m46.technical_event IN SHARE MODE; SELECT pg_sleep(20); ROLLBACK;",
            ],
            timeout=10,
        )
        held = """SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name='m46-browser-lock' AND l.relation='m46.technical_event'::regclass AND l.mode='ShareLock' AND l.granted;"""
        self.wait_sql(held, "1", timeout=5, description="technical event table lock")
        self.mark_browser("event-locked")
        blocked = """SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.usename='stdu_runtime' AND l.relation='m46.technical_event'::regclass AND l.mode='RowExclusiveLock' AND NOT l.granted;"""
        self.wait_sql(
            blocked, "1", timeout=14, description="actual engineering append blocked"
        )
        self.browser_marker(process, "rollback-done", 20)
        check(
            self.sql(counters) == before
            and self.sql(
                f"SELECT count(*) FROM m46.technical_event WHERE run_id='{rid}' AND request_id='{key}';"
            )
            == "0",
            "partial revision/event survived actual transaction rollback",
        )
        self.wait_sql(
            held, "0", timeout=25, description="technical event lock natural expiry"
        )
        self.mark_browser("event-unlocked")
        self.observed(
            "actual PostgreSQL technical-event append blocked, HTTP 503, no partial revision/event, old approval intact before retry"
        )

    def attest_browser(self):
        cid = self.service("m46-browser")
        actual = self.get("container", cid)
        image = self.get("image", self.owned_tags["BROWSER"])
        expected_env = {
            entry.split("=", 1)[0]: entry.split("=", 1)[1]
            for entry in image["Config"].get("Env", [])
        }
        expected_env["M46_ENGINEER_PASSWORD"] = self.env["M46_ENGINEER_PASSWORD"]
        supplied = actual["Config"].get("Env", [])
        host = actual["HostConfig"]
        net = self.project + "_m46-web"
        check(
            actual["Image"] == self.images[self.owned_tags["BROWSER"]]
            and actual["Config"].get("User") == "1000:1000"
            and len(supplied) == len(expected_env)
            and set(supplied)
            == {key + "=" + value for key, value in expected_env.items()}
            and host.get("ReadonlyRootfs") is True
            and host.get("CapDrop") == ["ALL"]
            and not host.get("CapAdd")
            and host.get("SecurityOpt") == ["no-new-privileges:true"]
            and not host.get("Privileged")
            and not host.get("Binds")
            and not host.get("PortBindings")
            and not host.get("Devices")
            and not host.get("DeviceRequests")
            and not host.get("PidMode")
            and host.get("IpcMode") != "host"
            and host.get("Memory") == 3 * 1024**3
            and host.get("NanoCpus") == 2_000_000_000
            and host.get("ShmSize") == 1024**3
            and host.get("PidsLimit") == 192
            and host.get("Tmpfs")
            == {
                "/tmp": "rw,noexec,nosuid,nodev,size=512m,mode=1777",
                "/repo/apps/web/.next/standalone/apps/web/.next/cache": "rw,noexec,nosuid,nodev,size=64m,uid=1000,gid=1000",
                "/m46-dev": "rw,noexec,nosuid,nodev,size=384m,uid=1000,gid=1000,mode=0700",
            }
            and host.get("NetworkMode") == net
            and set(actual["NetworkSettings"]["Networks"]) == {net}
            and all(m["Type"] == "tmpfs" for m in actual.get("Mounts", [])),
            "actual browser boundary, image or credential mismatch",
        )
        api = self.get("container", self.service("m46-api"))
        network = self.get("network", self.networks["m46-web"])
        check(
            network.get("Internal") is True
            and set(network.get("Containers", {})) == {cid, self.service("m46-api")}
            and "m46-api-web"
            in api["NetworkSettings"]["Networks"][net].get("Aliases", []),
            "actual browser network membership changed",
        )
        self.observed(
            "actual browser image, isolated two-service network, exact synthetic-only environment, readonly resources, no host mounts or published ports verified"
        )

    def run_browser(self, fixture):
        self.start("m46-browser")
        self.assert_target()
        self.attest_browser()
        check(
            self.sql(
                f"""SELECT count(*) FROM m46.extraction_run r JOIN m46.processing_grant g ON g.id=r.grant_id AND g.state='COMPLETE' JOIN m46.extraction_result z ON z.run_id=r.id WHERE r.inquiry_id='{fixture["inquiryId"]}' AND ((r.id='{fixture["runId"]}' AND z.status='CANDIDATES_ONLY') OR (r.id='{fixture["warningRunId"]}' AND z.status='NEEDS_MANUAL_REVIEW'));"""
            )
            == "2",
            "browser fixtures not committed actual extraction runs",
        )
        input_path = self.scratch / "browser-fixture.json"
        input_path.write_text(json.dumps(fixture), encoding="utf-8")
        log = self.scratch / "browser-check.log"
        with (
            input_path.open("r", encoding="utf-8") as source,
            log.open("w", encoding="utf-8") as output,
        ):
            process = subprocess.Popen(
                [
                    "docker",
                    "exec",
                    "-i",
                    self.service("m46-browser"),
                    "node",
                    "/repo/scripts/m46-browser-check.mjs",
                ],
                stdin=source,
                stdout=output,
                stderr=subprocess.STDOUT,
                cwd=ROOT,
                text=True,
            )
            try:
                deadline = time.monotonic() + 480
                self.browser_rollback(fixture, process)
                self.handoff_rollback(fixture, process)
                process.wait(timeout=max(1, deadline - time.monotonic()))
                check(process.returncode == 0, "browser exited unsuccessfully")
            except BaseException:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=5)
                safe = [
                    line
                    for line in log.read_text(encoding="utf-8").splitlines()
                    if re.fullmatch(
                        r"M46_BROWSER_(?:STAGE|FAILURE):[A-Za-z0-9 ,:_-]{1,180}", line
                    )
                ]
                diagnostics = [
                    line
                    for line in log.read_text(encoding="utf-8").splitlines()
                    if re.fullmatch(r"M46_BROWSER_DIAG:[A-Za-z0-9 ,:_-]{1,180}", line)
                ]
                for line in diagnostics[-12:]:
                    print(line, file=sys.stderr)
                print(
                    "browser last safe stage: " + (safe[-1] if safe else "none"),
                    file=sys.stderr,
                )
                raise
        observed = log.read_text(encoding="utf-8").splitlines()
        check(
            "PASS actual engineering browser" in observed,
            "browser completion not observed",
        )
        result_lines = [
            line[len("M46_BROWSER_RESULT:") :]
            for line in observed
            if line.startswith("M46_BROWSER_RESULT:")
        ]
        check(len(result_lines) == 1, "missing actual browser result")
        result = json.loads(result_lines[0])
        self.engineering_acceptance(fixture, result)
        self.handoff_acceptance(fixture, result)

    def test(self):
        self.start("m46-postgres", "m46-redis", "m46-signatures", "m46-parser")
        self.healthy("m46-parser", 50)
        self.healthy("m46-postgres", 75)
        self.start("m46-init")
        self.finish("m46-init", 250)
        self.finish("m46-signatures", 420)
        self.start("m46-clamd")
        self.healthy("m46-clamd", 180)
        # Actual harmless AV control through the same bounded pinned ClamD.
        # Credentialless, no document, no proof, and no authority to admit bytes.
        self.start("m46-scanner-smoke")
        self.finish("m46-scanner-smoke", 380)
        observations = [
            json.loads(line)
            for line in run(
                ["docker", "logs", self.service("m46-scanner-smoke")]
            ).splitlines()
        ]
        check(
            len(observations) == 2
            and [(o["observation"], o["profile"]) for o in observations]
            == [("NO_DETECTION", True), ("DETECTION", False)]
            and all(
                o["version"] == "ClamAV 1.4.7"
                and re.fullmatch(r"[1-9][0-9]{0,9}", o["signatureVersion"])
                and 0 <= o["signatureAgeSeconds"] <= 86400
                for o in observations
            ),
            "real pinned scanner did not distinguish positive and harmless detection controls",
        )
        self.observed(
            "actual isolated ClamD recognized harmless AV detection control; no document or grant was created"
        )
        self.start("m46-readiness", "m46-verifier")
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            if (
                self.sql(
                    "SELECT count(*) FROM m46.scanner_status WHERE singleton AND ready AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();"
                )
                == "1"
            ):
                break
            time.sleep(0.5)
        else:
            raise Error(
                "actual scanner readiness not established; no file processing attempted"
            )
        self.start("m46-api")
        doc = self.wait_marker("positive-document")
        # The separate verifier receives only the pre-upload synthetic fixture.
        self.verify_scan(doc, "sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n")
        self.observed(
            "actual public upload, independent fixture proof and fresh real ClamD result agree on exact source"
        )
        self.mark("scanned")
        bad = self.wait_marker("negative-document")
        check(DOC.fullmatch(bad) and doc != bad, "unexpected negative document")
        self.scan("SCAN_ERROR")
        self.mark("negative-scanned")
        self.extraction_persistence(doc, bad)
        self.matching_acceptance()
        fixture = json.loads(self.wait_marker("browser-fixtures", timeout=155))
        check(
            set(fixture) == {"inquiryId", "runId", "warningRunId"}
            and all(DOC.fullmatch(v) for v in fixture.values()),
            "invalid browser fixture identity",
        )
        self.run_browser(fixture)
        # Keep all old engineering/handoff assertions separate from the final
        # new guest chain. Existing readiness and private API relay stay live.
        proof = run_public_acceptance(self)
        expired = self.wait_marker("restore-expired-grant")
        check(DOC.fullmatch(expired), "invalid known expired grant")
        proof["expiredGrantId"] = expired
        self.mark("browser-done")
        self.wait_marker("await-readiness-loss", timeout=155)
        self.assert_target()
        run(["docker", "stop", "-t", "5", self.service("m46-readiness")], timeout=10)
        time.sleep(11)
        self.mark("readiness-lost")
        self.wait_marker("restore-quiesced", timeout=60)
        proof["activeCookie"] = self.wait_marker("restore-active-cookie")
        # Paired snapshot before the independent DB-only proof (which creates
        # a deliberately quarantined control record with no original file).
        restore_acceptance(self, proof)
        self.mark("restore-done")
        self.finish("m46-api", 25)
        # Check committed outcomes independently of in-process assertions.
        rows = set(
            self.sql(
                "SELECT operation||':'||outcome FROM m46.access_event GROUP BY operation,outcome;"
            ).splitlines()
        )
        check(
            {
                "ISSUE:OK",
                "ISSUE:DENIED",
                "CLAIM:OK",
                "CLAIM:DENIED",
                "OPEN:OK",
                "DISPATCH:OK",
                "FINISH:OK",
                "CANCEL:OK",
                "REVOKE:OK",
            }
            <= rows,
            "incomplete durable positive/negative audit",
        )
        states = set(
            self.sql("SELECT DISTINCT state FROM m46.processing_grant;").splitlines()
        )
        check(
            {"COMPLETE", "CANCELLED", "REVOKED"} <= states,
            "incomplete durable grant states",
        )
        self.observed(
            "real login/assignment, exact broker bytes, replay/foreign authorization/revocation/cancel/stale readiness/negative file and L0 plus committed audit"
        )

        self.start("m46-db-proof")
        self.finish("m46-db-proof", 65)
        self.observed(
            "separate PostgreSQL role/ACL, blocked-lock session expiry, immutable negative audit and revocation tests"
        )
        self.ledger["result"] = "PASS_M46_ISOLATED_FINAL"
        self.save()

    def clean(self):
        self.assert_target()
        for intent in self.ledger["creation_intents"]:
            if intent["kind"] != "build":
                continue
            tag = intent["identity"]
            if tag in self.images:
                continue
            if run(["docker", "image", "ls", "--format", "{{.ID}}", tag]):
                item = self.get("image", tag)
                check(
                    item["Config"].get("Labels", {}).get(LABEL) == self.id,
                    "ambiguous build result",
                )
                self.images[tag] = item["Id"]
                self.ledger["images"][tag] = item["Id"]
                self.save()
        self.collect()
        residual = []
        for service, cid in reversed(list(self.containers.items())):
            x = self.get("container", cid)
            check(
                x["Config"]["Labels"].get(LABEL) == self.id
                and x["Name"] == "/" + self.project + "-" + service + "-1",
                "refuse changed container",
            )
            if x["State"].get("Paused"):
                check(service == "m46-parser", "unexpected paused resource")
                run(["docker", "unpause", cid], timeout=10)
            if x["State"]["Running"]:
                run(["docker", "stop", "-t", "5", cid], timeout=10)
            run(["docker", "container", "rm", cid], timeout=10)
            if cid in self.list_ids("container", "id=" + cid):
                residual.append(cid)
        for name, nid in self.networks.items():
            x = self.get("network", nid)
            check(
                x["Labels"].get(LABEL) == self.id
                and x["Name"] == self.project + "_" + name
                and not x["Containers"],
                "network identity/usage mismatch",
            )
            run(["docker", "network", "rm", nid], timeout=10)
            if nid in self.list_ids("network", "id=" + nid):
                residual.append(nid)
        for tag, iid in self.images.items():
            image = self.get("image", tag)
            check(
                image["Id"] == iid
                and image["Config"]["Labels"].get(LABEL) == self.id
                and set(image.get("RepoTags") or []) == {tag},
                "unexpected image ownership/tag",
            )
            check(not self.list_ids("container", "ancestor=" + iid), "image still used")
            run(["docker", "image", "rm", "--no-prune", tag], timeout=15)
            if (
                iid
                in run(
                    [
                        "docker",
                        "image",
                        "ls",
                        "--all",
                        "--no-trunc",
                        "--format",
                        "{{.ID}}",
                    ]
                ).splitlines()
            ):
                residual.append(iid)
        self.ledger["residual"] = residual
        self.ledger["cleanup"] = "BLOCKED" if residual else "CONFIRMED"
        self.ledger["finished"] = real_time()
        if type(self) is Trial:
            self.ledger["elapsed_seconds"] = max(
                1, int(time.monotonic() - self.started_monotonic)
            )
        self.ledger["retained"] = (
            "shared base images/build cache; signature-only scratch bind left to disposable VM; ledger retained (no original files)"
        )
        self.save()
        check(not residual, "incomplete owned resource cleanup")
        print(
            "DOCKER_CLEANUP: CONFIRMED (exact disposable containers, networks and owned images; no volumes).",
            flush=True,
        )


def main():
    trial = Trial()

    def interrupted(*_):
        raise Error("runner interrupted")

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupted)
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
                "DOCKER RESOURCE REPORT: "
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
        RuntimeError,
    ) as exc:
        # TimeoutExpired includes its full argv, which may contain secrets.
        print(
            "M46 acceptance failed: "
            + (
                str(exc)
                if isinstance(exc, Error)
                or (
                    isinstance(exc, RuntimeError)
                    and re.fullmatch(r"M46 restore: [A-Za-z0-9_. /-]{1,160}", str(exc))
                )
                else type(exc).__name__
            ),
            file=sys.stderr,
        )
        sys.exit(1)
