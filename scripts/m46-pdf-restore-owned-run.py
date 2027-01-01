"""Fresh 11 genuine source+paired PDF restore in separate owned projects.

Three genuine uploads and scans/extractions, explicit human-action workflow;
a real issued then time-expired grant. Quiesce source API without losing tmpfs,
restore independent exact originals+custom DB archive, then retest authority.
"""

import importlib.util
import json
import os
import re
import selectors
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MOD = importlib.util.spec_from_file_location(
    "m46_technical_trial", ROOT / "scripts/m46-pdf-technical-owned-run.py"
)
technical = importlib.util.module_from_spec(MOD)
MOD.loader.exec_module(technical)
extraction = technical.extraction
positive, dry, base = extraction.positive, extraction.dry, extraction.base
Error, check, parse = extraction.Error, extraction.check, extraction.parse
UUID = extraction.UUID
MODE = "sealed-synthetic-v1"


import m46_pdf_restore as restore


class PdfRestoreSource(extraction.ExtractionTrial):
    # Reuse exact tested 10 SQL owner/proof and HTTP extraction helpers, not its
    # browser/4-source inventory or any shared implementation.
    technical_acl = technical.TechnicalTrial.technical_acl
    handoff_facts = technical.TechnicalTrial.handoff_facts
    retained = technical.TechnicalTrial.retained
    processing_stopped = technical.TechnicalTrial.processing_stopped
    http_technical = technical.TechnicalTrial.http_technical

    def __init__(self, client, binary, revision, context):
        super().__init__(client, binary, revision, "genuine")
        self.context = context
        self.api_child = None
        self.ledger.update(
            evidence="GENUINE_SEALED_PDF_PAIRED_RESTORE",
            technical_revisions=0,
            technical_handoffs=0,
        )
        self.save()

    def expected_env(self, name):
        e = super().expected_env(name)
        if name in ("m46-api", "m46-init"):
            e["M46_PDF_TECHNICAL"] = MODE
        return e

    def expected_mounts(self, name):
        m = super().expected_mounts(name)
        if name == "m46-init":
            m["/repo/scripts/m46-pdf-technical-init.mjs"] = str(
                self.context / "scripts/m46-pdf-technical-init.mjs"
            )
        elif name == "m46-api":
            for p in (
                "m46-pdf-technical-http.mjs",
                "m46-pdf-restore-http.mjs",
                "m46-pdf-restore-storage.mjs",
                "m46-restore-storage.mjs",
            ):
                m["/app/" + p] = str(self.context / "scripts" / p)
        return m

    def inspect_config(self):
        super().inspect_config()
        api = self.config["services"]["m46-api"]
        check(
            api["command"] == ["sleep", "infinity"]
            and api["tmpfs"]
            == [
                "/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
                "/data/files:rw,noexec,nosuid,nodev,size=16m,uid=1000,gid=1000,mode=0700",
            ],
            "exact quiescable source API private tmpfs",
        )

    def attest(self):
        super().attest()
        if "m46-api" in self.containers:
            x = self.get("container", self.service("m46-api"))
            check(
                x["Config"]["Cmd"] == ["sleep", "infinity"]
                and x["Config"]["User"] == "1000:1000"
                and x["HostConfig"]["Tmpfs"]
                == {
                    "/tmp": "rw,noexec,nosuid,nodev,size=64m,mode=1777",
                    "/data/files": "rw,noexec,nosuid,nodev,size=16m,uid=1000,gid=1000,mode=0700",
                },
                "actual source API process/tmpfs boundary",
            )

    def private_driver(self, mode, body=None, timeout=600):
        self.assert_target()
        check(
            mode in ("issue-session", "prepare", "confirm"),
            "unexpected source helper mode",
        )
        p = subprocess.run(
            [
                self.binary,
                "exec",
                "-i",
                self.service("m46-api"),
                "node",
                "/app/m46-pdf-restore-http.mjs",
                mode,
            ],
            input=json.dumps(body) if body is not None else "",
            capture_output=True,
            text=True,
            env=self.client,
            cwd=self.context,
            timeout=timeout,
            check=False,
        )
        if p.returncode:
            safe = [
                line
                for line in p.stderr.splitlines()
                if re.fullmatch(
                    r"PDF_RESTORE_HTTP_FAILURE:[a-z-]+:[A-Za-z0-9_,]+", line
                )
                and len(line) < 160
            ]
            if safe:
                print(safe[-1], file=sys.stderr, flush=True)
            raise Error("actual PDF restore source HTTP driver refused")
        return parse(p.stdout, 262144)

    def start_api_child(self):
        check(self.api_child is None, "source API child already started")
        self.assert_target()
        check(
            base.run(
                [
                    "docker",
                    "exec",
                    self.service("m46-api"),
                    "node",
                    "/app/m46-pdf-restore-storage.mjs",
                    "prepare",
                ]
            )
            == "PDF_RESTORE_STORAGE_PREPARED",
            "exact fresh private storage preparation refused",
        )
        self.api_child = subprocess.Popen(
            [
                self.binary,
                "exec",
                "-i",
                self.service("m46-api"),
                "node",
                "/app/m46-pdf-restore-http.mjs",
                "serve",
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=self.client,
            cwd=self.context,
        )
        p = self.api_child
        content = bytearray()
        end = time.monotonic() + 60
        with selectors.DefaultSelector() as selector:
            selector.register(p.stdout, selectors.EVENT_READ)
            while time.monotonic() < end:
                check(p.poll() is None, "source API exited before readiness")
                for key, _ in selector.select(max(0, end - time.monotonic())):
                    b = os.read(key.fileobj.fileno(), 65536)
                    check(
                        bool(b) and len(content) + len(b) <= 262144,
                        "source API bounded marker",
                    )
                    content.extend(b)
                if b"PDF_RESTORE_SOURCE_READY\n" in content:
                    return
        raise Error("source API ready marker timeout")

    def quiesce(self):
        self.assert_target()
        p = self.api_child
        check(p is not None and p.poll() is None, "source API not serving")
        out, _ = p.communicate(input=b"close\n", timeout=30)
        check(
            p.returncode == 0
            and len(out) <= 262144
            and out.endswith(b"PDF_RESTORE_SOURCE_QUIESCED\n"),
            "source app.close not verified",
        )
        check(
            self.get("container", self.service("m46-api"))["State"]["Running"],
            "source private tmpfs namespace stopped",
        )
        self.ledger["source_quiesced"] = True
        self.save()

    def issue_expiring_grant(self, run):
        # Real login and exact live staff session resolved by owner read only;
        # start through the actual restricted stdu_runtime TCP role, never an
        # owner INSERT or fabricated CLEAN. Deliberately do not dispatch this
        # legitimate issued grant; actual database wall clock must expire it.
        session = self.private_driver("issue-session", timeout=45)
        check(
            set(session) == {"actorId", "cookie"}
            and UUID.fullmatch(session["actorId"]),
            "actual authenticated grant session invalid",
        )
        token = restore.cookie_hash(session["cookie"])
        identity = parse(
            self.sql(f"""SELECT jsonb_build_object('id',s.id,'authVersion',s.auth_version,
           'version',i.version) FROM public.staff_session s JOIN public.inquiry i ON i.id='{run["inquiryId"]}'
           WHERE s.token_hash=decode('{token}','hex') AND s.staff_user_id='{session["actorId"]}'
           AND s.revoked_at IS NULL AND s.absolute_expires_at>clock_timestamp()
           AND i.assigned_engineer_user_id=s.staff_user_id;""")
        )
        check(
            UUID.fullmatch(identity["id"])
            and type(identity["authVersion"]) is int
            and type(identity["version"]) is int,
            "actual scoped grant principal missing",
        )
        key = str(uuid.uuid4())
        query = f"""SELECT m46.pdf_start_extraction('{session["actorId"]}','{identity["id"]}',
          {identity["authVersion"]},'{run["inquiryId"]}','{run["documentId"]}','{key}',{identity["version"]});"""
        result = parse(
            base.run(
                [
                    "docker",
                    "exec",
                    "-i",
                    "-e",
                    "PGPASSWORD=" + self.env["M46_APP_PASSWORD"],
                    self.service("m46-postgres"),
                    "psql",
                    "-X",
                    "-w",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-h",
                    "127.0.0.1",
                    "-U",
                    "stdu_runtime",
                    "-d",
                    restore.DB,
                    "-Atq",
                ],
                data=query,
                timeout=10,
            )
        )
        check(
            set(result) == {"runId", "created", "grantId"}
            and result["created"] is True
            and UUID.fullmatch(result["runId"])
            and UUID.fullmatch(result["grantId"]),
            "actual restricted issued grant refused",
        )
        check(
            self.sql(f"""SELECT count(*) FROM m46.processing_grant g JOIN m46.extraction_run r ON r.grant_id=g.id
         WHERE g.id='{result["grantId"]}' AND r.id='{result["runId"]}' AND r.request_id='{key}'
         AND g.state='ISSUED' AND g.token_hash IS NULL AND g.expires_at>clock_timestamp();""")
            == "1",
            "issued grant exact source record missing",
        )
        return {"runId": result["runId"], "grantId": result["grantId"]}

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
        self.technical_acl()
        check(
            self.sql("SELECT count(*) FROM m46.pdf_positive_corpus WHERE enabled;")
            == "2"
            and self.sql(
                "SELECT count(*) FROM m46.fixture_corpus c JOIN m46.pdf_positive_corpus p USING(sha,size_bytes);"
            )
            == "0",
            "sealed profiles exact and distinct",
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
        self.attest()
        self.start_api_child()
        self.parser_ready()
        self.wait_ready_api()
        self.wait_sql(
            "SELECT count(*) FROM m46.pdf_positive_health WHERE singleton AND ready AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();",
            "1",
            timeout=40,
            description="actual current distinct monitor",
        )
        epoch = None
        uploads = {}
        two, large = generated
        for name, fixture in (
            ("current", two),
            ("overlap", large),
            ("stale", two),
        ):
            identity = self.upload(fixture)
            self.old_generic_claim_denied(identity["documentId"])
            self.denied_http(identity, "QUARANTINED")
            self.prescan_deny(identity)
            receipt = self.raw_verifier(identity["documentId"])
            current = self.readback(fixture, identity, receipt)
            check(epoch is None or epoch == current, "actual scanner epoch drift")
            epoch = current
            self.current_qualified(identity["documentId"], fixture)
            self.replay_and_private_denials(identity)
            self.denied_http(identity, "CLEAN", assign=False)
            doc = identity["documentId"]
            proof = parse(
                self.sql(
                    f"SELECT jsonb_build_object('receiptSha',encode(q.receipt_sha,'hex'),'manifestSha',encode(v.manifest_sha,'hex')) FROM m46.pdf_positive_qualified_source q JOIN m46.pdf_positive_verifier_evidence v USING(job_id,job_version) WHERE q.document_id='{doc}';"
                )
            )
            identity.update(proof)
            uploads[name] = (
                {
                    **identity,
                    "fixture": {
                        k: fixture[k] for k in ("pages", "size", "sha", "manifest")
                    },
                },
                fixture,
            )
        check(
            self.sql("SELECT count(*) FROM m46.pdf_positive_qualified_source;") == "3"
            and self.sql(
                "SELECT coalesce(sum(jsonb_array_length(candidate->'manifest'->'streams')),0) FROM m46.pdf_positive_verifier_evidence;"
            )
            == "36",
            "three separate exact genuine qualification receipts",
        )
        self.no_processing_authority(3)
        # Three independently uploaded and genuinely parsed sources, all before
        # stopping live scanner authority. No manufactured approval or grant.
        runs = {}
        for name, (identity, fixture) in uploads.items():
            self.current_qualified(identity["documentId"], fixture)
            res = self.http_technical(identity, "extract-before-stop", 90)
            check(set(res) == {"run", "key"}, "closed actual extraction marker")
            run = res["run"]
            check(
                {k: v for k, v in run.items() if k != "runId"} == identity,
                "actual 09 returned wrong source scope",
            )
            self.owner_result(run["runId"], res["key"], identity, fixture)
            runs[name] = run
        for k in ("runId", "inquiryId", "documentId"):
            check(
                len({r[k] for r in runs.values()}) == 3, "independent real scoped runs"
            )
        check(
            self.sql("SELECT count(*) FROM m46.extraction_result;") == "3"
            and self.sql("SELECT count(*) FROM m46.extraction_candidate;") == "72"
            and self.sql("SELECT count(*) FROM m46.pdf_extraction_row_origin;") == "72"
            and self.sql(
                "SELECT count(*) FROM m46.processing_grant WHERE state='COMPLETE' AND profile='PDF-TEXT-1';"
            )
            == "3",
            "actual exact 09 extraction inventory",
        )
        expired = self.issue_expiring_grant(runs["current"])
        self.assert_target()
        base.run(
            [
                "docker",
                "stop",
                "-t",
                "5",
                self.service("m46-parser"),
                self.service("m46-pdf-monitor"),
                self.service("m46-pdf-raw"),
                self.service("m46-pdf-verifier"),
                self.service("m46-clamd"),
            ],
            timeout=45,
        )
        check(
            self.processing_stopped(),
            "all actual scan/parser processes must be stopped before technical acceptance",
        )
        self.wait_sql(
            "SELECT count(*) FROM m46.pdf_positive_qualified_source;",
            "0",
            timeout=18,
            description="live scanner qualification actually expired",
        )
        for run in runs.values():
            self.retained(run, True)
        self.observed(
            "actual three complete 09 results /72 physical origins; ClamD, raw worker, verifier, monitor and parser stopped, retained-only policy still current"
        )
        proof = self.private_driver("prepare", runs, timeout=600)
        check(
            set(proof)
            == {
                "currentProof",
                "currentMarker",
                "staleProof",
                "overlapProof",
                "products",
                "activeCookie",
                "revokedCookie",
            }
            and len(proof["products"]) == 32,
            "closed genuine source technical proof",
        )
        self.handoff_facts(runs["current"], proof["currentMarker"])
        self.handoff_facts(runs["stale"], proof["staleProof"])
        overlap_run = runs["overlap"]["runId"]
        marker = proof["overlapProof"]
        check(
            marker["runId"] == overlap_run and UUID.fullmatch(marker["revisionId"]),
            "exact actual overlap approval denial proof",
        )
        row = parse(
            self.sql(f"""SELECT jsonb_build_object('status',m46.engineering_status(r.id),
         'revisionId',r.id,'revisionDigest',encode(r.digest,'hex'),'eventHeadDigest',encode(e.event_digest,'hex'),
         'warning',r.snapshot->'blockingWarnings','unresolved',
         (SELECT count(*) FROM jsonb_array_elements(r.snapshot->'lines') x(j) WHERE jsonb_array_length(j->'unresolved')>0),
         'lines',jsonb_array_length(r.snapshot->'lines'),
         'approvalEvents',(SELECT count(*) FROM m46.technical_event WHERE run_id=r.run_id AND action='APPROVE'),
         'handoffs',(SELECT count(*) FROM m46.pdf_technical_handoff WHERE run_id=r.run_id),
         'denied',(SELECT count(*) FROM m46.spec_workflow_event WHERE run_id=r.run_id AND operation='ENGINEERING_APPROVE' AND outcome='DENIED'))
         FROM m46.technical_revision r JOIN m46.technical_event e ON e.revision_id=r.id AND e.action='SUBMIT'
         WHERE r.run_id='{overlap_run}';""")
        )
        check(
            row["status"] == "IN_REVIEW"
            and row["revisionId"] == marker["revisionId"]
            and row["revisionDigest"] == marker["revisionDigest"]
            and row["eventHeadDigest"] == marker["eventHeadDigest"]
            and row["warning"] == ["PDF_OVERLAPPING_STREAMS"]
            and row["unresolved"] == 0
            and row["lines"] == 32
            and row["approvalEvents"] == row["handoffs"] == 0
            and row["denied"] >= 1,
            "actual all-resolved distinct overlap block missing",
        )
        # Independent stale-generation control on 16p only. Both 2p retained
        # extraction receipts (one current, one stale assignment) stay valid.
        fid = "pdf-text-1-sixteen-pages-v1"
        gen = int(
            self.sql(
                f"SELECT generation FROM m46.pdf_positive_corpus WHERE fixture_id='{fid}' AND enabled;"
            )
        )
        self.sql(
            f"UPDATE m46.pdf_positive_corpus SET enabled=false WHERE fixture_id='{fid}';"
        )
        disabled = int(
            self.sql(
                f"SELECT generation FROM m46.pdf_positive_corpus WHERE fixture_id='{fid}' AND NOT enabled;"
            )
        )
        check(
            disabled > gen,
            "actual independent corpus disable generation did not rotate",
        )
        self.retained(runs["overlap"], False)
        self.sql(
            f"UPDATE m46.pdf_positive_corpus SET enabled=true WHERE fixture_id='{fid}';"
        )
        check(
            int(
                self.sql(
                    f"SELECT generation FROM m46.pdf_positive_corpus WHERE fixture_id='{fid}' AND enabled;"
                )
            )
            > disabled,
            "actual independent 16p corpus reenable did not rotate",
        )
        self.retained(runs["overlap"], False)
        self.retained(runs["current"], True)
        self.retained(runs["stale"], True)
        expected = {
            "extraction_run": 4,
            "extraction_result": 3,
            "extraction_candidate": 72,
            "pdf_extraction_binding": 4,
            "pdf_extraction_row_origin": 72,
            "processing_grant": 4,
            "pdf_positive_receipt": 3,
            "match_plan": 39,
            "match_decision": 36,
            "duplicate_group": 0,
            "duplicate_member": 0,
            "technical_revision": 3,
            "technical_event": 8,
            "pdf_technical_handoff": 2,
            "profile_proof": 0,
            "qualified_source": 0,
            "pdf_positive_qualified_source": 0,
        }
        check(
            all(
                self.sql("SELECT count(*) FROM m46." + t + ";") == str(n)
                for t, n in expected.items()
            ),
            "unexpected genuine source/technical/expired inventory",
        )
        check(
            self.sql("SELECT count(*) FROM public.inquiry WHERE status='TRIAGE';")
            == "3"
            and self.sql(
                "SELECT count(*) FROM m46.processing_grant WHERE state='COMPLETE' AND profile='PDF-TEXT-1';"
            )
            == "3"
            and self.sql(
                "SELECT to_regclass('m46.technical_handoff') IS NULL AND to_regclass('m46.pdf_dry_receipt') IS NULL;"
            )
            == "t",
            "unexpected source generic/quote/status authority",
        )
        # Expiration is observed on the trusted DB clock, not a forged timestamp.
        end = time.monotonic() + 135
        while (
            self.sql(f"""SELECT count(*) FROM m46.processing_grant WHERE id='{expired["grantId"]}'
          AND state='ISSUED' AND expires_at<clock_timestamp() AND token_hash IS NULL;""")
            != "1"
        ):
            check(time.monotonic() < end, "actual issued PDF grant did not expire")
            time.sleep(0.5)
        check(
            self.private_driver("confirm", {"runs": runs, "proof": proof}, timeout=60)
            == {"confirmed": True},
            "actual pre-snapshot current/stale proof refused",
        )
        self.quiesce()
        restore.acceptance(self, runs, proof, expired)
        self.ledger.update(
            authority="SEALED_PDF_TECHNICAL_ONLY",
            result="PASS_REAL_ISOLATED_SEALED_PDF_PAIRED_RESTORE",
            documents=3,
            decoded_streams=36,
            extracted_documents=3,
            extracted_candidates=72,
            persisted_runs=4,
            persisted_candidates=72,
            physical_origins=72,
            expired_issued_grants=1,
            technical_revisions=3,
            technical_events=8,
            manual_decisions=36,
            match_plans=39,
            technical_handoffs=2,
            overlap_resolved=32,
            current_receipts=1,
            current_qualifications=0,
            no_duplicate_groups=True,
            overlap_approval_blocked=True,
            assignment_stale_denied=True,
            corpus_reinstate_denied=True,
            monitor_stopped=True,
            fresh_pdf_denied=True,
            retained_after_monitor=True,
            l0_denied=True,
            eligibleForQuote=False,
        )
        self.save()

    def clean(self):
        if self.api_child is not None and self.api_child.poll() is None:
            # The exact owning container is removed by inherited cleanup. Reap
            # this client process first; on success explicit app.close already
            # completed before either snapshot was made.
            self.api_child.terminate()
            try:
                self.api_child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.api_child.kill()
                self.api_child.wait(timeout=5)
        super().clean()
        self.ledger["elapsed_seconds"] = max(
            1, int(time.monotonic() - self.started_monotonic)
        )
        self.save()


def main():
    import argparse

    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--genuine", action="store_true", required=True)
    p.parse_args()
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
            prefix="stdu-pdf-restore-source-", dir=os.getenv("RUNNER_TEMP")
        )
    )
    client, binary = dry.establish_client(scratch)
    context, revision = dry.committed_source(scratch)
    base.ROOT = context
    dry.NETWORKS.update(
        {
            "m46-api": {"m46-db", "m46-cache", "m46-stream", "m46-pdf-parse"},
            "m46-parser": {"m46-pdf-parse"},
        }
    )
    base.SERVICES = dry.GENUINE | {"m46-parser"}
    base.NETS = {
        "m46-db",
        "m46-cache",
        "m46-stream",
        "m46-scan",
        "m46-signature-egress",
        "m46-pdf-parse",
    }
    base.FILES = [
        context / "infra/isolated-clam/compose.yaml",
        context / "infra/compose/compose.m46-ci-overrides.yaml",
        context / "infra/compose/compose.m46-pdf-restore-source.yaml",
    ]
    trial = PdfRestoreSource(client, binary, revision, context)

    def interrupted(*_):
        raise Error("PDF paired restore trial interrupted")

    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, interrupted)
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
                "PDF RESTORE RESOURCE REPORT: "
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
        RuntimeError,
    ) as e:
        # Never log CLI argv, customer values, credentials or proof contents.
        safe = (
            str(e)
            if isinstance(e, Error)
            or (
                isinstance(e, RuntimeError)
                and re.fullmatch(r"M46 restore: [A-Za-z0-9_. /-]{1,160}", str(e))
            )
            else type(e).__name__
        )
        print("PDF paired restore trial failed: " + safe, file=sys.stderr, flush=True)
        sys.exit(1)
