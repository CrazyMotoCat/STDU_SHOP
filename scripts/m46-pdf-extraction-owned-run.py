"""Actual isolated 09 sealed PDF extraction, independent from 08 scan-only job."""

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
    "m46_positive_trial", ROOT / "scripts/m46-pdf-positive-owned-run.py"
)
positive = importlib.util.module_from_spec(MOD)
MOD.loader.exec_module(positive)
dry, base = positive.dry, positive.base
Error, check, parse = positive.Error, positive.check, positive.parse
UUID = positive.UUID
MODE = "sealed-synthetic-v1"
PROCESSOR = "stdu_m46_pdf_processor_test"
PASSWORD = "M46_PDF_PROCESSOR_PASSWORD"
DSN = "M46_PDF_PROCESSOR_DATABASE_URL"
DIGESTS = {
    2: "5cee58d06a8bb7fa9e26936ee08d40d75389ba7a6dcb5ff401e5f01a762008d2",
    16: "e588d8b1161d3abed331a536234f6ce2a3294acbb37f5c74a7b69b2272b406eb",
}


def expected_result(fixture):
    """Independent exact fixture recipe, not actual parser or TS projection code."""
    pages = fixture["pages"]
    width = 1 if pages == 2 else 2
    rows = []
    for page in range(1, pages + 1):
        for stream in range(width):
            sku, qty = f"MX{page + 16}-{stream}", f"{page + stream}.125"
            for i, text in enumerate(
                ("SKU | QUANTITY | UNIT", f"{sku} | {qty} | pcs"), 1
            ):
                line, header = stream * 2 + i, i == 1
                rows.append(
                    {
                        "ordinal": len(rows) + 1,
                        "coordinate": {
                            "row_start": line,
                            "row_end": line,
                            "sheet": None,
                            "page": page,
                        },
                        "row_kind": "HEADER" if header else "DATA",
                        "hierarchy": [],
                        "original_text": text,
                        "original_cells": [
                            {
                                "column": col,
                                "coordinate": f"P{page}:L{line}:C{col}",
                                "value": value,
                                "kind": "TEXT",
                            }
                            for col, value in enumerate(text.split("|"), 1)
                        ],
                        "parsed_fields": {
                            "name": None,
                            "sku": None if header else sku,
                            "unit": None if header else "pcs",
                            "quantity_decimal": None if header else qty,
                            "notes": None,
                        },
                        "mapping_confidence": "NOT_DATA"
                        if header
                        else "EXPLICIT_COLUMNS",
                        "warnings": [],
                    }
                )
    result = {
        "contract_version": "R1-011-synthetic-candidates-draft.1",
        "parser_version": "specification-extraction/0.1.0",
        "original": {
            "sha256": fixture["sha"],
            "size_bytes": fixture["size"],
            "format": "PDF",
        },
        "status": "CANDIDATES_ONLY" if width == 1 else "NEEDS_MANUAL_REVIEW",
        "candidates": rows,
        "warnings": [] if width == 1 else ["PDF_OVERLAPPING_STREAMS"],
        "csv_encoding": None,
        "csv_delimiter": None,
        "decimal_separator": ".",
        "sheet_names": [],
        "page_count": pages,
    }
    check(
        positive.digest(positive.canonical(result)) == DIGESTS[pages],
        "independent sealed projection digest",
    )
    return result


class ExtractionTrial(positive.PositiveTrial):
    def __init__(self, client, binary, revision, mode):
        super().__init__(client, binary, revision, mode)
        roles = (
            {"PDF_PARSER"}
            if mode == "genuine"
            else {"PDF_PARSER_UNIT", "PDF_EXTRACT_DB"}
        )
        for role in roles:
            tag = f"{self.project}-{role.lower().replace('_', '-')}:trial"
            self.owned_tags[role] = tag
            self.env["M46_" + role + "_IMAGE"] = tag
        self.env[PASSWORD] = secrets.token_urlsafe(34)
        self.env["M46_PDF_PARSER_TOKEN"] = secrets.token_urlsafe(32)
        self.ledger.update(
            evidence="GENUINE_SEALED_PDF_EXTRACTION_ONLY"
            if mode == "genuine"
            else "CONTROLLED_PDF_EXTRACTION_DB_ONLY",
            extracted_documents=0,
            extracted_candidates=0,
        )
        self.save()

    def expected_env(self, name):
        if name == "m46-parser":
            return {
                **positive.ISOLATED,
                "HOME": "/tmp",
                "M46_PDF_PARSER_TOKEN": self.env["M46_PDF_PARSER_TOKEN"],
            }
        if name == "m46-parser-unit":
            return {"HOME": "/tmp"}
        e = super().expected_env(name)
        dsn = f"postgresql://{PROCESSOR}:{self.env[PASSWORD]}@m46-postgres/stdu_m46_isolated"
        if name in ("m46-api", "m46-init", "m46-pdf-control"):
            e["M46_PDF_EXTRACTION"] = MODE
        if name == "m46-init":
            e[PASSWORD] = self.env[PASSWORD]
        if name == "m46-api":
            e.update(
                {
                    DSN: dsn,
                    "M46_PDF_PARSER_URL": "http://m46-pdf-parser:8000",
                    "M46_PDF_PARSER_TOKEN": self.env["M46_PDF_PARSER_TOKEN"],
                }
            )
        if name == "m46-pdf-control":
            e[DSN] = dsn
            e["M46_PDF_EXTRACT_PROOF_OWNER_URL"] = e.pop("M46_PDF_POS_PROOF_OWNER_URL")
        return e

    def expected_mounts(self, name):
        if name in ("m46-parser", "m46-parser-unit"):
            return {}
        mounts = super().expected_mounts(name)
        if name == "m46-init":
            mounts["/repo/scripts/m46-pdf-extraction-init.mjs"] = str(
                base.ROOT / "scripts/m46-pdf-extraction-init.mjs"
            )
        if name == "m46-api":
            mounts["/app/m46-pdf-extraction-http.mjs"] = str(
                base.ROOT / "scripts/m46-pdf-extraction-http.mjs"
            )
        return mounts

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
                == (
                    "none"
                    if name in ("m46-pdf-fixtures", "m46-pdf-unit", "m46-parser-unit")
                    else None
                ),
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
            if name in (
                "m46-pdf-verifier",
                "m46-pdf-control",
                "m46-pdf-unit",
                "m46-parser",
                "m46-parser-unit",
            ):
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
            if name in ("m46-pdf-fixtures", "m46-pdf-unit", "m46-parser-unit"):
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
            if name in (
                "m46-pdf-verifier",
                "m46-pdf-control",
                "m46-pdf-unit",
                "m46-parser",
                "m46-parser-unit",
            ):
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

    def inspect_config(self):
        super().inspect_config()
        services = self.config["services"]
        if self.mode == "genuine":
            check(
                services["m46-parser"]["networks"]["m46-pdf-parse"].get("aliases")
                == ["m46-pdf-parser"]
                and set(services["m46-api"]["networks"])
                == {"m46-db", "m46-cache", "m46-stream", "m46-pdf-parse"},
                "exact dedicated API/parser network",
            )
        else:
            check(
                set(services)
                == {
                    "m46-postgres",
                    "m46-init",
                    "m46-pdf-control",
                    "m46-pdf-unit",
                    "m46-parser-unit",
                },
                "no scanner, API or original in control",
            )

    def attest(self):
        super().attest()
        for name in ("m46-parser", "m46-parser-unit"):
            if name in self.containers:
                x = self.get("container", self.service(name))
                check(
                    x["HostConfig"].get("Tmpfs")
                    == {"/tmp": "rw,noexec,nosuid,nodev,size=64m,mode=1777"}
                    and all(m["Type"] == "tmpfs" for m in x.get("Mounts", [])),
                    "parser must have only bounded tmpfs",
                )

    def build_pdf(self, role, dockerfile, parent=None, target=None):
        super().build_pdf(role, dockerfile, parent, target)
        if role == "PDF":
            sub = "PDF_PARSER" if self.mode == "genuine" else "PDF_PARSER_UNIT"
            super().build_pdf(
                sub,
                "services/m46-pdf-profile/extract/Dockerfile",
                "PDF",
                target="final" if self.mode == "genuine" else "unit-tests",
            )
        if role == "PDF_POSITIVE" and self.mode == "controlled":
            self.build_control()

    def build_control(self):
        tag, parent = self.owned_tags["PDF_EXTRACT_DB"], self.owned_tags["PDF_POSITIVE"]
        check(
            not base.run(["docker", "image", "ls", "--format", "{{.ID}}", tag]),
            "control image tag collision",
        )
        self.intent("build", tag)
        self.assert_target()
        check(
            self.get("image", parent)["Id"] == self.images[parent],
            "controlled positive parent image changed",
        )
        base.run(
            [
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
                "--build-arg",
                "M46_PDF_POSITIVE_CONTROL_IMAGE=" + parent,
                "-f",
                str(base.ROOT / "services/m46-pdf-profile/extract_db/Dockerfile"),
                str(base.ROOT),
            ],
            timeout=720,
        )
        image = self.get("image", tag)
        check(
            image["Config"].get("Labels", {}).get(base.LABEL) == self.id
            and set(image.get("RepoTags") or []) == {tag}
            and self.get("image", parent)["Id"] == self.images[parent],
            "controlled image ownership changed",
        )
        self.images[tag] = image["Id"]
        self.ledger["images"][tag] = image["Id"]
        self.save()

    def unit_suite(self, name, count):
        self.start(name)
        self.finish(name, 100)
        p = subprocess.run(
            [self.binary, "logs", self.service(name)],
            capture_output=True,
            text=True,
            env=self.client,
            cwd=base.ROOT,
            timeout=15,
            check=False,
        )
        log = p.stdout + "\n" + p.stderr
        check(
            p.returncode == 0
            and len(log) <= 65536
            and len(
                [
                    line
                    for line in log.splitlines()
                    if re.fullmatch(rf"Ran {count} tests in [0-9.]+s", line)
                ]
            )
            == 1
            and "OK" in log.splitlines(),
            "actual pinned networkless unit tests missing",
        )

    def processor_sql(self, sql):
        return base.run(
            [
                "docker",
                "exec",
                "-i",
                "-e",
                "PGPASSWORD=" + self.env[PASSWORD],
                self.service("m46-postgres"),
                "psql",
                "-X",
                "-w",
                "-v",
                "ON_ERROR_STOP=1",
                "-h",
                "127.0.0.1",
                "-U",
                PROCESSOR,
                "-d",
                "stdu_m46_isolated",
                "-Atq",
            ],
            data=sql,
        )

    def processor_acl(self):
        tables = (
            "processing_grant",
            "extraction_run",
            "extraction_result",
            "extraction_candidate",
            "pdf_extraction_binding",
            "pdf_extraction_row_origin",
            "pdf_positive_receipt",
            "pdf_positive_qualified_source",
        )
        api_functions = (
            "m46.pdf_start_extraction(uuid,uuid,int,uuid,uuid,uuid,int)",
            "m46.pdf_read_extractions(uuid,uuid,int,uuid,uuid,text,uuid,int,int)",
            "m46.pdf_cancel_extraction(uuid,uuid,int,uuid,uuid,uuid)",
        )
        processor_functions = (
            "m46.pdf_step_extraction(uuid,bytea,text,uuid)",
            "m46.pdf_store_extraction(uuid,bytea,uuid,jsonb)",
        )
        checks = [
            f"session_user='{PROCESSOR}'",
            "pg_has_role(session_user,'stdu_m46_pdf_processor','USAGE')",
            "NOT pg_has_role(session_user,'stdu_m46_pdf_processor','SET')",
            "NOT pg_has_role(session_user,'stdu_m46_processor','MEMBER')",
            "NOT pg_has_role(session_user,'stdu_scan_worker','MEMBER')",
            "NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=session_user AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin))",
            *[
                f"has_function_privilege(session_user,'{fn}','EXECUTE')"
                for fn in processor_functions
            ],
            *[
                f"NOT has_table_privilege(session_user,'m46.{t}','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')"
                for t in tables
            ],
            *[
                f"NOT has_function_privilege(session_user,'{fn}','EXECUTE')"
                for fn in (
                    *api_functions,
                    "m46.step(uuid,bytea,text,uuid)",
                    "m46.step_extraction(uuid,bytea,text,uuid)",
                    *positive.OLD_FUNCS,
                    positive.READ_AUTH,
                    *sum(positive.FUNCS.values(), ()),
                )
            ],
        ]
        stmt = (
            "SELECT "
            + " AND ".join(checks)
            + "; DO $$ BEGIN BEGIN PERFORM 1 FROM m46.pdf_extraction_binding; RAISE EXCEPTION 'UNEXPECTED_READ'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; BEGIN UPDATE m46.pdf_extraction_binding SET run_id=run_id WHERE false; RAISE EXCEPTION 'UNEXPECTED_WRITE'; EXCEPTION WHEN insufficient_privilege THEN NULL; END; END $$;"
        )
        check(self.processor_sql(stmt) == "t", "actual PDF processor role restricted")
        other = (
            "stdu_m46_scan_test",
            "stdu_m46_verifier_test",
            "stdu_m46_processor_test",
            *(r[0] for r in positive.ROLES.values()),
        )
        acl = [
            *(
                f"NOT has_function_privilege('{role}','{fn}','EXECUTE')"
                for role in other
                for fn in (*api_functions, *processor_functions)
            ),
            *(
                f"has_function_privilege('stdu_runtime','{fn}','EXECUTE')"
                for fn in api_functions
            ),
            *(
                f"NOT has_function_privilege('stdu_runtime','{fn}','EXECUTE')"
                for fn in processor_functions
            ),
        ]
        check(
            self.sql("SELECT " + " AND ".join(acl) + ";") == "t",
            "actual isolated legacy, scanner, verifier and API function ACL boundaries",
        )

    def parser_ready(self):
        end = time.monotonic() + 40
        while time.monotonic() < end:
            state = self.get("container", self.service("m46-parser"))["State"]
            check(
                state["Running"] and not state.get("Paused"),
                "private parser not running",
            )
            logs = base.run(["docker", "logs", self.service("m46-parser")])
            if "PDF_SEALED_PARSER_READY" in logs.splitlines():
                probe = base.run(
                    [
                        "docker",
                        "exec",
                        self.service("m46-parser"),
                        "python",
                        "-B",
                        "-c",
                        "import socket; s=socket.create_connection(('127.0.0.1',8000),1); s.close(); print('READY')",
                    ],
                    check_code=False,
                    timeout=3,
                )
                if probe == "READY":
                    return
            time.sleep(0.25)
        raise Error("private genuine parser readiness timeout")

    def restart_parser(self, paused=False):
        self.assert_target()
        if paused:
            base.run(["docker", "unpause", self.service("m46-parser")], timeout=10)
            base.run(
                ["docker", "stop", "-t", "5", self.service("m46-parser")], timeout=15
            )
        self.start("m46-parser")
        self.parser_ready()

    def pdf_marker(self, child, name, timeout=45):
        end = time.monotonic() + timeout
        check(re.fullmatch(r"[a-z-]+", name), "invalid PDF marker")
        while time.monotonic() < end:
            check(child.poll() is None, "staff HTTP check exited before " + name)
            v = base.run(
                ["docker", "exec", self.service("m46-api"), "cat", "/tmp/m46-" + name],
                check_code=False,
                timeout=4,
            )
            if v:
                return v
            time.sleep(0.12)
        raise Error("PDF staff marker timed out: " + name)

    def run_for_key(self, key):
        check(UUID.fullmatch(key), "invalid HTTP command ID")
        return self.sql(
            f"SELECT r.id FROM m46.extraction_run r JOIN m46.pdf_extraction_binding b ON b.run_id=r.id WHERE r.request_id='{key}';"
        )

    def wait_dispatch(self, key):
        check(UUID.fullmatch(key), "invalid dispatch command")
        self.wait_sql(
            f"SELECT count(*) FROM m46.extraction_run r JOIN m46.pdf_extraction_binding b ON b.run_id=r.id JOIN m46.processing_grant g ON g.id=r.grant_id WHERE r.request_id='{key}' AND g.state='DISPATCHED' AND g.token_hash IS NOT NULL;",
            "1",
            timeout=6,
            description="exact actual PDF grant dispatched",
        )
        run = self.run_for_key(key)
        check(UUID.fullmatch(run), "missing exact dispatched run")
        return run

    def no_partial(self, key, terminal):
        check(
            UUID.fullmatch(key) and terminal in {"FAILED", "CANCELLED", "REVOKED"},
            "invalid negative command",
        )
        op, outcome = {
            "FAILED": ("FAIL", "FAILED"),
            "CANCELLED": ("CANCEL", "OK"),
            "REVOKED": ("REVOKE", "OK"),
        }[terminal]
        q = f"""SELECT count(*) FROM m46.extraction_run r JOIN m46.pdf_extraction_binding b ON b.run_id=r.id JOIN m46.processing_grant g ON g.id=r.grant_id WHERE r.request_id='{key}' AND g.state='{terminal}' AND octet_length(g.token_hash)=32 AND (SELECT count(*) FROM m46.access_event e WHERE e.grant_id=g.id AND e.operation='DISPATCH' AND e.outcome='OK')=1 AND (SELECT count(*) FROM m46.access_event e WHERE e.grant_id=g.id AND e.operation='{op}' AND e.outcome='{outcome}')=1 AND NOT EXISTS(SELECT 1 FROM m46.extraction_result z WHERE z.run_id=r.id) AND NOT EXISTS(SELECT 1 FROM m46.extraction_candidate c WHERE c.run_id=r.id) AND NOT EXISTS(SELECT 1 FROM m46.pdf_extraction_row_origin o WHERE o.run_id=r.id);"""
        self.wait_sql(
            q,
            "1",
            timeout=15,
            description="exact failed/cancelled PDF run with no partial result or physical origins",
        )

    def owner_result(self, run, key, identity, fixture):
        check(
            UUID.fullmatch(run) and UUID.fullmatch(key),
            "invalid genuine PDF receipt IDs",
        )
        doc, iq = identity["documentId"], identity["inquiryId"]
        values = parse(
            self.sql(
                f"""SELECT jsonb_build_object('result',z.header||jsonb_build_object('candidates',(SELECT jsonb_agg(c.candidate ORDER BY c.ordinal) FROM m46.extraction_candidate c WHERE c.run_id=r.id)),'candidateCount',z.candidate_count,'status',z.status,'grantState',g.state,'terminalTokenHash',octet_length(g.token_hash)=32,'receiptSha',encode(b.receipt_sha,'hex'),'manifestSha',encode(b.manifest_sha,'hex'),'exactBinding',b.grant_id=r.grant_id AND b.receipt_sha=q.receipt_sha AND b.manifest_sha=v.manifest_sha AND b.corpus_generation=(q.receipt->>'corpus_generation')::bigint AND b.health_epoch=(q.receipt->>'health_epoch')::bigint AND b.scanner_instance=q.receipt->>'scanner_instance' AND b.fixture_id=q.receipt->>'fixture_id' AND b.source_sha=r.sha AND b.size_bytes=r.size_bytes AND r.job_id=q.job_id AND r.job_version=q.job_version AND r.sha=d.sha256 AND r.size_bytes=d.size_bytes AND r.inquiry_id=d.inquiry_id AND g.inquiry_id=r.inquiry_id AND g.document_id=r.document_id AND g.sha=r.sha AND g.mime=r.mime AND g.size_bytes=r.size_bytes AND g.job_id=r.job_id AND g.job_version=r.job_version AND g.scan_fingerprint=r.scan_fingerprint AND g.profile=r.profile,'physical',(SELECT jsonb_agg(jsonb_build_object('ordinal',o.ordinal,'stream_ordinal',o.stream_ordinal,'object_id',o.object_id,'page',o.page,'row_start',o.row_start,'row_end',o.row_end,'raw_offset',o.raw_offset,'raw_size',o.raw_size,'raw_sha',encode(o.raw_sha,'hex'),'decoded_size',o.decoded_size,'decoded_sha',encode(o.decoded_sha,'hex')) ORDER BY o.ordinal) FROM m46.pdf_extraction_row_origin o WHERE o.run_id=r.id),'coordinateRows',(SELECT count(*) FROM m46.extraction_candidate c JOIN m46.pdf_extraction_row_origin o USING(run_id,ordinal) WHERE c.run_id=r.id AND c.row_start=o.row_start AND c.row_end=o.row_end AND c.page=o.page AND c.sheet IS NULL AND o.fixture_id=b.fixture_id),'dispatch',(SELECT count(*) FROM m46.access_event e WHERE e.grant_id=g.id AND e.operation='DISPATCH' AND e.outcome='OK')) FROM m46.extraction_run r JOIN m46.processing_grant g ON g.id=r.grant_id JOIN m46.pdf_extraction_binding b ON b.run_id=r.id JOIN m46.extraction_result z ON z.run_id=r.id JOIN public.inquiry_source_document d ON d.id=r.document_id JOIN m46.pdf_positive_receipt q ON q.job_id=r.job_id AND q.job_version=r.job_version JOIN m46.pdf_positive_verifier_evidence v ON v.job_id=q.job_id AND v.job_version=q.job_version WHERE r.id='{run}' AND r.request_id='{key}' AND r.document_id='{doc}' AND r.inquiry_id='{iq}' AND r.profile='PDF-TEXT-1' AND r.mime='application/pdf';"""
            )
        )
        result = expected_result(fixture)
        check(
            values["result"] == result
            and values["status"] == result["status"]
            and values["candidateCount"] == len(result["candidates"])
            and values["coordinateRows"] == len(result["candidates"])
            and values["grantState"] == "COMPLETE"
            and values["terminalTokenHash"]
            and values["exactBinding"]
            and values["dispatch"] == 1
            and values["receiptSha"] == identity["receiptSha"]
            and values["manifestSha"] == identity["manifestSha"],
            "exact committed independent PDF projection and one-shot proof binding mismatch",
        )
        physical = []
        for n, stream in enumerate(fixture["manifest"], 1):
            for o in (1, 2):
                candidate = result["candidates"][(n - 1) * 2 + o - 1]
                physical.append(
                    {
                        **stream,
                        "ordinal": candidate["ordinal"],
                        "stream_ordinal": n,
                        "row_start": candidate["coordinate"]["row_start"],
                        "row_end": candidate["coordinate"]["row_end"],
                    }
                )
        check(
            values["physical"] == physical,
            "actual raw and decoded physical PDF provenance mismatch",
        )
        return positive.digest(positive.canonical(values["result"]))

    def cancel_blocked_candidate_sql(self, key):
        check(UUID.fullmatch(key), "invalid rollback command ID")
        # Observe and cancel ONLY the exact unique active PDF store statement
        # waiting on the test-owned candidate lock in the disposable database.
        # Do not let a 1700ms processor lock timeout outrun the real monitor's
        # 1500ms lock timeout: that would rotate the epoch independently.
        return f"""WITH waiter AS MATERIALIZED (
            SELECT DISTINCT l.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
            WHERE a.datname=current_database() AND a.usename='{PROCESSOR}'
              AND a.application_name='m46-pdf-processing-broker' AND a.state='active'
              AND a.wait_event_type='Lock' AND a.query LIKE 'SELECT m46.pdf_store_extraction(%'
              AND l.locktype='relation' AND l.relation='m46.extraction_candidate'::regclass
              AND l.mode='RowExclusiveLock' AND NOT l.granted
              AND l.waitstart BETWEEN clock_timestamp()-interval '900 milliseconds' AND clock_timestamp()
              AND EXISTS(SELECT 1 FROM pg_locks h JOIN pg_stat_activity owner ON owner.pid=h.pid
                WHERE owner.datname=current_database() AND owner.usename='postgres'
                  AND owner.application_name='m46-pdf-candidate-lock' AND h.relation=l.relation
                  AND h.mode='ShareLock' AND h.granted)
              AND EXISTS(SELECT 1 FROM m46.extraction_run r JOIN m46.pdf_extraction_binding b ON b.run_id=r.id
                JOIN m46.processing_grant g ON g.id=r.grant_id WHERE r.request_id='{key}'
                  AND r.profile='PDF-TEXT-1' AND g.state='DISPATCHED'))
            SELECT CASE WHEN count(*)=1 THEN pg_cancel_backend(min(pid)) ELSE false END FROM waiter;"""

    def lock_rollback(self, child, key):
        check(UUID.fullmatch(key), "invalid rollback key")
        self.assert_target()
        lock = subprocess.Popen(
            [
                self.binary,
                "exec",
                "-i",
                "-e",
                "PGAPPNAME=m46-pdf-candidate-lock",
                self.service("m46-postgres"),
                "psql",
                "-X",
                "-U",
                "postgres",
                "-d",
                "stdu_m46_isolated",
                "-v",
                "ON_ERROR_STOP=1",
                "-Atq",
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            text=True,
            env=self.client,
            cwd=base.ROOT,
        )
        try:
            lock.stdin.write(
                "BEGIN; LOCK TABLE m46.extraction_candidate IN SHARE MODE; SELECT pg_sleep(12); ROLLBACK;\n"
            )
            lock.stdin.close()
            self.wait_sql(
                "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE a.application_name='m46-pdf-candidate-lock' AND l.relation='m46.extraction_candidate'::regclass AND l.mode='ShareLock' AND l.granted;",
                "1",
                timeout=5,
                description="owned PDF candidate lock",
            )
            self.mark("pdf-rollback-ready")
            self.wait_sql(
                self.cancel_blocked_candidate_sql(key),
                "t",
                timeout=9,
                description="observed and cancelled exact actual PDF store blocked on owned candidate insert within 900ms",
            )
            self.pdf_marker(child, "pdf-rollback-done", 20)
            self.no_partial(key, "FAILED")
            self.observed(
                "actual exact blocked processor candidate insert cancelled; zero partial result and origins; no authority or timeout relaxation"
            )
            lock.wait(timeout=20)
            check(lock.returncode == 0, "owned candidate lock did not release")
        finally:
            if lock.poll() is None:
                lock.terminate()
                try:
                    lock.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    lock.kill()
                    lock.wait(timeout=4)
        self.mark("pdf-rollback-restored")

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
        self.processor_acl()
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
        self.start(
            "m46-api",
            "m46-pdf-monitor",
            "m46-pdf-raw",
            "m46-pdf-verifier",
            "m46-parser",
        )
        self.parser_ready()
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
            self.prescan_deny(identity)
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
        self.run_http(identities, negative, epoch)

    def prescan_deny(self, identity):
        out = base.run(
            [
                "docker",
                "exec",
                "-i",
                self.service("m46-api"),
                "node",
                "/app/m46-pdf-extraction-http.mjs",
                "pre-scan",
            ],
            data=json.dumps(identity),
            timeout=30,
        )
        check(
            out == "PASS actual pre-scan PDF admission denied",
            "actual new PDF endpoint must deny unqualified source",
        )

    def run_http(self, identities, negative, epoch):
        pair = []
        for identity, fixture in identities:
            doc = identity["documentId"]
            proof = parse(
                self.sql(
                    f"SELECT jsonb_build_object('receiptSha',encode(q.receipt_sha,'hex'),'manifestSha',encode(v.manifest_sha,'hex')) FROM m46.pdf_positive_qualified_source q JOIN m46.pdf_positive_verifier_evidence v USING(job_id,job_version) WHERE q.document_id='{doc}';"
                )
            )
            identity.update(proof)
            pair.append(
                {
                    **identity,
                    "size": fixture["size"],
                    "sha": fixture["sha"],
                    "pages": fixture["pages"],
                }
            )
        a, b = identities
        log = self.ledger_path.parent / "pdf-extraction-http.log"
        with log.open("xb") as output:
            child = subprocess.Popen(
                [
                    self.binary,
                    "exec",
                    "-i",
                    self.service("m46-api"),
                    "node",
                    "/app/m46-pdf-extraction-http.mjs",
                ],
                stdin=subprocess.PIPE,
                stdout=output,
                stderr=output,
                env=self.client,
                cwd=base.ROOT,
                text=True,
            )
            try:
                child.stdin.write(json.dumps({"fixtures": pair, "negative": negative}))
                child.stdin.close()
                success = parse(self.pdf_marker(child, "pdf-success"))
                check(
                    set(success) == {"first", "second", "firstKey", "secondKey"},
                    "closed actual PDF success marker",
                )
                first_digest = self.owner_result(
                    success["first"], success["firstKey"], *a
                )
                second_digest = self.owner_result(
                    success["second"], success["secondKey"], *b
                )
                self.mark("pdf-success-checked")
                key = self.pdf_marker(child, "pdf-outage-key")
                self.assert_target()
                base.run(
                    ["docker", "stop", "-t", "5", self.service("m46-parser")],
                    timeout=15,
                )
                self.mark("pdf-outage-ready")
                self.pdf_marker(child, "pdf-outage-done")
                self.no_partial(key, "FAILED")
                self.restart_parser()
                self.mark("pdf-outage-restored")
                key = self.pdf_marker(child, "pdf-abort-key")
                self.assert_target()
                base.run(["docker", "pause", self.service("m46-parser")], timeout=10)
                self.mark("pdf-abort-ready")
                self.wait_dispatch(key)
                self.mark("pdf-abort-dispatched")
                self.pdf_marker(child, "pdf-abort-done")
                self.no_partial(key, "CANCELLED")
                self.restart_parser(paused=True)
                self.mark("pdf-abort-restored")
                key = self.pdf_marker(child, "pdf-revoke-key")
                self.assert_target()
                base.run(["docker", "pause", self.service("m46-parser")], timeout=10)
                self.mark("pdf-revoke-ready")
                revoked = self.wait_dispatch(key)
                self.mark_uuid("pdf-revoke-run", revoked)
                self.pdf_marker(child, "pdf-revoke-done")
                self.no_partial(key, "REVOKED")
                self.restart_parser(paused=True)
                self.mark("pdf-revoke-restored")
                key = self.pdf_marker(child, "pdf-rollback-key")
                self.lock_rollback(child, key)
                recovery = parse(self.pdf_marker(child, "pdf-recovered"))
                check(set(recovery) == {"run", "key"}, "closed recovered PDF marker")
                check(
                    self.owner_result(recovery["run"], recovery["key"], *b)
                    == second_digest,
                    "actual recovered proof differs",
                )
                self.mark("pdf-recovery-checked")
                key = self.pdf_marker(child, "pdf-corpus-key")
                self.assert_target()
                base.run(["docker", "pause", self.service("m46-parser")], timeout=10)
                self.mark("pdf-corpus-ready")
                self.wait_dispatch(key)
                fid = a[1]["fixture_id"]
                doc = a[0]["documentId"]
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
                    "active corpus revoke did not invalidate grant source",
                )
                self.mark("pdf-corpus-revoked")
                self.pdf_marker(child, "pdf-corpus-done")
                self.no_partial(key, "FAILED")
                self.restart_parser(paused=True)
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
                    "revoked exact proof revived",
                )
                self.current_qualified(b[0]["documentId"], b[1])
                self.mark("pdf-corpus-restored")
                self.pdf_marker(child, "pdf-health-key")
                self.assert_target()
                base.run(
                    ["docker", "stop", "-t", "5", self.service("m46-pdf-monitor")],
                    timeout=15,
                )
                self.wait_sql(
                    "SELECT count(*) FROM m46.pdf_positive_qualified_source;",
                    "0",
                    timeout=18,
                    description="real monitor stale qualification",
                )
                self.mark("pdf-health-lost")
                self.pdf_marker(child, "pdf-health-denied")
                time.sleep(11)
                self.start("m46-pdf-monitor")
                oldepoch = epoch[0]
                self.wait_sql(
                    f"SELECT count(*) FROM m46.pdf_positive_health WHERE singleton AND ready AND epoch>{oldepoch} AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();",
                    "1",
                    timeout=40,
                    description="actual monitor new epoch",
                )
                check(
                    self.sql("SELECT count(*) FROM m46.pdf_positive_qualified_source;")
                    == "0",
                    "old PDF proof revived in new monitor epoch",
                )
                self.mark("pdf-health-restored")
                child.wait(timeout=40)
                check(child.returncode == 0, "actual PDF HTTP scenario failed")
                check(
                    self.owner_result(success["first"], success["firstKey"], *a)
                    == first_digest
                    and self.owner_result(success["second"], success["secondKey"], *b)
                    == second_digest
                    and self.owner_result(recovery["run"], recovery["key"], *b)
                    == second_digest,
                    "immutable retained PDF results changed after revocation",
                )
            except BaseException:
                output.flush()
                safe = [
                    l
                    for l in log.read_text(encoding="utf-8").splitlines()
                    if re.fullmatch(r"PDF_EXTRACTION_STAGE:[a-z-]+:[A-Z0-9_a-z]+", l)
                    and len(l) < 170
                ]
                if safe:
                    print(safe[-1], file=sys.stderr, flush=True)
                raise
            finally:
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=5)
        check(
            self.sql("SELECT count(*) FROM m46.extraction_result;") == "3"
            and self.sql("SELECT count(*) FROM m46.extraction_run;") == "8"
            and self.sql("SELECT count(*) FROM m46.processing_grant;") == "8"
            and self.sql("SELECT count(*) FROM m46.pdf_extraction_binding;") == "8"
            and self.sql(
                "SELECT count(*) FROM m46.processing_grant WHERE profile='PDF-TEXT-1' AND state='COMPLETE';"
            )
            == "3"
            and self.sql(
                "SELECT count(*) FROM m46.processing_grant WHERE profile='PDF-TEXT-1' AND state='FAILED';"
            )
            == "3"
            and self.sql(
                "SELECT count(*) FROM m46.processing_grant WHERE profile='PDF-TEXT-1' AND state='CANCELLED';"
            )
            == "1"
            and self.sql(
                "SELECT count(*) FROM m46.processing_grant WHERE profile='PDF-TEXT-1' AND state='REVOKED';"
            )
            == "1"
            and self.sql("SELECT count(*) FROM m46.extraction_candidate;") == "132"
            and self.sql("SELECT count(*) FROM m46.pdf_extraction_row_origin;") == "132"
            and self.sql("SELECT count(*) FROM m46.pdf_positive_receipt;") == "2"
            and all(
                self.sql("SELECT count(*) FROM m46." + t + ";") == "0"
                for t in (
                    "profile_proof",
                    "qualified_source",
                    "match_plan",
                    "duplicate_group",
                    "technical_revision",
                )
            )
            and self.sql(
                "SELECT to_regclass('m46.technical_handoff') IS NULL AND to_regclass('m46.pdf_dry_receipt') IS NULL;"
            )
            == "t",
            "unexpected result count/legacy/technical authority",
        )
        self.ledger.update(
            authority="SEALED_PDF_CANDIDATES_ONLY",
            documents=2,
            decoded_streams=34,
            extracted_documents=2,
            extracted_candidates=68,
            persisted_runs=3,
            persisted_candidates=132,
            physical_origins=132,
            no_partial=True,
            scoped_replay=True,
            revocation_epoch_denied=True,
            overlapping_manual_review=True,
            old_generic_admission_denied=True,
            l0_denied=True,
            unsupported_documents=1,
            current_qualifications=0,
            result="PASS_REAL_ISOLATED_SEALED_PDF_EXTRACTION_ONLY",
        )
        self.observed(
            "actual sealed PDF parser: 4/64 rows exact retained page/line/raw and physical provenance; real rollback/cancel/revoke and current-proof denial, immutable old results and L0"
        )

    def controlled(self):
        self.unit_suite("m46-pdf-unit", 18)
        self.unit_suite("m46-parser-unit", 9)
        self.ledger.update(unit_tests=18, parser_unit_tests=9, unit_networkless=True)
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
        self.processor_acl()
        self.start("m46-pdf-control")
        self.attest()
        self.finish("m46-pdf-control", 240)
        check(
            "CONTROLLED PDF EXTRACTION DB CONTRACT ONLY PASS"
            in base.run(
                ["docker", "logs", self.service("m46-pdf-control")]
            ).splitlines(),
            "controlled 09 SQL matrix missing",
        )
        self.ledger["result"] = "PASS_CONTROLLED_PDF_EXTRACTION_DB_CONTRACT_ONLY"
        self.observed(
            "actual 18 + 9 separate networkless unit tests and fresh controlled SQL 09 matrix; no genuine scanner in control"
        )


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
            prefix="stdu-pdf-extraction-" + mode + "-", dir=os.getenv("RUNNER_TEMP")
        )
    )
    client, binary = dry.establish_client(scratch)
    context, revision = dry.committed_source(scratch)
    base.ROOT = context
    dry.NETWORKS["m46-pdf-unit"] = set()
    dry.NETWORKS["m46-parser"] = {"m46-pdf-parse"}
    dry.NETWORKS["m46-parser-unit"] = set()
    dry.NETWORKS["m46-api"] = {*dry.NETWORKS["m46-api"], "m46-pdf-parse"}
    base.SERVICES = (
        dry.GENUINE | {"m46-parser"}
        if args.genuine
        else dry.CONTROL | {"m46-pdf-unit", "m46-parser-unit"}
    )
    base.NETS = (
        {
            "m46-db",
            "m46-cache",
            "m46-stream",
            "m46-scan",
            "m46-signature-egress",
            "m46-pdf-parse",
        }
        if args.genuine
        else {"m46-db"}
    )
    base.FILES = (
        [
            context / "infra/isolated-clam/compose.yaml",
            context / "infra/compose/compose.m46-ci-overrides.yaml",
            context / "infra/compose/compose.m46-pdf-extraction.yaml",
        ]
        if args.genuine
        else [context / "infra/compose/compose.m46-pdf-extraction-control.yaml"]
    )
    trial = ExtractionTrial(client, binary, revision, mode)

    def interrupted(*_):
        raise Error("sealed PDF extraction trial interrupted")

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
                "PDF EXTRACTION RESOURCE REPORT: "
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
            "PDF extraction trial failed: "
            + (str(e) if isinstance(e, Error) else type(e).__name__),
            file=sys.stderr,
        )
        sys.exit(1)
