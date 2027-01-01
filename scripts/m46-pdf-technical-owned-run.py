"""Fresh actual 10 PDF technical/browser acceptance, separate from 08/09.

Only exact owned isolated containers; four actual guest uploads, genuine raw
and independently decoded ClamD proofs, actual PDF parser and immutable rows.
Then stop parser/monitor and prove retained-only manual technical authority.
"""

import importlib.util
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MOD = importlib.util.spec_from_file_location(
    "m46_extraction_trial", ROOT / "scripts/m46-pdf-extraction-owned-run.py"
)
extraction = importlib.util.module_from_spec(MOD)
MOD.loader.exec_module(extraction)
positive, dry, base = extraction.positive, extraction.dry, extraction.base
Error, check, parse = extraction.Error, extraction.check, extraction.parse
UUID = extraction.UUID
MODE = "sealed-synthetic-v1"


class TechnicalTrial(extraction.ExtractionTrial):
    def __init__(self, client, binary, revision, mode):
        super().__init__(client, binary, revision, mode)
        roles = {"BROWSER"} if mode == "genuine" else {"PDF_TECH_DB"}
        if mode == "controlled":
            for role in ("PDF_POSITIVE_UNIT", "PDF_PARSER_UNIT"):
                self.owned_tags.pop(role)
                self.env.pop("M46_" + role + "_IMAGE")
        for role in roles:
            tag = f"{self.project}-{role.lower().replace('_', '-')}:trial"
            self.owned_tags[role] = tag
            self.env["M46_" + role + "_IMAGE"] = tag
        self.ledger.update(
            evidence="GENUINE_SEALED_PDF_TECHNICAL_ONLY"
            if mode == "genuine"
            else "CONTROLLED_PDF_TECHNICAL_DB_ONLY",
            technical_revisions=0,
            technical_handoffs=0,
        )
        self.save()

    def expected_env(self, name):
        if name == "m46-browser":
            return {"M46_ENGINEER_PASSWORD": self.env["M46_ENGINEER_PASSWORD"]}
        e = super().expected_env(name)
        if name in ("m46-api", "m46-init", "m46-pdf-control"):
            e["M46_PDF_TECHNICAL"] = MODE
        if name == "m46-pdf-control":
            e["M46_PDF_TECHNICAL_PROOF_OWNER_URL"] = e.pop(
                "M46_PDF_EXTRACT_PROOF_OWNER_URL"
            )
        return e

    def expected_mounts(self, name):
        if name == "m46-browser":
            return {}
        m = super().expected_mounts(name)
        if name == "m46-init":
            m["/repo/scripts/m46-pdf-technical-init.mjs"] = str(
                base.ROOT / "scripts/m46-pdf-technical-init.mjs"
            )
        if name == "m46-api":
            for p in ("m46-pdf-technical-http.mjs", "m46-browser-relay.mjs"):
                m["/app/" + p] = str(base.ROOT / "scripts" / p)
        return m

    def inspect_config(self):
        positive.PositiveTrial.inspect_config(self)
        services = self.config["services"]
        if self.mode == "genuine":
            check(
                set(services["m46-api"]["networks"])
                == {"m46-db", "m46-cache", "m46-stream", "m46-pdf-parse", "m46-web"}
                and services["m46-api"]["networks"]["m46-web"].get("aliases")
                == ["m46-api-web"]
                and services["m46-parser"]["networks"]["m46-pdf-parse"].get("aliases")
                == ["m46-pdf-parser"],
                "exact private browser and parser networks",
            )
            web = services["m46-browser"]
            check(
                web["user"] == "1000:1000"
                and web["read_only"] is True
                and web["cap_drop"] == ["ALL"]
                and web["security_opt"] == ["no-new-privileges:true"]
                and web["ipc"] == "private"
                and web["pids_limit"] == 192
                and int(web["mem_limit"]) == 3 * 1024**3
                and int(web["shm_size"]) == 1024**3
                and float(web["cpus"]) == 2
                and set(web["tmpfs"])
                == {
                    "/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777",
                    "/repo/apps/web/.next/standalone/apps/web/.next/cache:rw,noexec,nosuid,nodev,size=64m,uid=1000,gid=1000",
                },
                "bounded private browser",
            )
        else:
            check(
                set(services) == dry.CONTROL,
                "control has only fresh DB/init/controlled SQL, no scanner/parser or browser",
            )

    def attest(self):
        super().attest()
        if "m46-browser" in self.containers:
            x = self.get("container", self.service("m46-browser"))
            h = x["HostConfig"]
            check(
                x["Config"].get("User") == "1000:1000"
                and h["ReadonlyRootfs"]
                and h["CapDrop"] == ["ALL"]
                and not h.get("CapAdd")
                and h["SecurityOpt"] == ["no-new-privileges:true"]
                and h["IpcMode"] == "private"
                and h["PidsLimit"] == 192
                and h["Memory"] == 3 * 1024**3
                and h["ShmSize"] == 1024**3
                and h["NanoCpus"] == 2000000000
                and h["Tmpfs"]
                == {
                    "/tmp": "rw,noexec,nosuid,nodev,size=512m,mode=1777",
                    "/repo/apps/web/.next/standalone/apps/web/.next/cache": "rw,noexec,nosuid,nodev,size=64m,uid=1000,gid=1000",
                },
                "actual browser read-only resource boundary",
            )
            env = dict(x.split("=", 1) for x in x["Config"]["Env"])
            check(
                env.get("NEXT_PUBLIC_M46_SPECIFICATIONS") == "v1"
                and env.get("NEXT_PUBLIC_M46_PDF_POSITIVE") == MODE
                and env.get("NEXT_PUBLIC_API_BASE_URL") == "http://127.0.0.1:3001"
                and not any(
                    k.startswith("M46_") and k != "M46_ENGINEER_PASSWORD" for k in env
                ),
                "actual browser only exact synthetic login credential and build flags",
            )

    def build_technical_control(self):
        tag, parent = self.owned_tags["PDF_TECH_DB"], self.owned_tags["PDF_EXTRACT_DB"]
        check(
            not base.run(["docker", "image", "ls", "--format", "{{.ID}}", tag]),
            "control image tag collision",
        )
        self.intent("build", tag)
        self.assert_target()
        check(
            self.get("image", parent)["Id"] == self.images[parent],
            "exact 09 controlled image changed",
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
                "M46_PDF_EXTRACTION_CONTROL_IMAGE=" + parent,
                "-f",
                str(base.ROOT / "services/m46-pdf-profile/technical_db/Dockerfile"),
                str(base.ROOT),
            ],
            timeout=720,
        )
        x = self.get("image", tag)
        check(
            x["Config"].get("Labels", {}).get(base.LABEL) == self.id
            and set(x.get("RepoTags") or []) == {tag}
            and self.get("image", parent)["Id"] == self.images[parent],
            "exact controlled image ownership changed",
        )
        self.images[tag] = x["Id"]
        self.ledger["images"][tag] = x["Id"]
        self.save()

    def begin(self):
        self.inspect_config()
        self.build("BUILD", "apps/api/Dockerfile", "build")
        if self.mode == "genuine":
            self.build("API", "apps/api/Dockerfile", "runtime")
            self.build("CLAM", "infra/isolated-clam/Dockerfile")
        positive.PositiveTrial.build_pdf(
            self, "PDF", "services/m46-pdf-profile/Dockerfile"
        )
        positive.PositiveTrial.build_pdf(
            self,
            "PDF_POSITIVE",
            "services/m46-pdf-profile/positive_verify/Dockerfile",
            "PDF",
            target="final" if self.mode == "genuine" else "controlled",
        )
        if self.mode == "genuine":
            positive.PositiveTrial.build_pdf(
                self,
                "PDF_PARSER",
                "services/m46-pdf-profile/extract/Dockerfile",
                "PDF",
                target="final",
            )
            self.build("BROWSER", "infra/compose/Dockerfile.m46-pdf-technical-browser")
        else:
            self.build_control()
            self.build_technical_control()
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
            "exact disposable 10 identities and env/network attested before execution"
        )

    def technical_acl(self):
        api = (
            "m46.pdf_match_context(uuid,uuid,int,uuid,uuid,uuid,jsonb)",
            "m46.pdf_issue_handoff(uuid,uuid,int,uuid,uuid,uuid,int,jsonb)",
            "m46.pdf_read_handoff(uuid,uuid,int,uuid,uuid)",
        )
        roles = (
            "stdu_runtime",
            "stdu_m46_pdf_processor_test",
            "stdu_m46_scan_test",
            "stdu_m46_verifier_test",
            "stdu_m46_processor_test",
            *(r[0] for r in positive.ROLES.values()),
        )
        acl = [
            *(f"has_function_privilege('stdu_runtime','{f}','EXECUTE')" for f in api),
            *(
                f"NOT has_function_privilege('{r}','{f}','EXECUTE')"
                for r in roles[1:]
                for f in api
            ),
            *(
                f"NOT has_function_privilege('{r}','m46.pdf_retained_source(uuid,uuid,uuid,int)','EXECUTE')"
                for r in roles
            ),
            *(
                f"NOT has_function_privilege('{r}','m46.pdf_retained_extraction_material(uuid,uuid)','EXECUTE')"
                for r in roles
            ),
            *(
                f"NOT has_table_privilege('{r}','m46.pdf_technical_handoff','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')"
                for r in roles
            ),
        ]
        check(
            self.sql("SELECT " + " AND ".join(acl) + ";") == "t",
            "actual PDF retained/technical API role separation",
        )

    def http_technical(self, value, mode=None, timeout=600):
        self.assert_target()
        args = [
            self.binary,
            "exec",
            "-i",
            self.service("m46-api"),
            "node",
            "/app/m46-pdf-technical-http.mjs",
        ]
        if mode:
            check(mode == "extract-before-stop", "invalid HTTP driver mode")
            args.append(mode)
        p = subprocess.run(
            args,
            input=json.dumps(value),
            capture_output=True,
            text=True,
            env=self.client,
            cwd=base.ROOT,
            timeout=timeout,
            check=False,
        )
        if p.returncode:
            safe = [
                l
                for l in p.stderr.splitlines()
                if re.fullmatch(r"PDF_TECH_HTTP_FAILURE:[a-z-]+:[A-Za-z0-9_]+", l)
                and len(l) < 170
            ]
            if safe:
                print(safe[-1], file=sys.stderr, flush=True)
            raise Error("actual PDF technical HTTP acceptance failed")
        return parse(p.stdout, 131072)

    def retained(self, run, wanted):
        check(
            UUID.fullmatch(run["runId"]) and UUID.fullmatch(run["inquiryId"]),
            "invalid exact retained scope",
        )
        check(
            self.sql(
                f"SELECT m46.pdf_retained_extraction_ok('{run['runId']}','{run['inquiryId']}');"
            )
            == ("t" if wanted else "f"),
            "actual retained source policy generation mismatch",
        )

    def processing_stopped(self):
        names = (
            "m46-parser",
            "m46-pdf-monitor",
            "m46-pdf-raw",
            "m46-pdf-verifier",
            "m46-clamd",
        )
        return all(
            not self.get("container", self.service(name))["State"]["Running"]
            for name in names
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
            ("browser", two),
            ("overlap", large),
            ("assignment", two),
            ("catalog", two),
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
            self.sql("SELECT count(*) FROM m46.pdf_positive_qualified_source;") == "4"
            and self.sql(
                "SELECT coalesce(sum(jsonb_array_length(candidate->'manifest'->'streams')),0) FROM m46.pdf_positive_verifier_evidence;"
            )
            == "38",
            "four separate exact genuine qualification receipts",
        )
        self.no_processing_authority(4)
        # Four independently uploaded and genuinely parsed sources, all before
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
                len({r[k] for r in runs.values()}) == 4, "independent real scoped runs"
            )
        check(
            self.sql("SELECT count(*) FROM m46.extraction_result;") == "4"
            and self.sql("SELECT count(*) FROM m46.extraction_candidate;") == "76"
            and self.sql("SELECT count(*) FROM m46.pdf_extraction_row_origin;") == "76"
            and self.sql(
                "SELECT count(*) FROM m46.processing_grant WHERE state='COMPLETE' AND profile='PDF-TEXT-1';"
            )
            == "4",
            "actual exact 09 extraction inventory",
        )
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
            "actual four complete 09 results /76 physical origins; ClamD, raw worker, verifier, monitor and parser stopped, retained-only policy still current"
        )
        prepared = self.http_technical(
            {
                "browserRun": runs["browser"],
                "overlapRun": runs["overlap"],
                "controls": {
                    "assignment": runs["assignment"],
                    "catalog": runs["catalog"],
                },
            },
            timeout=600,
        )
        check(
            set(prepared) == {"products", "overlapProof", "controls"}
            and len(prepared["products"]) == 32
            and set(prepared["controls"]) == {"assignment", "catalog"},
            "actual staged technical proofs",
        )
        self.run_browser(runs, prepared)
        self.final_owner_inventory(runs, prepared)

    def run_browser(self, runs, prepared):
        # API stays bound to loopback; a separate relay binds only its private
        # API↔browser network alias, exactly like the existing isolated trial.
        self.assert_target()
        relay_log = self.ledger_path.parent / "pdf-tech-relay.log"
        browser_log = self.ledger_path.parent / "pdf-tech-browser.log"
        with relay_log.open("xb") as rout, browser_log.open("xb") as bout:
            relay = subprocess.Popen(
                [
                    self.binary,
                    "exec",
                    self.service("m46-api"),
                    "node",
                    "--input-type=module",
                    "-e",
                    "import {startBrowserRelay} from '/app/m46-browser-relay.mjs';const close=await startBrowserRelay('api');console.log('PDF_TECH_RELAY_READY');await new Promise(resolve=>{process.once('SIGTERM',resolve);process.once('SIGINT',resolve)});await close();",
                ],
                stdout=rout,
                stderr=rout,
                env=self.client,
                cwd=base.ROOT,
            )
            child = None
            try:
                end = time.monotonic() + 15
                while time.monotonic() < end:
                    check(relay.poll() is None, "private API relay exited")
                    if (
                        "PDF_TECH_RELAY_READY"
                        in relay_log.read_text(encoding="utf-8").splitlines()
                    ):
                        break
                    time.sleep(0.15)
                else:
                    raise Error("private API relay readiness timeout")
                self.start("m46-browser")
                self.attest()
                child = subprocess.Popen(
                    [
                        self.binary,
                        "exec",
                        "-i",
                        self.service("m46-browser"),
                        "node",
                        "/repo/scripts/m46-pdf-technical-browser.mjs",
                    ],
                    stdin=subprocess.PIPE,
                    stdout=bout,
                    stderr=bout,
                    env=self.client,
                    cwd=base.ROOT,
                    text=True,
                )
                child.stdin.write(
                    json.dumps(
                        {
                            "browserRun": runs["browser"],
                            "overlapRun": runs["overlap"],
                            "products": prepared["products"],
                        }
                    )
                )
                child.stdin.close()
                proof = self.browser_marker_pdf(child, "corpus-revoke", 240)
                self.handoff_facts(runs["browser"], proof)
                for run in runs.values():
                    self.retained(run, True)
                check(
                    self.processing_stopped(),
                    "live authority restarted before corpus control",
                )
                fid = "pdf-text-1-two-pages-v1"
                old = int(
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
                    disabled > old, "actual corpus revocation did not rotate generation"
                )
                for name, run in runs.items():
                    self.retained(run, name == "overlap")
                self.browser_mark_pdf("corpus-revoke")
                again = self.browser_marker_pdf(child, "corpus-reenable", 60)
                check(again == proof, "browser changed historical receipt binding")
                self.handoff_facts(runs["browser"], proof)
                self.sql(
                    f"UPDATE m46.pdf_positive_corpus SET enabled=true WHERE fixture_id='{fid}';"
                )
                new = int(
                    self.sql(
                        f"SELECT generation FROM m46.pdf_positive_corpus WHERE fixture_id='{fid}' AND enabled;"
                    )
                )
                check(
                    new > disabled,
                    "actual re-enable failed to rotate old proof generation",
                )
                for name, run in runs.items():
                    self.retained(run, name == "overlap")
                self.browser_mark_pdf("corpus-reenable")
                child.wait(timeout=120)
                check(
                    child.returncode == 0,
                    "actual PDF desktop/mobile browser test failed",
                )
                bodies = [
                    l
                    for l in browser_log.read_text(encoding="utf-8").splitlines()
                    if l.startswith("{")
                ]
                check(
                    len(bodies) == 1 and parse(bodies[0], 32768) == proof,
                    "closed actual browser marker/final proof mismatch",
                )
                self.handoff_facts(runs["browser"], proof)
                self.browser_proof = proof
            except BaseException:
                safe = [
                    l
                    for l in browser_log.read_text(encoding="utf-8").splitlines()
                    if re.fullmatch(
                        r"PDF_TECH_BROWSER_FAILURE:[a-z-]+:[A-Za-z0-9_]+", l
                    )
                    and len(l) < 170
                ]
                if safe:
                    print(safe[-1], file=sys.stderr, flush=True)
                raise
            finally:
                for process in (child, relay):
                    if process is not None and process.poll() is None:
                        process.terminate()
                        try:
                            process.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            process.kill()
                            process.wait(timeout=5)

    def browser_marker_pdf(self, child, kind, timeout):
        check(
            kind in {"corpus-revoke", "corpus-reenable"},
            "invalid browser corpus marker",
        )
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            check(child.poll() is None, "actual browser exited before " + kind)
            v = base.run(
                [
                    "docker",
                    "exec",
                    self.service("m46-browser"),
                    "cat",
                    "/tmp/m46-pdf-tech-" + kind,
                ],
                check_code=False,
                timeout=4,
            )
            if v:
                return parse(v, 32768)
            time.sleep(0.2)
        raise Error("actual browser corpus marker timeout: " + kind)

    def browser_mark_pdf(self, kind):
        check(
            kind in {"corpus-revoke", "corpus-reenable"}, "invalid owned corpus marker"
        )
        self.assert_target()
        base.run(
            [
                "docker",
                "exec",
                self.service("m46-browser"),
                "touch",
                "/tmp/m46-pdf-tech-" + kind + "-done",
            ]
        )

    def handoff_facts(self, run, proof):
        for k in ("runId", "revisionId", "handoffId", "requestId"):
            check(UUID.fullmatch(proof[k]), "invalid exact technical proof ID")
        for k in ("revisionDigest", "eventDigest", "handoffDigest"):
            check(
                positive.HEX.fullmatch(proof[k]), "invalid exact technical proof digest"
            )
        check(proof["runId"] == run["runId"], "wrong handoff proof run")
        rid = run["runId"]
        hid = proof["handoffId"]
        data = parse(
            self.sql(
                f"""SELECT jsonb_build_object('receipt',h.receipt,'receiptSha',encode(h.receipt_digest,'hex'),'requestId',h.request_id,'revisionId',h.revision_id,'revisionDigest',encode(r.digest,'hex'),'eventDigest',encode(e.event_digest,'hex'),'eventAction',e.action,'approvalSame',h.approval_event_digest=h.event_head_digest AND e.actor_id=h.actor_id AND r.responsible_engineer_id=h.actor_id,'extractionDigest',encode(z.digest,'hex'),'planDigest',encode(p.digest,'hex'),'catalog',p.catalog_snapshot,'targets',r.snapshot->'targets','lines',r.snapshot->'lines','status',m46.engineering_status(r.id),'exactSource',h.document_id=er.document_id AND h.inquiry_id=er.inquiry_id AND p.run_id=er.id AND r.run_id=er.id AND h.plan_id=r.plan_id AND h.revision_digest=r.digest AND h.event_sequence=e.seq AND r.inquiry_version=h.inquiry_version) FROM m46.pdf_technical_handoff h JOIN m46.extraction_run er ON er.id=h.run_id JOIN m46.extraction_result z ON z.run_id=er.id JOIN m46.match_plan p ON p.id=h.plan_id JOIN m46.technical_revision r ON r.id=h.revision_id JOIN m46.technical_event e ON e.run_id=h.run_id AND e.event_digest=h.event_head_digest WHERE h.id='{hid}' AND h.run_id='{rid}';"""
            )
        )
        receipt = data["receipt"]
        check(
            data["receiptSha"]
            == proof["handoffDigest"]
            == receipt["handoffDigest"]
            == positive.digest(
                positive.canonical(
                    {k: v for k, v in receipt.items() if k != "handoffDigest"}
                )
            )
            and data["requestId"] == proof["requestId"]
            and data["revisionId"] == proof["revisionId"]
            and data["revisionDigest"]
            == proof["revisionDigest"]
            == receipt["revisionDigest"]
            and data["eventDigest"]
            == proof["eventDigest"]
            == receipt["eventHeadDigest"]
            == receipt["approvalEventDigest"]
            and data["eventAction"] == "APPROVE"
            and data["approvalSame"]
            and data["status"] == "APPROVED"
            and data["exactSource"]
            and receipt["handoffId"] == hid
            and receipt["runId"] == rid
            and receipt["inquiryId"] == run["inquiryId"]
            and receipt["documentId"] == run["documentId"],
            "actual immutable approved receipt/digest/actor binding",
        )
        check(
            receipt["schema"] == "R1-013-pdf-technical-handoff-isolated-v1"
            and receipt["scope"] == "SINGLE_EXTRACTION_RUN"
            and receipt["wholeInquiryCoverage"] == "NOT_ESTABLISHED"
            and receipt["eligibleForQuote"] is False
            and receipt["planDigest"] == data["planDigest"]
            and receipt["catalogDigest"]
            == positive.digest(positive.canonical([data["catalog"], data["targets"]])),
            "actual exact restricted handoff scope/current catalog snapshot",
        )
        fixture = run["fixture"]
        check(fixture["pages"] == 2, "overlap may not have handoff")
        expected = extraction.expected_result(fixture)
        origins = []
        for c in expected["candidates"]:
            m = fixture["manifest"][(c["ordinal"] - 1) // 2]
            origins.append(
                {
                    "ordinal": c["ordinal"],
                    "page": m["page"],
                    "rowStart": c["coordinate"]["row_start"],
                    "rowEnd": c["coordinate"]["row_end"],
                    "streamOrdinal": m["ordinal"],
                    "objectId": m["object_id"],
                    "rawOffset": m["raw_offset"],
                    "rawSize": m["raw_size"],
                    "rawSha256": m["raw_sha"],
                    "decodedSize": m["decoded_size"],
                    "decodedSha256": m["decoded_sha"],
                }
            )
        check(
            receipt["source"]
            == {
                "sha256": fixture["sha"],
                "sizeBytes": fixture["size"],
                "format": "PDF",
                "profile": "PDF-TEXT-1",
                "policy": "spec-processing-v1",
                "extractionDigest": data["extractionDigest"],
                "candidateCount": 4,
                "scanReceiptSha256": run["receiptSha"],
                "manifestSha256": run["manifestSha"],
                "rowOriginDigest": positive.digest(positive.canonical(origins)),
            },
            "actual source manifest and all ordinal physical origin digest",
        )
        check(
            [l["ordinal"] for l in receipt["lines"]] == [2, 4]
            and [l["row"]["ordinal"] for l in data["lines"]] == [2, 4],
            "no invented duplicate/group/handoff row",
        )
        for line, prior in zip(receipt["lines"], data["lines"], strict=True):
            c = expected["candidates"][line["ordinal"] - 1]
            o = origins[line["ordinal"] - 1]
            check(
                line
                == {
                    "ordinal": c["ordinal"],
                    "rowRefDigest": positive.digest(positive.canonical(prior["row"])),
                    "candidateDigest": positive.digest(positive.canonical(c)),
                    "originGroupId": None,
                    "productId": prior["catalog"]["productId"],
                    "productRevisionId": prior["catalog"]["revisionId"],
                    "quantityDecimal": c["parsed_fields"]["quantity_decimal"],
                    "unitLiteral": " pcs",
                    "origin": {k: v for k, v in o.items() if k != "ordinal"},
                },
                "actual exact physical handoff line or manual quantity/unit mismatch",
            )
        return data["receiptSha"]

    def final_owner_inventory(self, runs, prepared):
        for name in ("assignment", "catalog"):
            self.handoff_facts(runs[name], prepared["controls"][name])
        self.handoff_facts(runs["browser"], self.browser_proof)
        overlap_run = runs["overlap"]["runId"]
        proof = prepared["overlapProof"]
        check(
            proof["runId"] == overlap_run and UUID.fullmatch(proof["revisionId"]),
            "actual overlap scoped proof",
        )
        row = parse(
            self.sql(
                f"""SELECT jsonb_build_object('status',m46.engineering_status(r.id),'revisionId',r.id,'revisionDigest',encode(r.digest,'hex'),'eventHeadDigest',encode(e.event_digest,'hex'),'warning',r.snapshot->'blockingWarnings','unresolved',(SELECT count(*) FROM jsonb_array_elements(r.snapshot->'lines') x(j) WHERE jsonb_array_length(j->'unresolved')>0),'lines',jsonb_array_length(r.snapshot->'lines'),'approvalEvents',(SELECT count(*) FROM m46.technical_event WHERE run_id=r.run_id AND action='APPROVE'),'handoffs',(SELECT count(*) FROM m46.pdf_technical_handoff WHERE run_id=r.run_id),'denied',(SELECT count(*) FROM m46.spec_workflow_event WHERE run_id=r.run_id AND operation='ENGINEERING_APPROVE' AND outcome='DENIED')) FROM m46.technical_revision r JOIN m46.technical_event e ON e.revision_id=r.id AND e.action='SUBMIT' WHERE r.run_id='{overlap_run}';"""
            )
        )
        check(
            row["status"] == "IN_REVIEW"
            and row["revisionId"] == proof["revisionId"]
            and row["revisionDigest"] == proof["revisionDigest"]
            and row["eventHeadDigest"] == proof["eventHeadDigest"]
            and row["warning"] == ["PDF_OVERLAPPING_STREAMS"]
            and row["unresolved"] == 0
            and row["lines"] == 32
            and row["approvalEvents"] == 0
            and row["handoffs"] == 0
            and row["denied"] >= 1,
            "actual all-resolved overlap remains distinct approval/handoff blocker",
        )
        counts = {
            "extraction_run": 4,
            "extraction_result": 4,
            "extraction_candidate": 76,
            "pdf_extraction_row_origin": 76,
            "processing_grant": 4,
            "pdf_positive_receipt": 4,
            "match_plan": 42,
            "match_decision": 38,
            "duplicate_group": 0,
            "duplicate_member": 0,
            "technical_revision": 4,
            "technical_event": 11,
            "pdf_technical_handoff": 3,
            "profile_proof": 0,
            "qualified_source": 0,
            "pdf_positive_qualified_source": 0,
        }
        check(
            all(
                self.sql("SELECT count(*) FROM m46." + t + ";") == str(n)
                for t, n in counts.items()
            ),
            "actual exact four source/technical inventory, no extra run/group/handoff",
        )
        check(
            self.sql("SELECT count(*) FROM public.inquiry WHERE status='TRIAGE';")
            == "4"
            and self.sql(
                "SELECT count(*) FROM m46.processing_grant WHERE state='COMPLETE' AND profile='PDF-TEXT-1';"
            )
            == "4"
            and self.sql(
                "SELECT to_regclass('m46.technical_handoff') IS NULL AND to_regclass('m46.pdf_dry_receipt') IS NULL;"
            )
            == "t"
            and self.processing_stopped(),
            "no live parser/scanner, quote/status or generic handoff authority",
        )
        self.ledger.update(
            authority="SEALED_PDF_TECHNICAL_ONLY",
            documents=4,
            decoded_streams=38,
            extracted_documents=4,
            extracted_candidates=76,
            persisted_runs=4,
            persisted_candidates=76,
            physical_origins=76,
            technical_revisions=4,
            technical_events=11,
            manual_decisions=38,
            match_plans=42,
            technical_handoffs=3,
            overlap_resolved=32,
            no_duplicate_groups=True,
            overlap_approval_blocked=True,
            browser_approved=True,
            assignment_stale_denied=True,
            catalog_stale_denied=True,
            corpus_reinstate_denied=True,
            monitor_stopped=True,
            fresh_pdf_denied=True,
            retained_after_monitor=True,
            eligibleForQuote=False,
            l0_denied=True,
            current_receipts=0,
            current_qualifications=0,
            result="PASS_REAL_ISOLATED_SEALED_PDF_TECHNICAL_ONLY",
        )
        self.observed(
            "four actual PDF runs, desktop manual approval/current receipt, independent assignment/catalogue/corpus refusal; all 32 overlap positions resolved but approval denied; exact immutable physical origin handoffs and no quote/original access"
        )

    def controlled(self):
        self.start("m46-postgres")
        self.healthy("m46-postgres", 75)
        self.start("m46-init")
        self.finish("m46-init", 250)
        check(
            self.sql("SELECT count(*) FROM public.inquiry_source_document;") == "0"
            and self.sql("SELECT count(*) FROM m46.pdf_positive_corpus WHERE enabled;")
            == "0",
            "control fresh disabled corpus",
        )
        self.login_acl()
        self.processor_acl()
        self.technical_acl()
        self.start("m46-pdf-control")
        self.attest()
        self.finish("m46-pdf-control", 240)
        check(
            "CONTROLLED PDF TECHNICAL DB CONTRACT ONLY PASS"
            in base.run(
                ["docker", "logs", self.service("m46-pdf-control")]
            ).splitlines(),
            "controlled 10 actual DB marker missing",
        )
        self.ledger["result"] = "PASS_CONTROLLED_PDF_TECHNICAL_DB_CONTRACT_ONLY"
        self.observed(
            "separate fresh actual controlled PG10 retained-proof matrix; no genuine scanner/parser/browser in control"
        )


def main():
    import argparse

    p = argparse.ArgumentParser(description=__doc__)
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument("--genuine", action="store_true")
    mode.add_argument("--controlled", action="store_true")
    args = p.parse_args()
    kind = "genuine" if args.genuine else "controlled"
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
            prefix="stdu-pdf-technical-" + kind + "-", dir=os.getenv("RUNNER_TEMP")
        )
    )
    client, binary = dry.establish_client(scratch)
    context, revision = dry.committed_source(scratch)
    base.ROOT = context
    dry.NETWORKS.update(
        {
            "m46-api": {
                "m46-db",
                "m46-cache",
                "m46-stream",
                "m46-pdf-parse",
                "m46-web",
            },
            "m46-parser": {"m46-pdf-parse"},
            "m46-browser": {"m46-web"},
        }
    )
    base.SERVICES = (
        dry.GENUINE | {"m46-parser", "m46-browser"} if args.genuine else dry.CONTROL
    )
    base.NETS = (
        {
            "m46-db",
            "m46-cache",
            "m46-stream",
            "m46-scan",
            "m46-signature-egress",
            "m46-pdf-parse",
            "m46-web",
        }
        if args.genuine
        else {"m46-db"}
    )
    base.FILES = (
        [
            context / "infra/isolated-clam/compose.yaml",
            context / "infra/compose/compose.m46-ci-overrides.yaml",
            context / "infra/compose/compose.m46-pdf-technical.yaml",
        ]
        if args.genuine
        else [context / "infra/compose/compose.m46-pdf-technical-control.yaml"]
    )
    trial = TechnicalTrial(client, binary, revision, kind)

    def interrupted(*_):
        raise Error("PDF technical trial interrupted")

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
                "PDF TECHNICAL RESOURCE REPORT: "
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
            "PDF technical trial failed: "
            + (str(e) if isinstance(e, Error) else type(e).__name__),
            file=sys.stderr,
            flush=True,
        )
        sys.exit(1)
