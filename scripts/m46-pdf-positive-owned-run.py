"""Fresh standalone genuine positive PDF-TEXT-1 scan-only hosted acceptance.

Reuse the reviewed dry trial's exact-owned resource lifecycle and committed
source archive, not its DB schema, capabilities, credentials or receipt.
No processing grants, old profile admission, external scanner or originals.
"""

import base64
import importlib.util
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

ROOT = Path(__file__).resolve().parents[1]
MOD = importlib.util.spec_from_file_location(
    "m46_pdf_resource_trial", ROOT / "scripts/m46-pdf-db-owned-run.py"
)
dry = importlib.util.module_from_spec(MOD)
MOD.loader.exec_module(dry)
base = dry.base
Error, check = dry.Error, dry.check
CASES, UUID, REF, HEX = dry.CASES, dry.UUID, dry.REF, dry.HEX
canonical, digest, parse = dry.canonical, dry.digest, dry.parse
ISOLATED = {
    "M46_ISOLATED_SCAN": "v1",
    "APP_ENV": "development",
    "NODE_ENV": "test",
    "M46_PDF_POSITIVE": "sealed-synthetic-v1",
}
ROLES = {
    "raw": (
        "stdu_m46_pdf_pos_scan_test",
        "stdu_m46_pdf_positive_raw",
        "M46_PDF_POS_RAW_PASSWORD",
        "M46_PDF_POS_RAW_DATABASE_URL",
    ),
    "verifier": (
        "stdu_m46_pdf_pos_verifier_test",
        "stdu_m46_pdf_positive_verifier",
        "M46_PDF_POS_VERIFIER_PASSWORD",
        "M46_PDF_POS_VERIFIER_DATABASE_URL",
    ),
    "monitor": (
        "stdu_m46_pdf_pos_monitor_test",
        "stdu_m46_pdf_positive_monitor",
        "M46_PDF_POS_MONITOR_PASSWORD",
        "M46_PDF_POS_MONITOR_DATABASE_URL",
    ),
}
TABLES = (
    "corpus",
    "expected_stream",
    "health",
    "claim_binding",
    "stream_access",
    "challenge",
    "raw_evidence",
    "verifier_evidence",
    "receipt",
    "qualified_source",
)
FUNCS = {
    "raw": (
        "m46.pdf_positive_claim(uuid,bytea,uuid)",
        "m46.pdf_positive_record_raw(text)",
        "m46.pdf_positive_close(uuid,integer,bytea,uuid)",
    ),
    "verifier": (
        "m46.pdf_positive_snapshot(uuid)",
        "m46.pdf_positive_record_verifier(text)",
    ),
    "monitor": (
        "m46.pdf_positive_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint)",
    ),
}
OLD_FUNCS = (
    "public.inquiry_scan_claim(bytea,uuid)",
    "public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)",
    "m46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)",
    "m46.note_scanner_readiness(boolean,text,text,timestamptz,bytea)",
    "public.inquiry_scan_read_authorized(uuid,integer,bytea)",
)
READ_AUTH = "m46.pdf_positive_read_authorized(uuid,integer,bytea)"
NEGATIVE = (
    "pdf-image-negative-v1",
    650,
    "6abdf443f62f726c3805d7bd8bf934e4e0045f2eba8068412eac66c3ba1b295b",
)


class PositiveTrial(dry.PdfTrial):
    def __init__(self, client, binary, revision, mode="genuine"):
        self.mode, self.client, self.binary = mode, client, binary
        base.Trial.__init__(self)
        self.ledger.update(
            mode=mode,
            source_commit=revision,
            authority="NONE",
            documents=0,
            decoded_streams=0,
            evidence="GENUINE_SEALED_PDF_SCAN_ONLY"
            if mode == "genuine"
            else "CONTROLLED_POSITIVE_DB_ONLY",
        )
        required = {"BUILD", "PDF", "PDF_POSITIVE"} | (
            {"API", "CLAM"} if mode == "genuine" else {"PDF_POSITIVE_UNIT"}
        )
        self.owned_tags = {
            role: f"{self.project}-{role.lower().replace('_', '-')}:trial"
            for role in required
        }
        for role, tag in self.owned_tags.items():
            self.env["M46_" + role + "_IMAGE"] = tag
        for _, _, name, _ in ROLES.values():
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

    def expected_env(self, name):
        e = self.env

        def dsn(role, key):
            return f"postgresql://{role}:{e[key]}@m46-postgres/stdu_m46_isolated"

        if name == "m46-pdf-unit":
            return {"HOME": "/tmp"}
        if name == "m46-init":
            return {
                **ISOLATED,
                "HOME": "/tmp",
                "XDG_CACHE_HOME": "/tmp/cache",
                "MIGRATION_DATABASE_URL": dsn("postgres", "M46_PG_PASSWORD"),
                "STDU_RUNTIME_PASSWORD": e["M46_APP_PASSWORD"],
                **{
                    k: e[k]
                    for k in (
                        "M46_SCANNER_PASSWORD",
                        "M46_VERIFIER_PASSWORD",
                        "M46_PROCESSOR_PASSWORD",
                        "M46_ENGINEER_PASSWORD",
                        *(r[2] for r in ROLES.values()),
                    )
                },
                **(
                    {"M46_PDF_POSITIVE_CONTRACT_TEST": "controlled-db-only"}
                    if self.mode == "controlled"
                    else {}
                ),
            }
        if name == "m46-api":
            return {
                **super().expected_env(name),
                "M46_PDF_POSITIVE": "sealed-synthetic-v1",
            }
        if name == "m46-pdf-control":
            return {
                **ISOLATED,
                "HOME": "/tmp",
                "M46_PDF_POSITIVE_CONTRACT_TEST": "controlled-db-only",
                "M46_PDF_POS_PROOF_OWNER_URL": dsn("postgres", "M46_PG_PASSWORD"),
                **{r[3]: dsn(r[0], r[2]) for r in ROLES.values()},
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
        if name in ("m46-pdf-raw", "m46-pdf-verifier", "m46-pdf-monitor"):
            kind = name.rsplit("-", 1)[1]
            role, _, password, key = ROLES[kind]
            return {
                **ISOLATED,
                key: dsn(role, password),
                **({"HOME": "/tmp"} if kind == "verifier" else {}),
            }
        return super().expected_env(name)

    def expected_mounts(self, name):
        if name == "m46-init":
            return {
                "/repo/scripts/" + p: str(base.ROOT / "scripts" / p)
                for p in (
                    "m46-init.mjs",
                    "m46-synthetic.mjs",
                    "m46-pdf-positive-init.mjs",
                )
            }
        if name == "m46-api":
            return {
                "/app/" + p: str(base.ROOT / "scripts" / p)
                for p in ("m46-pdf-positive-http.mjs", "m46-public-fixture.mjs")
            }
        return super().expected_mounts(name)

    def inspect_positive_config(self):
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
                set(s.get("networks", {})) == dry.NETWORKS[name]
                and s.get("network_mode")
                == ("none" if name in ("m46-pdf-fixtures", "m46-pdf-unit") else None),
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
            if name in ("m46-pdf-verifier", "m46-pdf-control", "m46-pdf-unit"):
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
                    and (name == "m46-pdf-control" or s.get("pids_limit") == 16),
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

    def inspect_config(self):
        self.inspect_positive_config()
        for name in ("m46-pdf-raw", "m46-pdf-monitor", "m46-api"):
            if name not in self.config["services"]:
                continue
            s = self.config["services"][name]
            check(
                s.get("read_only") is True
                and s.get("cap_drop") == ["ALL"]
                and s.get("security_opt") == ["no-new-privileges:true"]
                and s.get("ipc") == "none"
                and s.get("pids_limit") == 64,
                "unexpected positive process boundary",
            )
            if name != "m46-api":
                check(
                    s.get("user") == "1000:1000"
                    and int(s.get("mem_limit", 0)) == 256 * 1024**2
                    and float(s.get("cpus", 0)) == 0.5
                    and s.get("tmpfs")
                    == ["/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777"],
                    "unexpected raw/monitor resource boundary",
                )

    def attest_positive(self):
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
            if name in ("m46-pdf-fixtures", "m46-pdf-unit"):
                check(
                    host.get("NetworkMode") == "none"
                    and actual_networks in (set(), {"none"}),
                    "credentialless fixture must have no network",
                )
            else:
                check(
                    actual_networks
                    == {self.project + "_" + n for n in dry.NETWORKS[name]},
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
            if name in ("m46-pdf-verifier", "m46-pdf-control", "m46-pdf-unit"):
                check(
                    x["Config"].get("User") == "65532:65532"
                    and host.get("ReadonlyRootfs") is True
                    and host.get("CapDrop") == ["ALL"]
                    and not host.get("CapAdd")
                    and host.get("SecurityOpt") == ["no-new-privileges:true"]
                    and host.get("IpcMode") == "none"
                    and host.get("Memory") == host.get("MemorySwap") == 512 * 1024**2
                    and host.get("NanoCpus") == 1000000000
                    and (name == "m46-pdf-control" or host.get("PidsLimit") == 16),
                    "actual verifier resource boundary mismatch",
                )
        for name, nid in self.networks.items():
            net = self.get("network", nid)
            check(
                net.get("Internal") == (name != "m46-signature-egress")
                and set(net.get("Containers", {}))
                <= {self.service(s) for s in base.SERVICES if name in dry.NETWORKS[s]},
                "foreign network member",
            )

    def attest(self):
        self.attest_positive()
        for name in ("m46-pdf-raw", "m46-pdf-monitor", "m46-api"):
            if name not in self.containers:
                continue
            x = self.get("container", self.service(name))
            h = x["HostConfig"]
            check(
                h.get("ReadonlyRootfs") is True
                and h.get("CapDrop") == ["ALL"]
                and not h.get("CapAdd")
                and h.get("SecurityOpt") == ["no-new-privileges:true"]
                and h.get("IpcMode") == "none"
                and h.get("PidsLimit") == 64,
                "actual positive process boundary",
            )
            if name != "m46-api":
                check(
                    x["Config"]["User"] == "1000:1000"
                    and h.get("Memory") == 256 * 1024**2
                    and h.get("NanoCpus") == 500000000
                    and h.get("Tmpfs")
                    == {"/tmp": "rw,noexec,nosuid,nodev,size=16m,mode=1777"},
                    "actual raw/monitor resource boundary",
                )

    def build_pdf(self, role, dockerfile, parent=None, target=None):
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
        if target:
            check(
                target in {"final", "controlled", "unit-tests"},
                "unexpected positive image target",
            )
            args += ["--target", target]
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
        self.build_pdf(
            "PDF_POSITIVE",
            "services/m46-pdf-profile/positive_verify/Dockerfile",
            "PDF",
            target="controlled" if self.mode == "controlled" else "final",
        )
        if self.mode == "controlled":
            self.build_pdf(
                "PDF_POSITIVE_UNIT",
                "services/m46-pdf-profile/positive_verify/Dockerfile",
                "PDF",
                target="unit-tests",
            )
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
                    f"SELECT jsonb_agg(jsonb_build_object('ordinal',ordinal,'object_id',object_id,'page',page,'raw_offset',raw_offset,'raw_size',raw_size,'raw_sha',encode(raw_sha,'hex'),'decoded_size',decoded_size,'decoded_sha',encode(decoded_sha,'hex')) ORDER BY ordinal) FROM m46.pdf_positive_expected_stream WHERE fixture_id='{fid}';"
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
                "/app/m46-pdf-positive-http.mjs",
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

    def raw_verifier(self, doc):
        # MaxThreads=1: wait actual raw-recorded state before independent
        # verifier raw+all decoded INSTREAM; raw only waits for current monitor/peer close.
        self.assert_target()
        log = self.scratch / "pdf-positive-raw.log"
        with log.open("w", encoding="utf-8") as output:
            raw = subprocess.Popen(
                [
                    self.binary,
                    "exec",
                    self.service("m46-pdf-raw"),
                    "node",
                    "dist/scan-worker/m46-pdf-positive-raw.js",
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
                        "PDF_POSITIVE_RAW_RECORDED"
                        in log.read_text(encoding="utf-8").splitlines()
                    ):
                        break
                    time.sleep(0.1)
                else:
                    raise Error("actual raw original observation timed out")
                check(
                    self.sql(
                        f"SELECT count(*) FROM m46.pdf_positive_claim_binding b JOIN m46.pdf_positive_raw_evidence r USING(job_id,job_version) WHERE b.document_id='{doc}' AND r.observation->>'raw_reply'='NO_DETECTION' AND r.observation->>'complete_trailer'='true';"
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
                            "positive_verify.parent",
                            doc,
                        ],
                        timeout=max(1, deadline - time.monotonic()),
                    )
                    == "PDF_POSITIVE_VERIFIER_RECORDED",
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
                f"""SELECT jsonb_agg(jsonb_build_object('receipt',q.receipt,'receiptSha',encode(q.receipt_sha,'hex'),'raw',r.observation,'rawSha',encode(r.body_sha,'hex'),'verifier',v.candidate,'verifierSha',encode(v.body_sha,'hex'),'manifestSha',encode(v.manifest_sha,'hex'),'rawProducer',r.producer,'verifierProducer',v.producer,'challengeProducer',c.producer,'snapshotSha',encode(c.snapshot_sha,'hex'),'snapshotText',c.snapshot_text,'rawAfter',r.probe_after_ms,'verifierAfter',v.probe_after_ms,'healthBefore',h.probe_before_ms,'healthAfter',h.probe_after_ms,'healthEpoch',h.epoch,'healthInstance',h.instance,'healthFingerprint',encode(h.fingerprint,'hex'),'healthReady',h.ready,'healthFresh',(h.observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp() AND h.probe_after_ms BETWEEN floor(extract(epoch FROM clock_timestamp())*1000)::bigint-5000 AND floor(extract(epoch FROM clock_timestamp())*1000)::bigint),'streamAuthMs',floor(extract(epoch FROM a.authorized_at)*1000)::bigint,'claimGeneration',b.corpus_generation,'claimLease',encode(b.lease_hash,'hex'),'jobFinalize',encode(j.finalize_fingerprint,'hex'),'claimEpoch',b.health_epoch,'claimInstance',b.scanner_instance,'claimFingerprint',encode(b.fingerprint,'hex'),'claimFixture',b.fixture_id,'claimJobVersion',b.job_version,'claimSha',encode(b.sha,'hex'),'claimSize',b.size_bytes,'job',j.id,'jobStatus',j.status,'failure',j.failure_code,'jobVersion',j.version,'completedVersion',j.completed_job_version,'sameLease',j.completed_lease_token_hash=b.lease_hash,'released',j.lease_token_hash IS NULL AND j.lease_expires_at IS NULL,'sourceState',d.safety_state,'sourceSha',encode(d.sha256,'hex'),'sourceSize',d.size_bytes,'document',d.id,'inquiry',d.inquiry_id)) FROM m46.pdf_positive_claim_binding b JOIN m46.pdf_positive_stream_access a USING(job_id,job_version) JOIN m46.pdf_positive_raw_evidence r USING(job_id,job_version) JOIN m46.pdf_positive_challenge c USING(job_id,job_version) JOIN m46.pdf_positive_verifier_evidence v USING(job_id,job_version) JOIN m46.pdf_positive_receipt q USING(job_id,job_version) JOIN public.inquiry_source_document_scan_job j ON j.id=b.job_id JOIN public.inquiry_source_document d ON d.id=b.document_id CROSS JOIN m46.pdf_positive_health h WHERE b.document_id='{doc}' AND h.singleton;"""
            )
        )
        check(
            isinstance(rows, list) and len(rows) == 1,
            "missing unique bound positive receipt",
        )
        x = rows[0]
        receipt = x["receipt"]
        raw = x["raw"]
        verifier = x["verifier"]
        check(
            receipt == raw_receipt
            and receipt["authority"] == "SEALED_PDF_SCAN_ONLY"
            and receipt["schema"] == "m46-pdf-db-positive-receipt-v1"
            and receipt["profile"] == "PDF-TEXT-1"
            and receipt["policy"] == "spec-processing-v1"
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
            and x["inquiry"] == iq
            and receipt["corpus_generation"]
            == x["claimGeneration"]
            == raw["corpus_generation"]
            and raw["lease_hash"] == x["claimLease"]
            and raw["started_ms"] <= x["streamAuthMs"] <= raw["finished_ms"],
            "receipt source/claim and one-shot actual stream identity mismatch",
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
            and raw["schema"] == "m46-pdf-positive-raw-observation-v1"
            and raw["profile"] == "PDF-TEXT-1"
            and raw["policy"] == "spec-processing-v1"
            and raw["fixture_id"] == fixture["fixture_id"]
            and raw["job_id"] == x["job"]
            and raw["document_id"] == doc
            and raw["inquiry_id"] == iq
            and raw["source_sha256"] == fixture["sha"]
            and raw["source_size"] == fixture["size"]
            and verifier["schema"] == "m46-pdf-positive-observation-candidate-v1"
            and verifier["authority"] == "NONE"
            and verifier["requires_db_reread"] is True
            and verifier["observed_environment"] == "ISOLATED_SIDECAR"
            and canonical(verifier["lease_snapshot"]).decode("ascii")
            == x["snapshotText"],
            "independent exact raw/decoded member observation mismatch",
        )
        check(
            x["rawProducer"] == ROLES["raw"][0]
            and x["verifierProducer"] == x["challengeProducer"] == ROLES["verifier"][0]
            and x["healthReady"] is True
            and x["healthFresh"] is True
            and x["healthBefore"] > max(raw["finished_ms"], verifier["finished_ms"])
            and x["healthBefore"] < x["healthAfter"]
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
            receipt["job_status"] == x["jobStatus"] == "COMPLETE"
            and receipt["source_state"] == x["sourceState"] == "CLEAN"
            and x["failure"] is None
            and x["sameLease"]
            and x["released"]
            and receipt["completed_job_version"]
            == x["completedVersion"]
            == x["claimJobVersion"]
            and receipt["current_job_version"]
            == x["jobVersion"]
            == x["claimJobVersion"] + 1,
            "fixed positive terminal outcome mismatch",
        )
        finalize = {
            "schema": "m46-pdf-positive-finalize-v1",
            "profile": "PDF-TEXT-1",
            "policy": "spec-processing-v1",
            "job_id": x["job"],
            "document_id": doc,
            "inquiry_id": iq,
            "fixture_id": fixture["fixture_id"],
            "job_version": x["claimJobVersion"],
            "lease_hash": x["claimLease"],
            "source_sha256": fixture["sha"],
            "source_size": fixture["size"],
            "raw_body_sha256": x["rawSha"],
            "verifier_body_sha256": x["verifierSha"],
            "manifest_sha256": x["manifestSha"],
            "corpus_generation": x["claimGeneration"],
            "health_epoch": x["claimEpoch"],
            "scanner_instance": x["claimInstance"],
            "scanner_fingerprint": x["claimFingerprint"],
            "closed_at_ms": receipt["closed_at_ms"],
            "result": "CLEAN",
        }
        check(
            digest(canonical(finalize)) == x["jobFinalize"],
            "actual positive job finalization fingerprint mismatch",
        )
        check(
            self.sql(
                f"SELECT count(*) FROM public.audit_event WHERE action='inquiry.document.scan_state_changed' AND operator_label='inquiry-pdf-positive-scanner' AND entity_id='{doc}' AND reason_code='SCAN_CLEAN' AND outcome='SUCCESS';"
            )
            == "1",
            "missing exact positive scan audit",
        )
        self.observed(
            "real private original plus independent decoded scanner proof, exact immutable scan-only receipt and COMPLETE/CLEAN for "
            + fixture["fixture_id"]
        )
        return (
            receipt["health_epoch"],
            receipt["scanner_instance"],
            receipt["scanner_fingerprint"],
        )

    def role_sql(self, kind, statement):
        role, _, password, _ = ROLES[kind]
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
        return base.run(args, data=statement)

    def login_acl(self):
        for kind, (role, group, _, _) in ROLES.items():
            assertions = [
                f"current_user='{role}' AND session_user=current_user AND current_database()='stdu_m46_isolated'",
                f"pg_has_role(session_user,'{group}','USAGE') AND NOT pg_has_role(session_user,'{group}','SET')",
                "NOT pg_has_role(session_user,'stdu_scan_worker','MEMBER')",
                f"NOT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.roleid JOIN pg_roles p ON p.oid=m.member WHERE p.rolname=session_user AND (g.rolname<>'{group}' OR m.admin_option OR m.set_option OR NOT m.inherit_option))",
                "NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin))",
                *(
                    f"NOT has_table_privilege(session_user,'m46.pdf_positive_{t}','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')"
                    for t in TABLES
                ),
                *(
                    f"{'' if kind == family else 'NOT '}has_function_privilege(session_user,'{fn}','EXECUTE')"
                    for family, fs in FUNCS.items()
                    for fn in fs
                ),
                *(
                    f"NOT has_function_privilege(session_user,'{fn}','EXECUTE')"
                    for fn in (*OLD_FUNCS, READ_AUTH)
                ),
            ]
            sql = (
                "SELECT "
                + " AND ".join(assertions)
                + "; DO $$ BEGIN BEGIN PERFORM 1 FROM m46.pdf_positive_receipt; RAISE EXCEPTION 'UNEXPECTED_READ'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; BEGIN UPDATE m46.pdf_positive_receipt SET receipt=receipt WHERE false; RAISE EXCEPTION 'UNEXPECTED_WRITE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;"
            )
            check(
                self.role_sql(kind, sql) == "t",
                "actual dedicated positive role isolation refused",
            )
        check(
            self.sql(
                "SELECT has_function_privilege('stdu_runtime','m46.pdf_positive_read_authorized(uuid,integer,bytea)','EXECUTE') AND NOT has_table_privilege('stdu_runtime','m46.pdf_positive_receipt','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AND NOT has_table_privilege('stdu_runtime','m46.pdf_positive_qualified_source','SELECT');"
            )
            == "t",
            "staff role positive ACL",
        )
        self.observed(
            "actual separate positive role TCP login, no old scanner membership/EXECUTE, no direct receipt or qualification table authority"
        )

    def old_generic_claim_denied(self, doc):
        # The actual legacy scanner login may normally claim ordinary jobs.
        # At this exact stage the only outstanding job is the sealed PDF;
        # dedicated disjoint-job guard must reject the old generic claim.
        check(
            self.sql(
                f"SELECT count(*) FROM public.inquiry_source_document_scan_job WHERE status='PENDING' AND source_document_id='{doc}' AND lease_token_hash IS NULL;"
            )
            == "1"
            and self.sql(
                "SELECT count(*) FROM public.inquiry_source_document_scan_job WHERE status='PENDING';"
            )
            == "1",
            "old generic negative must target only real sealed job",
        )
        hash_value = secrets.token_hex(32)
        request = str(uuid.uuid4())
        stmt = f"DO $$ BEGIN BEGIN PERFORM public.inquiry_scan_claim(decode('{hash_value}','hex'),'{request}'::uuid); RAISE EXCEPTION 'UNEXPECTED_OLD_GENERIC_CLAIM'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;"
        args = [
            "docker",
            "exec",
            "-i",
            "-e",
            "PGPASSWORD=" + self.env["M46_SCANNER_PASSWORD"],
            self.service("m46-postgres"),
            "psql",
            "-X",
            "-w",
            "-v",
            "ON_ERROR_STOP=1",
            "-h",
            "127.0.0.1",
            "-U",
            "stdu_m46_scan_test",
            "-d",
            "stdu_m46_isolated",
            "-Atq",
        ]
        base.run(args, data=stmt)
        check(
            self.sql(
                f"SELECT count(*) FROM public.inquiry_source_document_scan_job WHERE source_document_id='{doc}' AND status='PENDING' AND lease_token_hash IS NULL AND attempt_count=0;"
            )
            == "1",
            "legacy generic claim mutated sealed PDF",
        )
        self.observed(
            "actual old scanner TCP login denied generic claim on sole pending sealed PDF, no job mutation"
        )

    def denied_sql(self, kind, call):
        # Only the exact known privilege/contract denial is accepted; a runtime
        # SQL failure or successful write is never counted as a negative pass.
        return self.role_sql(
            kind,
            f"DO $$ BEGIN BEGIN PERFORM {call}; RAISE EXCEPTION 'UNEXPECTED_POSITIVE_CALL'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;",
        )

    def negative_upload(self):
        result = parse(self.http("upload-negative", {}))
        _, size, sha = NEGATIVE
        check(
            set(result) == {"reference", "intentId", "sha", "size"}
            and REF.fullmatch(result["reference"])
            and UUID.fullmatch(result["intentId"])
            and result["sha"] == sha
            and result["size"] == size,
            "unsupported PDF actual receipt identity",
        )
        rows = parse(
            self.sql(
                f"""SELECT jsonb_agg(jsonb_build_object('documentId',d.id,'inquiryId',d.inquiry_id,'sha',encode(d.sha256,'hex'),'size',d.size_bytes,'state',d.safety_state,'mime',d.detected_mime_type)) FROM public.inquiry_source_document d JOIN public.inquiry i ON i.id=d.inquiry_id WHERE i.public_reference='{result["reference"]}' AND d.upload_intent_id='{result["intentId"]}';"""
            )
        )
        check(
            isinstance(rows, list)
            and len(rows) == 1
            and rows[0]["sha"] == sha
            and rows[0]["size"] == size
            and rows[0]["state"] == "QUARANTINED"
            and rows[0]["mime"] == "application/pdf"
            and all(UUID.fullmatch(rows[0][k]) for k in ("documentId", "inquiryId")),
            "unsupported PDF actual DB readback",
        )
        return {k: rows[0][k] for k in ("documentId", "inquiryId")}

    def denied_http(self, identity, state, assign=True):
        check(
            self.http("deny", {**identity, "expectedState": state, "assign": assign})
            == "PASS actual assigned engineer PDF scan-only extraction deny and L0",
            "actual staff extraction/L0 denial",
        )

    def current_qualified(self, doc, fixture):
        check(
            self.sql(
                f"""SELECT count(*) FROM m46.pdf_positive_qualified_source q JOIN public.inquiry_source_document d ON d.id=q.document_id JOIN public.inquiry_source_document_scan_job j ON j.id=q.job_id JOIN m46.pdf_positive_receipt r USING(job_id,job_version) WHERE q.document_id='{doc}' AND q.fixture_id='{fixture["fixture_id"]}' AND encode(q.sha,'hex')='{fixture["sha"]}' AND q.size_bytes={fixture["size"]} AND q.mime='application/pdf' AND q.profile='PDF-TEXT-1' AND q.policy='spec-processing-v1' AND q.receipt_sha=r.receipt_sha AND q.inquiry_id=d.inquiry_id AND q.storage_key=d.storage_key AND q.sha=d.sha256 AND q.size_bytes=d.size_bytes AND d.safety_state='CLEAN' AND j.status='COMPLETE' AND q.job_version=j.completed_job_version AND q.lease_hash=j.completed_lease_token_hash AND q.scan_fingerprint=j.finalize_fingerprint AND q.scanner_deadline>clock_timestamp() AND q.health_deadline>clock_timestamp();"""
            )
            == "1",
            "missing exact current qualified sealed PDF receipt",
        )

    def replay_and_private_denials(self, identity):
        doc = identity["documentId"]
        row = parse(
            self.sql(
                f"SELECT jsonb_build_object('job',job_id,'version',job_version,'lease',encode(lease_hash,'hex')) FROM m46.pdf_positive_claim_binding WHERE document_id='{doc}';"
            )
        )
        check(
            set(row) == {"job", "version", "lease"}
            and UUID.fullmatch(row["job"])
            and type(row["version"]) is int
            and row["version"] > 0
            and HEX.fullmatch(row["lease"]),
            "invalid retained claim identity",
        )
        # Actual role calls with valid closed prior binding and exact request
        # must deny replay. No new receipt can be manufactured.
        rq = str(uuid.uuid4())
        self.denied_sql(
            "raw",
            f"m46.pdf_positive_close('{row['job']}'::uuid,{row['version']},decode('{row['lease']}','hex'),'{rq}'::uuid)",
        )
        # Separate actual HTTP listeners, only the private owned raw service
        # network. Guessed lease on completed job and old listener both deny.
        output = base.run(
            [
                "docker",
                "exec",
                self.service("m46-pdf-raw"),
                "node",
                "-e",
                """const assert=require('node:assert/strict');const{randomBytes}=require('node:crypto');(async()=>{const[job,version]=process.argv.slice(1);const headers={'Content-Length':'0','x-scan-lease-token':randomBytes(32).toString('base64url'),'x-scan-job-version':version};for(const [port,prefix] of [[9012,'inquiry-pdf-positive-scan'],[9011,'inquiry-scan']]){const r=await fetch('http://m46-api-stream:'+port+'/internal/'+prefix+'/jobs/'+job+'/content',{method:'POST',headers,signal:AbortSignal.timeout(8000)});assert.equal(r.status,404);assert.equal((await r.arrayBuffer()).byteLength,0);}console.log('PRIVATE_DENIED');})().catch(()=>process.exitCode=1)""",
                row["job"],
                str(row["version"]),
            ],
            timeout=20,
        )
        check(output == "PRIVATE_DENIED", "private original replay/old stream denial")

    def no_processing_authority(self, positive_count):
        check(
            self.sql("SELECT count(*) FROM m46.pdf_positive_receipt;")
            == str(positive_count)
            and self.sql(
                "SELECT count(*) FROM public.inquiry_source_document WHERE safety_state='CLEAN';"
            )
            == str(positive_count)
            and all(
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
                "SELECT to_regclass('m46.pdf_dry_receipt') IS NULL AND to_regclass('m46.technical_handoff') IS NULL;"
            )
            == "t",
            "unexpected dry upgrade, generic CSV admission, processing or lost receipts",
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
        check(
            self.sql("SELECT count(*) FROM m46.pdf_positive_corpus WHERE enabled;")
            == "2"
            and self.sql(
                "SELECT count(*) FROM m46.fixture_corpus c JOIN m46.pdf_positive_corpus p USING(sha,size_bytes);"
            )
            == "0",
            "sealed PDF not fresh/distinct from old corpus",
        )
        self.no_processing_authority(0)
        self.finish("m46-signatures", 420)
        self.start("m46-clamd")
        self.healthy("m46-clamd", 180)
        self.start("m46-api", "m46-pdf-monitor", "m46-pdf-raw", "m46-pdf-verifier")
        self.attest()
        self.wait_ready_api()
        self.wait_sql(
            "SELECT count(*) FROM m46.pdf_positive_health WHERE singleton AND ready AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();",
            "1",
            timeout=40,
            description="positive dedicated real monitor readiness",
        )
        # Forged malformed evidence cannot create even one observation. Real
        # scanner roles and no fake verdict used here.
        self.denied_sql("raw", "m46.pdf_positive_record_raw('{}')")
        self.denied_sql("verifier", "m46.pdf_positive_record_verifier('{}')")
        check(
            self.sql("SELECT count(*) FROM m46.pdf_positive_raw_evidence;") == "0"
            and self.sql("SELECT count(*) FROM m46.pdf_positive_verifier_evidence;")
            == "0",
            "forged observation persisted",
        )
        epoch = None
        identities = []
        for fixture in generated:
            identity = self.upload(fixture)
            self.old_generic_claim_denied(identity["documentId"])
            self.denied_http(identity, "QUARANTINED")
            receipt = self.raw_verifier(identity["documentId"])
            current = self.readback(fixture, identity, receipt)
            check(
                epoch is None or current == epoch,
                "monitor epoch/instance changed across real sealed PDF fixtures",
            )
            epoch = current
            self.current_qualified(identity["documentId"], fixture)
            self.replay_and_private_denials(identity)
            self.denied_http(identity, "CLEAN", assign=False)
            identities.append((identity, fixture))
        check(
            self.sql("SELECT count(*) FROM m46.pdf_positive_qualified_source;") == "2"
            and self.sql(
                "SELECT coalesce(sum(jsonb_array_length(candidate->'manifest'->'streams')),0) FROM m46.pdf_positive_verifier_evidence;"
            )
            == "34",
            "missing actual complete positive profiles",
        )
        self.no_processing_authority(2)
        negative = self.negative_upload()
        doc = negative["documentId"]
        self.denied_sql(
            "raw",
            f"m46.pdf_positive_claim('{doc}'::uuid,decode('{secrets.token_hex(32)}','hex'),'{uuid.uuid4()}'::uuid)",
        )
        self.denied_http(negative, "QUARANTINED")
        check(
            self.sql(
                f"SELECT count(*) FROM m46.pdf_positive_claim_binding WHERE document_id='{doc}';"
            )
            == "0"
            and self.sql(
                f"SELECT count(*) FROM public.inquiry_source_document d JOIN public.inquiry_source_document_scan_job j ON j.source_document_id=d.id WHERE d.id='{doc}' AND d.safety_state='QUARANTINED' AND j.status='PENDING' AND j.lease_token_hash IS NULL;"
            )
            == "1",
            "unsupported PDF received positive claim",
        )
        first, second = identities
        fid = first[1]["fixture_id"]
        doc = first[0]["documentId"]
        oldgen = int(
            self.sql(
                f"SELECT generation FROM m46.pdf_positive_corpus WHERE fixture_id='{fid}';"
            )
        )
        self.sql(
            f"UPDATE m46.pdf_positive_corpus SET enabled=false WHERE fixture_id='{fid}';"
        )
        check(
            self.sql(
                f"SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id='{doc}';"
            )
            == "0",
            "revocation did not invalidate qualification",
        )
        self.current_qualified(second[0]["documentId"], second[1])
        self.sql(
            f"UPDATE m46.pdf_positive_corpus SET enabled=true WHERE fixture_id='{fid}';"
        )
        check(
            int(
                self.sql(
                    f"SELECT generation FROM m46.pdf_positive_corpus WHERE fixture_id='{fid}';"
                )
            )
            > oldgen
            and self.sql(
                f"SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id='{doc}';"
            )
            == "0",
            "revoked corpus identity revived",
        )
        self.current_qualified(second[0]["documentId"], second[1])
        self.assert_target()
        base.run(
            ["docker", "stop", "-t", "5", self.service("m46-pdf-monitor")], timeout=15
        )
        self.wait_sql(
            "SELECT count(*) FROM m46.pdf_positive_qualified_source;",
            "0",
            timeout=18,
            description="actual monitor readiness expiry invalidates remaining qualification",
        )
        # Cross the full heartbeat freshness bound, not just the short probe TTL.
        time.sleep(11)
        oldepoch = epoch[0]
        check(type(oldepoch) is int and oldepoch > 0, "invalid real epoch")
        self.start("m46-pdf-monitor")
        self.wait_sql(
            f"SELECT count(*) FROM m46.pdf_positive_health WHERE singleton AND ready AND epoch>{oldepoch} AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();",
            "1",
            timeout=40,
            description="genuine monitor recovery rotates epoch",
        )
        check(
            self.sql("SELECT count(*) FROM m46.pdf_positive_qualified_source;") == "0",
            "old proof revived after genuine scanner epoch gap",
        )
        for identity, _ in identities:
            self.denied_http(identity, "CLEAN", assign=False)
        self.no_processing_authority(2)
        check(
            self.sql("SELECT count(*) FROM m46.pdf_positive_receipt;") == "2"
            and self.sql("SELECT count(*) FROM m46.pdf_positive_claim_binding;") == "2"
            and self.sql("SELECT count(*) FROM m46.pdf_positive_raw_evidence;") == "2"
            and self.sql("SELECT count(*) FROM m46.pdf_positive_verifier_evidence;")
            == "2"
            and self.sql("SELECT count(*) FROM m46.pdf_positive_stream_access;") == "2",
            "forged/replay/revoke changed durable proof inventory",
        )
        self.ledger.update(
            authority="SEALED_PDF_SCAN_ONLY",
            documents=2,
            decoded_streams=34,
            unsupported_documents=1,
            current_qualifications=0,
            positive_receipts=2,
            forged_replay_denied=True,
            revocation_epoch_denied=True,
            old_generic_admission_denied=True,
            processing_denied=True,
            l0_denied=True,
            result="PASS_REAL_ISOLATED_SEALED_PDF_SCAN_ONLY",
        )
        self.observed(
            "two real positive PDF scan-only receipts, exact 34 decoded streams and current qualification; forged/replay/unsupported/revoke/stale/new epoch deny, no processing or original access"
        )

    def controlled(self):
        # Pure pinned image runs separately, entirely without DB/scan/host or
        # credential-bearing environment; artificial observations aren't in
        # the genuine image. Count actual unittest output and Docker exit.
        self.start("m46-pdf-unit")
        self.finish("m46-pdf-unit", 100)
        measured = subprocess.run(
            [self.binary, "logs", self.service("m46-pdf-unit")],
            check=False,
            capture_output=True,
            text=True,
            env=self.client,
            cwd=base.ROOT,
            timeout=15,
        )
        log = measured.stdout + "\n" + measured.stderr
        check(
            measured.returncode == 0
            and len(log) <= 65536
            and len(
                [
                    line
                    for line in log.splitlines()
                    if re.fullmatch(r"Ran 18 tests in [0-9.]+s", line)
                ]
            )
            == 1
            and "OK" in log.splitlines(),
            "pinned networkless positive verifier unit suite absent",
        )
        self.ledger.update(unit_tests=18, unit_networkless=True)
        self.observed(
            "actual pinned networkless positive verifier unit image: all 18 tests PASS; no DB/scanner credential"
        )
        self.start("m46-postgres")
        self.healthy("m46-postgres", 75)
        self.start("m46-init")
        self.finish("m46-init", 250)
        check(
            self.sql("SELECT count(*) FROM public.inquiry_source_document;") == "0"
            and self.sql("SELECT count(*) FROM m46.pdf_positive_corpus WHERE enabled;")
            == "0",
            "controlled fresh disabled corpus",
        )
        self.login_acl()
        self.start("m46-pdf-control")
        self.attest()
        self.finish("m46-pdf-control", 240)
        log = base.run(["docker", "logs", self.service("m46-pdf-control")])
        check(
            "CONTROLLED PDF POSITIVE DB CONTRACT ONLY PASS" in log.splitlines(),
            "controlled positive SQL matrix marker absent",
        )
        self.ledger["result"] = "PASS_CONTROLLED_POSITIVE_DB_CONTRACT_ONLY"
        self.observed(
            "separate fresh controlled SQL matrix only; no genuine scanner observation claimed"
        )

    def test(self):
        (self.genuine if self.mode == "genuine" else self.controlled)()


def main():
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument("--genuine", action="store_true")
    modes.add_argument("--controlled", action="store_true")
    args = parser.parse_args()
    mode = "genuine" if args.genuine else "controlled"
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
            prefix="stdu-pdf-positive-" + mode + "-", dir=os.getenv("RUNNER_TEMP")
        )
    )
    client, binary = dry.establish_client(scratch)
    context, revision = dry.committed_source(scratch)
    base.ROOT = context
    dry.NETWORKS["m46-pdf-unit"] = set()
    base.SERVICES = dry.GENUINE if args.genuine else dry.CONTROL | {"m46-pdf-unit"}
    base.NETS = (
        {"m46-db", "m46-cache", "m46-stream", "m46-scan", "m46-signature-egress"}
        if args.genuine
        else {"m46-db"}
    )
    base.FILES = (
        [
            context / "infra/isolated-clam/compose.yaml",
            context / "infra/compose/compose.m46-ci-overrides.yaml",
            context / "infra/compose/compose.m46-pdf-positive.yaml",
        ]
        if args.genuine
        else [context / "infra/compose/compose.m46-pdf-positive-control.yaml"]
    )
    trial = PositiveTrial(client, binary, revision, mode)

    def interrupted(*_):
        raise Error("positive PDF trial interrupted")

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
                "PDF POSITIVE RESOURCE REPORT: "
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
            "PDF positive trial failed: "
            + (str(e) if isinstance(e, Error) else type(e).__name__),
            file=sys.stderr,
        )
        sys.exit(1)
