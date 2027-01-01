"""10 controlled synthetic retained-provenance contract only.

Fresh disposable database 01--05 + 08 + 09 + 10, never actual scanner,
parser, original storage or human approval evidence. All synthetic observations
enter through the same bounded 08/09 procedures, not direct durable proof inserts.
Owner tamper tests are rollback-only in this isolated control database; no
production migration, role escalation or persistent trigger changes.
"""

from __future__ import annotations

import datetime
import hashlib
import json
import os
import secrets
import time
import uuid

import psycopg2
from extract_db.contract_probe import controlled_connection
from psycopg2.extras import RealDictCursor


class FreshDatabaseRequired(RuntimeError):
    """The controlled sentinel is absent; no seed operation is permitted."""


def require_controlled(workflow_only=None):
    workflow_mode = os.environ.get("M46_PDF_TECHNICAL_WORKFLOW_CONTROL")
    if not (
        (
            workflow_mode is None
            and workflow_only is None
            or workflow_mode == "controlled-workflow-only"
            and callable(workflow_only)
        )
        and __debug__
        and os.environ.get("APP_ENV") == "development"
        and os.environ.get("NODE_ENV") == "test"
        and os.environ.get("M46_ISOLATED_SCAN") == "v1"
        and os.environ.get("M46_PDF_POSITIVE") == "sealed-synthetic-v1"
        and os.environ.get("M46_PDF_EXTRACTION") == "sealed-synthetic-v1"
        and os.environ.get("M46_PDF_TECHNICAL") == "sealed-synthetic-v1"
        and os.environ.get("M46_PDF_POSITIVE_CONTRACT_TEST") == "controlled-db-only"
        and os.environ.get("SEC_API_02_SYNTHETIC_SCAN_ENABLED") in (None, "false")
        and not any(k.upper().startswith("PG") for k in os.environ)
        and not any(
            k in os.environ
            for k in (
                "M46_PDF_DB_DRY",
                "M46_PDF_DB_CONTRACT_TEST",
                "M46_HANDOFF_ISOLATED",
                "M46_FINAL_ISOLATED",
            )
        )
    ):
        raise RuntimeError("CONTROLLED_PDF_TECHNICAL_DB_ONLY_REQUIRED")


def main(workflow_only=None):
    # The optional caller is another controlled test, never a service. Its
    # separate mode is required before connecting to even the disposable DB.
    require_controlled(workflow_only)
    owner = controlled_connection("M46_PDF_TECHNICAL_PROOF_OWNER_URL", "postgres")

    def q(c, sqltxt, args=()):
        with c.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sqltxt, args)
            return [dict(x) for x in cur.fetchall()] if cur.description else []

    def one(c, s, args=()):
        rows = q(c, s, args)
        assert len(rows) == 1, (s[:80], len(rows))
        return rows[0]

    def val(c, s, args=()):
        return next(iter(one(c, s, args).values()))

    def deny(c, s, args=(), code=None):
        try:
            q(c, s, args)
        except psycopg2.Error as e:
            if code is not None:
                assert e.pgcode == code, (e.pgcode, e.diag.message_primary, code)
            return e.pgcode
        raise AssertionError("unexpected allow " + s[:70])

    def canon(x):
        return json.dumps(
            x, sort_keys=True, separators=(",", ":"), ensure_ascii=True
        ).encode()

    def digest(x):
        return hashlib.sha256(x).hexdigest()

    def with_digest(x):
        return {**x, "body_sha256": digest(canon(x))}

    def uid():
        return str(uuid.uuid4())

    def ms():
        return int(time.time() * 1000)

    roles = {}
    try:
        assert one(
            owner,
            "SELECT current_database() db, current_user::text principal, session_user::text session",
        ) == {"db": "stdu_m46_isolated", "principal": "postgres", "session": "postgres"}
        # Fail before any owner seed/tamper if this is not a fresh 10 control installation.
        assert val(
            owner,
            "SELECT to_regclass('m46.pdf_dry_corpus') IS NULL AND to_regclass('m46.technical_handoff') IS NULL",
        )
        assert val(
            owner,
            "SELECT to_regprocedure('m46.pdf_retained_source(uuid,uuid,uuid,integer)') IS NOT NULL AND to_regprocedure('m46.pdf_retained_extraction_ok(uuid,uuid)') IS NOT NULL",
        )
        # The genuine initializer enables both exact corpus rows. The
        # controlled initializer alone leaves them disabled at generation 1.
        # Never connect another login, enable anything, or seed while this
        # exact fresh sentinel/evidence inventory is absent, in EITHER mode.
        try:
            assert q(
                owner,
                "SELECT fixture_id,encode(sha,'hex') AS sha,size_bytes,pages,streams,enabled,generation FROM m46.pdf_positive_corpus ORDER BY size_bytes",
            ) == [
                {
                    "fixture_id": "pdf-text-1-two-pages-v1",
                    "sha": "93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1",
                    "size_bytes": 967,
                    "pages": 2,
                    "streams": 2,
                    "enabled": False,
                    "generation": 1,
                },
                {
                    "fixture_id": "pdf-text-1-sixteen-pages-v1",
                    "sha": "4e929b4572d296f7c83c3fc3f81b642187886d64ae9101734c0d7b2e7c3fee50",
                    "size_bytes": 8351,
                    "pages": 16,
                    "streams": 32,
                    "enabled": False,
                    "generation": 1,
                },
            ]
            assert q(
                owner,
                "SELECT fixture_id,count(*) FROM m46.pdf_positive_expected_stream GROUP BY fixture_id ORDER BY count(*)",
            ) == [
                {"fixture_id": "pdf-text-1-two-pages-v1", "count": 2},
                {"fixture_id": "pdf-text-1-sixteen-pages-v1", "count": 32},
            ]
            assert val(
                owner,
                "SELECT count(*)=1 AND bool_and(NOT ready AND epoch=1 AND instance IS NULL AND engine IS NULL AND db_version IS NULL AND db_date IS NULL AND fingerprint IS NULL AND probe_before_ms IS NULL AND probe_after_ms IS NULL) FROM m46.pdf_positive_health",
            )
            for table in (
                "profile_proof",
                "scanner_status",
                "pdf_positive_claim_binding",
                "pdf_positive_stream_access",
                "pdf_positive_challenge",
                "pdf_positive_raw_evidence",
                "pdf_positive_verifier_evidence",
                "pdf_positive_receipt",
                "processing_grant",
                "access_event",
                "extraction_run",
                "extraction_access_event",
                "pdf_extraction_binding",
                "match_plan",
                "match_decision",
                "duplicate_group",
                "duplicate_member",
                "technical_revision",
                "technical_event",
                "spec_workflow_event",
                "cancel_extraction_command",
                "extraction_result",
                "extraction_candidate",
                "pdf_extraction_row_origin",
                "pdf_technical_handoff",
            ):
                assert val(owner, "SELECT count(*) FROM m46." + table) == 0
            for table in (
                "inquiry",
                "inquiry_upload_intent",
                "inquiry_source_document",
                "inquiry_source_document_scan_job",
            ):
                assert val(owner, "SELECT count(*) FROM public." + table) == 0
        except AssertionError:
            raise FreshDatabaseRequired(
                "CONTROLLED_PDF_TECHNICAL_FRESH_DB_REQUIRED"
            ) from None
        specs = {
            "raw": ("M46_PDF_POS_RAW_DATABASE_URL", "stdu_m46_pdf_pos_scan_test"),
            "ver": (
                "M46_PDF_POS_VERIFIER_DATABASE_URL",
                "stdu_m46_pdf_pos_verifier_test",
            ),
            "mon": (
                "M46_PDF_POS_MONITOR_DATABASE_URL",
                "stdu_m46_pdf_pos_monitor_test",
            ),
            "csv_worker": ("M46_WORKER_DATABASE_URL", "stdu_m46_scan_test"),
            "csv_ver": ("M46_VERIFIER_DATABASE_URL", "stdu_m46_verifier_test"),
            "processor": ("M46_PROCESSOR_DATABASE_URL", "stdu_m46_processor_test"),
            "runtime": ("STAFF_DATABASE_URL", "stdu_runtime"),
            "pdf_proc": (
                "M46_PDF_PROCESSOR_DATABASE_URL",
                "stdu_m46_pdf_processor_test",
            ),
        }
        for name, (key, principal) in specs.items():
            roles[name] = controlled_connection(key, principal)
            assert val(roles[name], "SELECT session_user::text") == principal
        raw, ver, mon = roles["raw"], roles["ver"], roles["mon"]
        runtime, proc = roles["runtime"], roles["pdf_proc"]
        source_sig = "m46.pdf_retained_source(uuid,uuid,uuid,integer)"
        extract_sig = "m46.pdf_retained_extraction_ok(uuid,uuid)"
        material_sig = "m46.pdf_retained_extraction_material(uuid,uuid)"
        for who, c in roles.items():
            for signature in (source_sig, extract_sig, material_sig):
                assert not val(
                    c,
                    "SELECT has_function_privilege(session_user,%s,'EXECUTE')",
                    (signature,),
                ), (who, signature)
            for group in (
                "stdu_m46_pdf_positive_owner",
                "stdu_m46_pdf_processing_owner",
                "stdu_m46_persistence_owner",
            ):
                assert not val(
                    c, "SELECT pg_has_role(session_user,%s,'MEMBER')", (group,)
                ), (who, group)
        # Exact two NOLOGIN private capabilities and owner; no PUBLIC spill.
        for signature, expected_owner, reader in (
            (
                source_sig,
                "stdu_m46_pdf_positive_owner",
                "stdu_m46_pdf_processing_owner",
            ),
            (
                extract_sig,
                "stdu_m46_pdf_processing_owner",
                "stdu_m46_persistence_owner",
            ),
            (
                material_sig,
                "stdu_m46_pdf_processing_owner",
                "stdu_m46_persistence_owner",
            ),
        ):
            assert (
                val(
                    owner,
                    "SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE oid=%s::regprocedure",
                    (signature,),
                )
                == expected_owner
            )
            actual = q(
                owner,
                "SELECT DISTINCT CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS r FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=%s::regprocedure AND a.privilege_type='EXECUTE'",
                (signature,),
            )
            assert {x["r"] for x in actual} == {expected_owner, reader}, (
                signature,
                actual,
            )
            assert val(
                owner,
                "SELECT NOT rolcanlogin FROM pg_roles WHERE rolname=%s",
                (reader,),
            )
        print(
            "ACTUAL ACL: retained source/extraction exact private NOLOGIN role chain; all direct logins denied",
            flush=True,
        )
        # Synthetic controlled facts only. No scanner, original or human approval.
        sig_date = datetime.datetime.now(datetime.UTC).replace(
            microsecond=0
        ) - datetime.timedelta(hours=1)
        date = sig_date.strftime("%Y-%m-%dT%H:%M:%S.000Z")
        engine = "ClamAV 1.4.7"
        version = "28224"
        fingerprint = digest(canon([engine, version, date]))
        instance = "12345678-1234-1234-1234-123456789abc:7:8"

        def beat(
            instance_=instance, before=None, after=None, engine_=engine, fp=fingerprint
        ):
            after = ms() - 1 if after is None else after
            before = after - 1 if before is None else before
            return one(
                mon,
                "SELECT * FROM m46.pdf_positive_note_health(true,%s,%s,%s,%s,%s,%s,%s)",
                (
                    instance_,
                    engine_,
                    version,
                    sig_date,
                    bytes.fromhex(fp),
                    before,
                    after,
                ),
            )

        def enable():
            q(
                owner,
                "UPDATE m46.pdf_positive_corpus SET enabled=true WHERE NOT enabled",
            )

        enable()
        fixture = one(
            owner,
            "SELECT * FROM m46.pdf_positive_corpus WHERE fixture_id='pdf-text-1-two-pages-v1'",
        )
        large = one(
            owner,
            "SELECT * FROM m46.pdf_positive_corpus WHERE fixture_id='pdf-text-1-sixteen-pages-v1'",
        )

        def staff_with_permissions(permissions):
            actor, role = uid(), uid()
            email = f"{actor}@example.invalid"
            q(
                owner,
                "INSERT INTO staff_user(id,email,email_normalized,display_name,password_hash,state) VALUES(%s,%s,%s,'Synthetic isolated engineer','$argon2id$synthetic-only','ACTIVE')",
                (actor, email, email),
            )
            q(
                owner,
                "INSERT INTO role(id,code,name,state) VALUES(%s,%s,'Isolated test only','ACTIVE')",
                (role, "m46-" + role),
            )
            q(
                owner,
                "INSERT INTO user_role(staff_user_id,role_id) VALUES(%s,%s)",
                (actor, role),
            )
            q(
                owner,
                "INSERT INTO role_permission(role_id,permission_id) SELECT %s,id FROM permission WHERE code=ANY(%s)",
                (role, permissions),
            )
            return actor

        def make_session(actor, seconds):
            sid = uid()
            q(
                owner,
                "INSERT INTO staff_session(id,staff_user_id,token_hash,auth_version,absolute_expires_at,last_seen_at) VALUES(%s,%s,%s,1,clock_timestamp()+make_interval(secs=>%s),clock_timestamp())",
                (sid, actor, secrets.token_bytes(32), seconds),
            )
            return sid

        permissions = [
            "specifications.process",
            "specifications.read",
            "specifications.review",
            "inquiries.documents.read",
            "inquiries.read_assigned",
        ]
        if workflow_only is not None:
            # Controlled technical decision test only; never human approval.
            permissions.append("specifications.approve")
        staff = staff_with_permissions(permissions)
        session = make_session(staff, 3600)
        reader = staff_with_permissions(
            ["specifications.read", "inquiries.documents.read", "inquiries.read_all"]
        )
        reader_session = make_session(reader, 3600)
        outsider = staff_with_permissions(
            [
                "specifications.read",
                "inquiries.documents.read",
                "inquiries.read_assigned",
            ]
        )
        outsider_session = make_session(outsider, 3600)

        def seed(fixture=fixture):
            inquiry, doc, intent = uid(), uid(), uid()
            sh = bytes(fixture["sha"])
            sz = fixture["size_bytes"]
            q(
                owner,
                "insert into inquiry(id,public_reference,kind,status,contact_snapshot,kind_details,upload_profile_code,assigned_engineer_user_id) values(%s,%s,'EQUIPMENT','TRIAGE','{}','{}','MVP_SAFE',%s)",
                (inquiry, secrets.token_hex(16), staff),
            )
            q(
                owner,
                "insert into inquiry_upload_intent(id,inquiry_id,state,safe_filename,declared_mime_type,declared_size_bytes,expected_sha256,expires_at) values(%s,%s,'CONSUMED','synthetic.pdf','application/pdf',%s,%s,clock_timestamp()+interval '5 minutes')",
                (intent, inquiry, sz, sh),
            )
            q(
                owner,
                "insert into inquiry_source_document(id,inquiry_id,upload_intent_id,uploader_kind,upload_channel,storage_key,sha256,size_bytes,detected_mime_type,original_filename,uploaded_at) values(%s,%s,%s,'ANONYMOUS','PUBLIC_WEB',%s,%s,%s,'application/pdf','synthetic.pdf',clock_timestamp())",
                (doc, inquiry, intent, secrets.token_hex(32), sh, sz),
            )
            job = val(
                owner,
                "SELECT id FROM inquiry_source_document_scan_job WHERE source_document_id=%s",
                (doc,),
            )
            return inquiry, doc, job

        def claim(doc):
            beat()
            token = secrets.token_bytes(32)
            cl = one(
                raw,
                "SELECT * FROM m46.pdf_positive_claim(%s,%s,%s)",
                (doc, token, uid()),
            )
            assert cl["source_document_id"] == doc
            return cl, token

        def snap(doc):
            r = one(ver, "SELECT * FROM m46.pdf_positive_snapshot(%s)", (doc,))
            m = json.loads(r["snapshot_text"])
            assert canon(m).decode() == r["snapshot_text"]
            assert bytes(r["snapshot_sha256"]).hex() == digest(canon(m))
            assert m["schema"] == "m46-pdf-positive-verifier-lease-input-v1"
            return m

        def times(start):
            time.sleep(0.007)
            now = ms()
            return start, now, now - 3, now - 1

        def arti_raw(cl, token, authorize=True):
            start = ms()
            if authorize:
                args = (cl["job_id"], cl["job_version"], token)
                deny(
                    roles["runtime"],
                    "SELECT * FROM public.inquiry_scan_read_authorized(%s,%s,%s)",
                    args,
                    "42501",
                )
                read = one(
                    roles["runtime"],
                    "SELECT * FROM m46.pdf_positive_read_authorized(%s,%s,%s)",
                    args,
                )
                assert read["source_document_id"] == cl["source_document_id"]
                assert bytes(read["source_sha256"]) == bytes(cl["expected_sha256"])
                assert read["source_size_bytes"] == cl["expected_size_bytes"]
                deny(
                    roles["runtime"],
                    "SELECT * FROM m46.pdf_positive_read_authorized(%s,%s,%s)",
                    args,
                    "42501",
                )
            st, ft, bf, af = times(start)
            age = (st - int(sig_date.timestamp() * 1000)) // 1000
            att = {
                "engine": engine,
                "db_version": version,
                "db_date": date,
                "fingerprint": fingerprint,
                "age_seconds": age,
                "ready": True,
            }
            return with_digest(
                {
                    "schema": "m46-pdf-positive-raw-observation-v1",
                    "authority": "NONE",
                    "profile": "PDF-TEXT-1",
                    "policy": "spec-processing-v1",
                    "fixture_id": cl["fixture_id"],
                    "job_id": cl["job_id"],
                    "job_version": cl["job_version"],
                    "inquiry_id": cl["inquiry_id"],
                    "document_id": cl["source_document_id"],
                    "lease_hash": token.hex(),
                    "lease_expires_ms": int(cl["lease_expires_at"].timestamp() * 1000),
                    "source_sha256": bytes(cl["expected_sha256"]).hex(),
                    "source_size": cl["expected_size_bytes"],
                    "corpus_generation": cl["corpus_generation"],
                    "health_epoch": cl["health_epoch"],
                    "complete_trailer": True,
                    "raw_reply": "NO_DETECTION",
                    "started_ms": st,
                    "finished_ms": ft,
                    "duration_ms": ft - st,
                    "scanner_instance": cl["scanner_instance"],
                    "probe_before_ms": bf,
                    "probe_after_ms": af,
                    "start": att,
                    "end": att,
                }
            )

        def arti_ver(m):
            start = ms()
            st, ft, bf, af = times(start)
            members = q(
                owner,
                "SELECT object_id,page,raw_offset,raw_size,encode(raw_sha,'hex') as raw_sha256,decoded_size,encode(decoded_sha,'hex') as decoded_sha256,'NO_DETECTION'::text AS scanner_reply FROM m46.pdf_positive_expected_stream WHERE fixture_id=%s ORDER BY ordinal",
                (m["fixture_id"],),
            )
            manifest = {
                "profile": "PDF-TEXT-1",
                "original_size": m["source_size"],
                "original_sha256": m["source_sha256"],
                "original_reply": "NO_DETECTION",
                "pages": val(
                    owner,
                    "SELECT pages FROM m46.pdf_positive_corpus WHERE fixture_id=%s",
                    (m["fixture_id"],),
                ),
                "streams": members,
            }
            return with_digest(
                {
                    "schema": "m46-pdf-positive-observation-candidate-v1",
                    "authority": "NONE",
                    "requires_db_reread": True,
                    "lease_snapshot": m,
                    "observed_environment": "ISOLATED_SIDECAR",
                    "manifest": manifest,
                    "manifest_sha256": digest(canon(manifest)),
                    "scanner": {
                        "instance": m["scanner_instance"],
                        "engine": engine,
                        "db_version": version,
                        "db_date": date,
                        "fingerprint": fingerprint,
                        "probe_before_ms": bf,
                        "probe_after_ms": af,
                    },
                    "started_ms": st,
                    "finished_ms": ft,
                }
            )

        start_sql = "SELECT m46.pdf_start_extraction(%s,%s,%s,%s,%s,%s,%s)"
        step_sql = "SELECT * FROM m46.pdf_step_extraction(%s,%s,%s,%s)"
        store_sql = "SELECT m46.pdf_store_extraction(%s,%s,%s,%s::jsonb)"
        read_sql = "SELECT m46.pdf_read_extractions(%s,%s,%s,%s,%s,%s,%s,%s,%s)"

        def version_of(inquiry):
            return val(
                owner, "SELECT version FROM public.inquiry WHERE id=%s", (inquiry,)
            )

        def begin(
            inquiry, document, key=None, session_id=session, actor=staff, expected=None
        ):
            return val(
                runtime,
                start_sql,
                (
                    actor,
                    session_id,
                    1,
                    inquiry,
                    document,
                    key or uid(),
                    version_of(inquiry) if expected is None else expected,
                ),
            )

        def summarize(
            inquiry,
            run,
            kind="DETAIL",
            after=None,
            take=50,
            actor=staff,
            session_id=session,
        ):
            return val(
                runtime,
                read_sql,
                (
                    actor,
                    session_id,
                    1,
                    inquiry,
                    run,
                    kind,
                    after if kind == "LIST" else None,
                    after if kind == "ROWS" else None,
                    take,
                ),
            )

        def positive(f):
            inquiry, document, job = seed(f)
            cl, token = claim(document)
            m = snap(document)
            rr = arti_raw(cl, token)
            vv = arti_ver(m)
            assert (
                val(
                    raw, "SELECT m46.pdf_positive_record_raw(%s)", (canon(rr).decode(),)
                )
                is True
            )
            assert (
                val(
                    ver,
                    "SELECT m46.pdf_positive_record_verifier(%s)",
                    (canon(vv).decode(),),
                )
                is True
            )
            time.sleep(0.017)
            assert beat()["accepted"]
            receipt = val(
                raw,
                "SELECT m46.pdf_positive_close(%s,%s,%s,%s)",
                (job, cl["job_version"], token, uid()),
            )
            assert receipt["authority"] == "SEALED_PDF_SCAN_ONLY"
            assert (
                val(
                    owner,
                    "SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id=%s",
                    (document,),
                )
                == 1
            )
            return inquiry, document, job, receipt

        def projection(f):
            rows = []
            pages = f["pages"]
            width = f["streams"] // pages
            for pg in range(1, pages + 1):
                for stream in range(width):
                    for data in (False, True):
                        line = stream * 2 + int(data) + 1
                        sku = f"MX{pg + 16}-{stream}"
                        qty = f"{pg + stream}.125"
                        literal = (
                            f"{sku} | {qty} | pcs" if data else "SKU | QUANTITY | UNIT"
                        )
                        rows.append(
                            {
                                "ordinal": len(rows) + 1,
                                "coordinate": {
                                    "row_start": line,
                                    "row_end": line,
                                    "sheet": None,
                                    "page": pg,
                                },
                                "row_kind": "DATA" if data else "HEADER",
                                "hierarchy": [],
                                "original_text": literal,
                                "original_cells": [
                                    {
                                        "column": i,
                                        "coordinate": f"P{pg}:L{line}:C{i}",
                                        "value": v,
                                        "kind": "TEXT",
                                    }
                                    for i, v in enumerate(literal.split("|"), 1)
                                ],
                                "parsed_fields": {
                                    "name": None,
                                    "sku": sku if data else None,
                                    "unit": "pcs" if data else None,
                                    "quantity_decimal": qty if data else None,
                                    "notes": None,
                                },
                                "mapping_confidence": "EXPLICIT_COLUMNS"
                                if data
                                else "NOT_DATA",
                                "warnings": [],
                            }
                        )
            result = {
                "contract_version": "R1-011-synthetic-candidates-draft.1",
                "parser_version": "specification-extraction/0.1.0",
                "original": {
                    "sha256": bytes(f["sha"]).hex(),
                    "size_bytes": f["size_bytes"],
                    "format": "PDF",
                },
                "status": "NEEDS_MANUAL_REVIEW" if width == 2 else "CANDIDATES_ONLY",
                "candidates": rows,
                "warnings": ["PDF_OVERLAPPING_STREAMS"] if width == 2 else [],
                "csv_encoding": None,
                "csv_delimiter": None,
                "decimal_separator": ".",
                "sheet_names": [],
                "page_count": pages,
            }
            assert (len(canon(result)), digest(canon(result))) == (
                (
                    33777,
                    "e588d8b1161d3abed331a536234f6ce2a3294acbb37f5c74a7b69b2272b406eb",
                )
                if width == 2
                else (
                    2454,
                    "5cee58d06a8bb7fa9e26936ee08d40d75389ba7a6dcb5ff401e5f01a762008d2",
                )
            )
            return result

        def step(gid, token, op, request=None):
            return one(proc, step_sql, (gid, token, op, request or uid()))

        def state_of(gid):
            return val(
                owner, "SELECT state FROM m46.processing_grant WHERE id=%s", (gid,)
            )

        def settle(gid, token, body):
            args = (gid, token, uid(), canon(body).decode())
            proc.autocommit = False
            try:
                assert val(proc, store_sql, args)
                assert step(gid, token, "FINISH")["ok"]
                proc.commit()
            except BaseException:
                proc.rollback()
                raise
            finally:
                proc.autocommit = True

        def complete(f):
            iq, doc, job, receipt = positive(f)
            # Natural short staff/grant TTL makes the retained-proof test fast
            # without changing a trusted clock, lease, or completed grant.
            extractor_session = make_session(staff, 30)
            assert beat()["accepted"]
            info = begin(iq, doc, session_id=extractor_session)
            assert info["created"] and info["grantId"]
            rid, gid = info["runId"], info["grantId"]
            token = secrets.token_bytes(32)
            assert step(gid, token, "CLAIM")["ok"]
            opened = step(gid, token, "OPEN")
            assert (
                opened["ok"]
                and opened["profile"] == "PDF-TEXT-1"
                and opened["mime"] == "application/pdf"
            )
            assert (
                bytes(opened["sha"]) == bytes(f["sha"])
                and opened["size_bytes"] == f["size_bytes"]
            )
            assert step(gid, token, "DISPATCH")["ok"]
            assert beat()["accepted"]
            settle(gid, token, projection(f))
            assert state_of(gid) == "COMPLETE"
            summary = summarize(iq, rid)["data"]
            assert (
                summary["profile"] == "PDF-TEXT-1"
                and summary["candidateCount"] == 2 * f["streams"]
            )
            assert (
                summary["scanReceiptSha256"] == receipt["receipt_sha256"]
                and summary["manifestSha256"] == receipt["manifest_sha256"]
            )
            assert summary["state"] == (
                "NEEDS_MANUAL_REVIEW" if f["pages"] == 16 else "COMPLETE"
            )
            assert summary["result"]["warnings"] == (
                ["PDF_OVERLAPPING_STREAMS"] if f["pages"] == 16 else []
            )
            vv = val(
                owner, "SELECT job_version FROM m46.extraction_run WHERE id=%s", (rid,)
            )
            return {
                "iq": iq,
                "doc": doc,
                "job": job,
                "version": vv,
                "rid": rid,
                "gid": gid,
                "session": extractor_session,
                "fixture": f["fixture_id"],
                "summary": summary,
                "rows": 2 * f["streams"],
            }

        small = complete(fixture)
        maximum = complete(large)
        if workflow_only is not None:
            # The explicitly opted-in workflow proof consumes only the same
            # synthetic seed via these bounded role connections/helpers. It
            # must report its own distinct marker; this path never reports the
            # retained-contract marker or actual scanner/human evidence.
            workflow_only(
                {
                    "owner": owner,
                    "runtime": runtime,
                    "mon": mon,
                    "small": small,
                    "maximum": maximum,
                    "fixture": fixture,
                    "large": large,
                    "staff": staff,
                    "session": session,
                    "q": q,
                    "one": one,
                    "val": val,
                    "deny": deny,
                    "canon": canon,
                    "digest": digest,
                    "uid": uid,
                    "version_of": version_of,
                    "projection": projection,
                    "begin": begin,
                }
            )
            return
        retained_args = lambda x: (x["rid"], x["iq"])
        source_args = lambda x: (x["doc"], x["iq"], x["job"], x["version"])
        retained_sql = "SELECT m46.pdf_retained_extraction_ok(%s,%s)"
        source_sql = "SELECT EXISTS(SELECT 1 FROM m46.pdf_retained_source(%s,%s,%s,%s))"
        material_sql = "SELECT m46.pdf_retained_extraction_material(%s,%s)"

        def retained(x):
            return val(owner, retained_sql, retained_args(x))

        def src(x):
            return val(owner, source_sql, source_args(x))

        def both(x, allowed=True):
            assert retained(x) is allowed
            assert src(x) is allowed

        for x in (small, maximum):
            both(x)
            internal_meta = one(
                owner,
                "SELECT * FROM m46.pdf_retained_source(%s,%s,%s,%s)",
                source_args(x),
            )
            assert not (
                {
                    "storage_key",
                    "source_key",
                    "source_storage_key",
                    "lease_token",
                    "raw_bytes",
                    "original_bytes",
                    "observation",
                    "candidate",
                    "receipt",
                }
                & set(internal_meta)
            )
            retained_material = val(owner, material_sql, retained_args(x))
            assert set(retained_material) == {
                "scanReceiptSha256",
                "manifestSha256",
                "origins",
            }
            assert (
                retained_material["scanReceiptSha256"]
                == x["summary"]["scanReceiptSha256"]
            )
            assert retained_material["manifestSha256"] == x["summary"]["manifestSha256"]
            assert len(retained_material["origins"]) == x["rows"]
            assert all(
                set(o)
                == {
                    "ordinal",
                    "page",
                    "rowStart",
                    "rowEnd",
                    "streamOrdinal",
                    "objectId",
                    "rawOffset",
                    "rawSize",
                    "rawSha256",
                    "decodedSize",
                    "decodedSha256",
                }
                for o in retained_material["origins"]
            )
            assert (
                val(
                    owner,
                    "SELECT count(*) FROM m46.pdf_extraction_row_origin WHERE run_id=%s",
                    (x["rid"],),
                )
                == x["rows"]
            )
        # Real login denials on both actual completed fixture identifiers.
        for c in roles.values():
            deny(c, retained_sql, retained_args(small), "42501")
            deny(c, source_sql, source_args(small), "42501")
            deny(c, material_sql, retained_args(small), "42501")
        assert val(owner, retained_sql, (small["rid"], maximum["iq"])) is False
        assert val(owner, retained_sql, (uid(), small["iq"])) is False
        assert (
            val(
                owner,
                source_sql,
                (small["doc"], small["iq"], maximum["job"], small["version"]),
            )
            is False
        )
        assert (
            val(
                owner,
                source_sql,
                (small["doc"], small["iq"], small["job"], small["version"] + 1),
            )
            is False
        )
        print(
            "ACTUAL PG: both completed exact retained source/extraction proofs; cross-inquiry/job/version and direct principals denied",
            flush=True,
        )

        def historical(x):
            assert (
                summarize(x["iq"], x["rid"], actor=reader, session_id=reader_session)[
                    "data"
                ]
                == x["summary"]
            )
            assert summarize(
                x["iq"], x["rid"], actor=outsider, session_id=outsider_session
            ) == {"error": "NOT_FOUND"}

        def no_new_processing(x):
            assert begin(x["iq"], x["doc"]) == {"error": "NOT_FOUND"}
            assert (
                val(
                    owner,
                    "SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id=%s",
                    (x["doc"],),
                )
                == 0
            )

        # Observe natural scanner heartbeat expiry before stopping it; actual DB
        # clock and current qualification must disagree with retained history.
        left = val(
            owner,
            "SELECT greatest(0,(probe_after_ms+5001)/1000.0-extract(epoch from clock_timestamp())) FROM m46.pdf_positive_health WHERE singleton",
        )
        assert 0 <= float(left) <= 6
        time.sleep(float(left) + 0.05)
        for x in (small, maximum):
            no_new_processing(x)
            both(x)
            historical(x)
        stopped = one(
            mon,
            "SELECT * FROM m46.pdf_positive_note_health(false,NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
        )
        assert stopped["accepted"] is False
        for x in (small, maximum):
            no_new_processing(x)
            both(x)
        old_epoch = val(
            owner,
            "SELECT health_epoch FROM m46.pdf_extraction_binding WHERE run_id=%s",
            (small["rid"],),
        )
        changed = beat("12345678-1234-1234-1234-123456789adc:7:9")
        assert changed["accepted"] and changed["health_epoch"] > old_epoch
        for x in (small, maximum):
            no_new_processing(x)
            both(x)
            historical(x)
        print(
            "ACTUAL PG: natural scanner stale, explicit stop and same-signature instance/epoch rotation deny new processing but preserve retained provenance",
            flush=True,
        )

        # Wait the short actual extractor/grant TTL (max 30s from setup), not
        # an altered clock or invalid transition of a completed grant.
        seconds = val(
            owner,
            "SELECT greatest(0,extract(epoch from (max(expires_at)-clock_timestamp()))) FROM m46.processing_grant WHERE id IN (%s,%s)",
            (small["gid"], maximum["gid"]),
        )
        assert 0 <= float(seconds) <= 31
        time.sleep(float(seconds) + 0.05)
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.processing_grant WHERE id IN (%s,%s) AND state='COMPLETE' AND expires_at<=clock_timestamp()",
                (small["gid"], maximum["gid"]),
            )
            == 2
        )
        for x in (small, maximum):
            # Prove exact persisted ordering at settlement, not current TTL.
            assert val(
                owner,
                "SELECT q.closed_at<=r.created_at AND r.created_at<=z.stored_at AND z.stored_at<g.expires_at FROM m46.extraction_run r JOIN m46.extraction_result z ON z.run_id=r.id JOIN m46.processing_grant g ON g.id=r.grant_id JOIN m46.pdf_positive_receipt q ON q.job_id=r.job_id AND q.job_version=r.job_version WHERE r.id=%s",
                (x["rid"],),
            )
            q(
                owner,
                "UPDATE public.staff_session SET revoked_at=clock_timestamp(),revocation_reason='ADMIN_REVOKE' WHERE id=%s",
                (x["session"],),
            )
            assert summarize(x["iq"], x["rid"], session_id=x["session"]) == {
                "error": "NOT_FOUND"
            }
            both(x)
            historical(x)
            no_new_processing(x)
        print(
            "ACTUAL PG: natural completed grant expiry and explicit original session revocation do not affect retained proof; different scoped staff reads preserved",
            flush=True,
        )

        # A precise digest of all owned persisted identities. Never print raw
        # data or secrets. Every rollback-only corruption must restore this
        # exact hash plus the targeted immutable trigger's enabled state.
        def snapshot_hash(x):
            return val(
                owner,
                """SELECT encode(sha256(convert_to(jsonb_build_array(
                (SELECT to_jsonb(j) FROM public.inquiry_source_document_scan_job j WHERE j.id=%s),
                (SELECT to_jsonb(s) FROM public.inquiry_source_document s WHERE s.id=%s),
                (SELECT to_jsonb(i) FROM public.inquiry_upload_intent i JOIN public.inquiry_source_document s ON s.upload_intent_id=i.id WHERE s.id=%s),
                (SELECT to_jsonb(g) FROM m46.processing_grant g WHERE g.id=%s),
                (SELECT to_jsonb(r) FROM m46.extraction_run r WHERE r.id=%s),
                (SELECT to_jsonb(b) FROM m46.pdf_extraction_binding b WHERE b.run_id=%s),
                (SELECT to_jsonb(z) FROM m46.extraction_result z WHERE z.run_id=%s),
                (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.ordinal) FROM m46.extraction_candidate c WHERE c.run_id=%s),
                (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.ordinal) FROM m46.pdf_extraction_row_origin o WHERE o.run_id=%s),
                (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM m46.access_event e WHERE e.grant_id=%s AND e.operation IN ('ISSUE','FINISH')),
                (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM m46.extraction_access_event e WHERE e.run_id=%s AND e.operation='START'),
                (SELECT to_jsonb(b) FROM m46.pdf_positive_claim_binding b WHERE b.job_id=%s AND b.job_version=%s),
                (SELECT to_jsonb(a) FROM m46.pdf_positive_stream_access a WHERE a.job_id=%s AND a.job_version=%s),
                (SELECT to_jsonb(ch) FROM m46.pdf_positive_challenge ch WHERE ch.job_id=%s AND ch.job_version=%s),
                (SELECT to_jsonb(r) FROM m46.pdf_positive_raw_evidence r WHERE r.job_id=%s AND r.job_version=%s),
                (SELECT to_jsonb(v) FROM m46.pdf_positive_verifier_evidence v WHERE v.job_id=%s AND v.job_version=%s),
                (SELECT to_jsonb(q) FROM m46.pdf_positive_receipt q WHERE q.job_id=%s AND q.job_version=%s),
                (SELECT to_jsonb(c) FROM m46.pdf_positive_corpus c WHERE c.fixture_id=%s),
                (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.ordinal) FROM m46.pdf_positive_expected_stream e WHERE e.fixture_id=%s)
                )::text,'UTF8')),'hex')""",
                (
                    x["job"],
                    x["doc"],
                    x["doc"],
                    x["gid"],
                    x["rid"],
                    x["rid"],
                    x["rid"],
                    x["rid"],
                    x["rid"],
                    x["gid"],
                    x["rid"],
                    *([x["job"], x["version"]] * 6),
                    x["fixture"],
                    x["fixture"],
                ),
            )

        immutable_tables = {
            "pdf_positive_stream_access": "job_id",
            "pdf_positive_challenge": "job_id",
            "pdf_positive_raw_evidence": "job_id",
            "pdf_positive_verifier_evidence": "job_id",
            "pdf_positive_receipt": "job_id",
            "pdf_extraction_binding": "run_id",
            "pdf_extraction_row_origin": "run_id",
            "extraction_run": "id",
            "extraction_result": "run_id",
            "extraction_candidate": "run_id",
        }

        # Exact closed DDL list. The FROZEN terminal source guard is tested
        # before a rollback-only corruption; no persistent relaxation.
        triggers = {
            name: ("m46." + name, name + "_immutable") for name in immutable_tables
        }
        triggers["access_event"] = ("m46.access_event", "m46_audit_immutable")
        triggers["extraction_access_event"] = (
            "m46.extraction_access_event",
            "extraction_access_event_immutable",
        )
        triggers["source_terminal"] = (
            "public.inquiry_source_document",
            "inquiry_source_document_scan_state_guard",
        )

        def trigger_enabled(name):
            assert name in triggers
            return val(
                owner,
                "SELECT t.tgenabled FROM pg_trigger t WHERE t.tgrelid=%s::regclass AND t.tgname=%s AND NOT t.tgisinternal",
                triggers[name],
            )

        for tbl, col in immutable_tables.items():
            ident = small["job"] if col == "job_id" else small["rid"]
            assert trigger_enabled(tbl) == "O"
            deny(
                owner,
                f"UPDATE m46.{tbl} SET {col}={col} WHERE {col}=%s",
                (ident,),
                "55000",
            )
            # Direct app roles also lack DML even on their own historical facts.
            deny(
                runtime,
                f"UPDATE m46.{tbl} SET {col}={col} WHERE {col}=%s",
                (ident,),
                "42501",
            )
            deny(
                proc,
                f"UPDATE m46.{tbl} SET {col}={col} WHERE {col}=%s",
                (ident,),
                "42501",
            )
        for table, column, ident in (
            ("access_event", "grant_id", small["gid"]),
            ("extraction_access_event", "run_id", small["rid"]),
        ):
            assert trigger_enabled(table) == "O"
            for c, code in ((owner, "55000"), (runtime, "42501"), (proc, "42501")):
                deny(
                    c,
                    f"UPDATE m46.{table} SET {column}={column} WHERE {column}=%s",
                    (ident,),
                    code,
                )
        print(
            "ACTUAL PG: owner immutable DML triggers and direct runtime/processor DML denial intact",
            flush=True,
        )

        def proof_denied(sql, args, allow_refusal):
            # A corrupt canonical shape may use sanitized 42501. Savepoint
            # proves the mutating test transaction itself was not the failure,
            # then permits independently exercising the other retained gate.
            q(owner, "SAVEPOINT proof_check")
            try:
                assert val(owner, sql, args) is False
            except psycopg2.Error as exc:
                q(owner, "ROLLBACK TO SAVEPOINT proof_check")
                assert allow_refusal and exc.pgcode == "42501"
            finally:
                q(owner, "RELEASE SAVEPOINT proof_check")

        def tamper(x, label, changes, disabled=(), source_bad=False, corrupt=False):
            print("ACTUAL PG: begin rollback-only drift control:", label, flush=True)
            baseline = snapshot_hash(x)
            owner.autocommit = False
            try:
                for name in disabled:
                    assert trigger_enabled(name) == "O"
                    # Only the named immutable UPDATE/DELETE trigger, only in
                    # this fresh control DB transaction; never disable FK or
                    # deferred integrity checks, never commit this DDL/DML.
                    table, trigger = triggers[name]
                    q(owner, f"ALTER TABLE {table} DISABLE TRIGGER {trigger}")
                    assert trigger_enabled(name) == "D"
                for stmt, args, wanted in changes:
                    rows = q(owner, stmt, args)
                    assert len(rows) == wanted, (label, "mutation did not apply")
                proof_denied(retained_sql, retained_args(x), corrupt)
                if source_bad:
                    proof_denied(source_sql, source_args(x), corrupt)
                else:
                    assert src(x)
            finally:
                owner.rollback()
                owner.autocommit = True
            assert snapshot_hash(x) == baseline, (
                label,
                "rollback changed persisted identity",
            )
            for name in disabled:
                assert trigger_enabled(name) == "O"
            both(x)
            print(
                "ACTUAL PG: rollback-only drift refused and exact restoration:",
                label,
                flush=True,
            )

        j = small["job"]
        v = small["version"]
        r = small["rid"]
        g = small["gid"]
        d = small["doc"]
        # FROZEN terminal guard denies even owner CLEAN -> SCAN_ERROR directly.
        # Only the following fresh controlled rollback transaction simulates
        # corruption to prove independent retained qualification fails closed.
        deny(
            owner,
            "UPDATE public.inquiry_source_document SET safety_state='SCAN_ERROR' WHERE id=%s",
            (d,),
            "55000",
        )
        assert trigger_enabled("source_terminal") == "O"
        # Valid current-source mismatch must be false/empty, not a malformed
        # request error; immutable canonical corruption may be sanitized 42501.
        tamper(
            small,
            "current source safety",
            [
                (
                    "UPDATE public.inquiry_source_document SET safety_state='SCAN_ERROR' WHERE id=%s RETURNING id",
                    (d,),
                    1,
                )
            ],
            ("source_terminal",),
            source_bad=True,
        )
        tamper(
            small,
            "current job version",
            [
                (
                    "UPDATE public.inquiry_source_document_scan_job SET version=version+1 WHERE id=%s RETURNING id",
                    (j,),
                    1,
                )
            ],
            source_bad=True,
        )
        tamper(
            small,
            "current job fingerprint",
            [
                (
                    "UPDATE public.inquiry_source_document_scan_job SET finalize_fingerprint=%s WHERE id=%s RETURNING id",
                    (b"#" * 32, j),
                    1,
                )
            ],
            source_bad=True,
        )
        tamper(
            small,
            "current job source key",
            [
                (
                    "UPDATE public.inquiry_source_document_scan_job SET source_storage_key=%s WHERE id=%s RETURNING id",
                    (secrets.token_hex(32), j),
                    1,
                )
            ],
            source_bad=True,
        )
        tamper(
            small,
            "historical settlement outside grant expiry",
            [
                (
                    "UPDATE m46.processing_grant g SET expires_at=z.stored_at FROM m46.extraction_result z WHERE g.id=%s AND z.run_id=%s RETURNING g.id",
                    (g, r),
                    1,
                )
            ],
        )
        tamper(
            small,
            "missing historical FINISH audit",
            [
                (
                    "DELETE FROM m46.access_event WHERE grant_id=%s AND operation='FINISH' AND outcome='OK' RETURNING id",
                    (g,),
                    1,
                )
            ],
            ("access_event",),
        )
        tamper(
            small,
            "historical FINISH audit outside grant expiry",
            [
                (
                    "UPDATE m46.access_event e SET happened_at=g.expires_at FROM m46.processing_grant g WHERE g.id=%s AND e.grant_id=g.id AND e.operation='FINISH' AND e.outcome='OK' RETURNING e.id",
                    (g,),
                    1,
                )
            ],
            ("access_event",),
        )
        tamper(
            small,
            "historical ISSUE audit request mismatch",
            [
                (
                    "UPDATE m46.access_event SET request_id=%s WHERE grant_id=%s AND operation='ISSUE' AND outcome='OK' RETURNING id",
                    (uid(), g),
                    1,
                )
            ],
            ("access_event",),
        )
        tamper(
            small,
            "historical START audit request mismatch",
            [
                (
                    "UPDATE m46.extraction_access_event SET request_id=%s WHERE run_id=%s AND operation='START' AND outcome='OK' RETURNING id",
                    (uid(), r),
                    1,
                )
            ],
            ("extraction_access_event",),
        )
        tamper(
            small,
            "grant source key drift",
            [
                (
                    "UPDATE m46.processing_grant SET source_key=%s WHERE id=%s RETURNING id",
                    (secrets.token_hex(32), g),
                    1,
                )
            ],
        )
        tamper(
            small,
            "extraction receipt binding drift",
            [
                (
                    "UPDATE m46.pdf_extraction_binding SET receipt_sha=%s WHERE run_id=%s RETURNING run_id",
                    (b"#" * 32, r),
                    1,
                )
            ],
            ("pdf_extraction_binding",),
        )
        tamper(
            small,
            "extraction manifest binding drift",
            [
                (
                    "UPDATE m46.pdf_extraction_binding SET manifest_sha=%s WHERE run_id=%s RETURNING run_id",
                    (b"#" * 32, r),
                    1,
                )
            ],
            ("pdf_extraction_binding",),
        )
        tamper(
            small,
            "extraction corpus generation drift",
            [
                (
                    "UPDATE m46.pdf_extraction_binding SET corpus_generation=corpus_generation+1 WHERE run_id=%s RETURNING run_id",
                    (r,),
                    1,
                )
            ],
            ("pdf_extraction_binding",),
        )
        tamper(
            small,
            "positive retained receipt digest drift",
            [
                (
                    "UPDATE m46.pdf_positive_receipt SET receipt_sha=%s WHERE job_id=%s AND job_version=%s RETURNING job_id",
                    (b"#" * 32, j, v),
                    1,
                )
            ],
            ("pdf_positive_receipt",),
            source_bad=True,
            corrupt=True,
        )
        tamper(
            small,
            "positive retained manifest digest drift",
            [
                (
                    "UPDATE m46.pdf_positive_verifier_evidence SET manifest_sha=%s WHERE job_id=%s AND job_version=%s RETURNING job_id",
                    (b"#" * 32, j, v),
                    1,
                )
            ],
            ("pdf_positive_verifier_evidence",),
            source_bad=True,
            corrupt=True,
        )
        tamper(
            small,
            "positive retained manifest member drift",
            [
                (
                    "UPDATE m46.pdf_positive_verifier_evidence SET candidate=jsonb_set(candidate,'{manifest,streams,0,raw_offset}',to_jsonb((candidate->'manifest'->'streams'->0->>'raw_offset')::int+1)) WHERE job_id=%s AND job_version=%s RETURNING job_id",
                    (j, v),
                    1,
                )
            ],
            ("pdf_positive_verifier_evidence",),
            source_bad=True,
            corrupt=True,
        )
        tamper(
            small,
            "missing retained private stream authorization",
            [
                (
                    "DELETE FROM m46.pdf_positive_stream_access WHERE job_id=%s AND job_version=%s RETURNING job_id",
                    (j, v),
                    1,
                )
            ],
            ("pdf_positive_stream_access",),
            source_bad=True,
            corrupt=True,
        )
        tamper(
            small,
            "positive raw complete trailer drift",
            [
                (
                    "UPDATE m46.pdf_positive_raw_evidence SET observation=jsonb_set(observation,'{complete_trailer}','false'::jsonb) WHERE job_id=%s AND job_version=%s RETURNING job_id",
                    (j, v),
                    1,
                )
            ],
            ("pdf_positive_raw_evidence",),
            source_bad=True,
            corrupt=True,
        )
        tamper(
            small,
            "positive canonical challenge digest drift",
            [
                (
                    "UPDATE m46.pdf_positive_challenge SET snapshot_sha=%s WHERE job_id=%s AND job_version=%s RETURNING job_id",
                    (b"#" * 32, j, v),
                    1,
                )
            ],
            ("pdf_positive_challenge",),
            source_bad=True,
            corrupt=True,
        )
        tamper(
            small,
            "physical origin raw offset drift",
            [
                (
                    "UPDATE m46.pdf_extraction_row_origin SET raw_offset=raw_offset+1 WHERE run_id=%s AND ordinal=1 RETURNING ordinal",
                    (r,),
                    1,
                )
            ],
            ("pdf_extraction_row_origin",),
            corrupt=True,
        )
        tamper(
            maximum,
            "physical origin last decoded hash drift",
            [
                (
                    "UPDATE m46.pdf_extraction_row_origin SET decoded_sha=%s WHERE run_id=%s AND ordinal=64 RETURNING ordinal",
                    (b"#" * 32, maximum["rid"]),
                    1,
                )
            ],
            ("pdf_extraction_row_origin",),
            corrupt=True,
        )
        tamper(
            maximum,
            "missing final physical origin",
            [
                (
                    "DELETE FROM m46.pdf_extraction_row_origin WHERE run_id=%s AND ordinal=64 RETURNING ordinal",
                    (maximum["rid"],),
                    1,
                )
            ],
            ("pdf_extraction_row_origin",),
        )
        tamper(
            small,
            "candidate mutation with recomputed row/result digests",
            [
                (
                    "UPDATE m46.extraction_candidate SET candidate=jsonb_set(candidate,'{parsed_fields,quantity_decimal}',to_jsonb('99.125'::text)) WHERE run_id=%s AND ordinal=2 RETURNING ordinal",
                    (r,),
                    1,
                ),
                (
                    "UPDATE m46.extraction_candidate SET digest=sha256(convert_to(candidate::text,'UTF8')) WHERE run_id=%s AND ordinal=2 RETURNING ordinal",
                    (r,),
                    1,
                ),
                (
                    "UPDATE m46.extraction_result z SET digest=sha256(convert_to((z.header||jsonb_build_object('candidates',(SELECT jsonb_agg(c.candidate ORDER BY c.ordinal) FROM m46.extraction_candidate c WHERE c.run_id=z.run_id)))::text,'UTF8')) WHERE z.run_id=%s RETURNING run_id",
                    (r,),
                    1,
                ),
            ],
            ("extraction_candidate", "extraction_result"),
            corrupt=True,
        )
        print(
            "ACTUAL PG: retained source/receipt/manifest and physical projection anti-bypass controls PASS; every fault rolled back",
            flush=True,
        )

        # Deliberate durable policy revoke is a controlled test of the actual
        # generation trigger. Re-enable cannot revive a prior retained proof.
        for x, other in ((small, maximum), (maximum, small)):
            generation = val(
                owner,
                "SELECT generation FROM m46.pdf_positive_corpus WHERE fixture_id=%s",
                (x["fixture"],),
            )
            q(
                owner,
                "UPDATE m46.pdf_positive_corpus SET enabled=false WHERE fixture_id=%s",
                (x["fixture"],),
            )
            both(x, False)
            if x is small:
                both(other)
            historical(x)
            q(
                owner,
                "UPDATE m46.pdf_positive_corpus SET enabled=true WHERE fixture_id=%s",
                (x["fixture"],),
            )
            assert (
                val(
                    owner,
                    "SELECT generation FROM m46.pdf_positive_corpus WHERE fixture_id=%s",
                    (x["fixture"],),
                )
                == generation + 2
            )
            both(x, False)
            historical(x)
            no_new_processing(x)
        assert val(owner, "SELECT count(*) FROM m46.extraction_result") == 2
        assert val(owner, "SELECT count(*) FROM m46.extraction_candidate") == 68
        assert val(owner, "SELECT count(*) FROM m46.pdf_extraction_row_origin") == 68
        for name in ("match_plan", "technical_revision", "technical_event"):
            assert val(owner, "SELECT count(*) FROM m46." + name) == 0
        print(
            "ACTUAL PG: positive corpus permanent revoke/re-enable denies current retained technical proof; scoped immutable extraction history remains",
            flush=True,
        )
    finally:
        for c in roles.values():
            c.close()
        owner.close()


if __name__ == "__main__":
    try:
        main()
        # Exercise the actual normal entry path again against the now-used
        # database. The freshness gate must refuse before any new owner seed.
        # No successful retained-contract marker is emitted until this passes.
        try:
            main()
        except FreshDatabaseRequired:
            print(
                "ACTUAL PG: normal control entry refuses non-fresh DB before seed",
                flush=True,
            )
        else:
            raise AssertionError("non-fresh controlled database accepted")
        print("CONTROLLED PDF TECHNICAL DB CONTRACT ONLY PASS", flush=True)
    except Exception as failure:  # noqa: BLE001 -- no credential or source diagnostics.
        print(
            "CONTROLLED PDF TECHNICAL DB CONTRACT FAILED:",
            type(failure).__name__,
            flush=True,
        )
        raise SystemExit(1) from None
