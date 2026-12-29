"""Controlled synthetic DB contract tests in a separate disposable DB.

Does not scan an original and cannot serve as genuine scanner evidence.
Run only after fresh dedicated 01--05 + 08 + 09 setup. This matrix tests
processing and rollback, never genuine scanner observations or business approval.
"""

from __future__ import annotations

import copy
import datetime
import hashlib
import json
import os
import re
import secrets
import threading
import time
import uuid
from urllib.parse import urlsplit

import psycopg2
from psycopg2.extras import RealDictCursor


def controlled_connection(key, principal):
    if not (
        os.environ.get("NODE_ENV") == "test"
        and os.environ.get("APP_ENV") == "development"
        and os.environ.get("M46_ISOLATED_SCAN") == "v1"
        and os.environ.get("M46_PDF_POSITIVE") == "sealed-synthetic-v1"
        and os.environ.get("M46_PDF_POSITIVE_CONTRACT_TEST") == "controlled-db-only"
        and os.environ.get("M46_PDF_EXTRACTION") == "sealed-synthetic-v1"
        and not any(key.startswith("PG") for key in os.environ)
    ):
        raise RuntimeError("CONTROLLED_DB_ONLY_REQUIRED")
    url = urlsplit(os.environ[key])
    if not (
        url.scheme in ("postgresql", "postgres")
        and url.hostname in ("m46-postgres", "127.0.0.1")
        and url.username == principal
        and url.path == "/stdu_m46_isolated"
        and not url.query
        and not url.fragment
        and url.password is not None
        and re.fullmatch(r"[A-Za-z0-9_-]{32,64}", url.password)
    ):
        raise RuntimeError("CONTROLLED_DB_ONLY_REQUIRED")
    c = psycopg2.connect(
        host=url.hostname,
        port=url.port or 5432,
        dbname="stdu_m46_isolated",
        user=principal,
        password=url.password,
        connect_timeout=3,
        options="-c statement_timeout=15000 -c lock_timeout=1500 -c timezone=UTC",
        application_name="pdf_positive_controlled_contract",
    )
    c.autocommit = True
    return c


def main():
    owner = controlled_connection("M46_PDF_EXTRACT_PROOF_OWNER_URL", "postgres")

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

    # Require a fresh separate disposable DB; never mix fabricated observations
    # with the genuine externally exercised DB-bound evidence installation.
    assert val(owner, "SELECT current_database()") == "stdu_m46_isolated"
    assert val(owner, "SELECT count(*) FROM m46.pdf_positive_claim_binding") == 0
    assert (
        val(
            owner,
            "SELECT count(*) FROM public.inquiry_source_document_scan_job WHERE status IN ('PENDING','LEASED','RETRY_WAIT')",
        )
        == 0
    )
    roles = {
        "raw": controlled_connection(
            "M46_PDF_POS_RAW_DATABASE_URL", "stdu_m46_pdf_pos_scan_test"
        ),
        "ver": controlled_connection(
            "M46_PDF_POS_VERIFIER_DATABASE_URL", "stdu_m46_pdf_pos_verifier_test"
        ),
        "mon": controlled_connection(
            "M46_PDF_POS_MONITOR_DATABASE_URL", "stdu_m46_pdf_pos_monitor_test"
        ),
        "csv_worker": controlled_connection(
            "M46_WORKER_DATABASE_URL", "stdu_m46_scan_test"
        ),
        "csv_ver": controlled_connection(
            "M46_VERIFIER_DATABASE_URL", "stdu_m46_verifier_test"
        ),
        "processor": controlled_connection(
            "M46_PROCESSOR_DATABASE_URL", "stdu_m46_processor_test"
        ),
        "runtime": controlled_connection("STAFF_DATABASE_URL", "stdu_runtime"),
        "pdf_proc": controlled_connection(
            "M46_PDF_PROCESSOR_DATABASE_URL", "stdu_m46_pdf_processor_test"
        ),
    }
    raw, ver, mon = roles["raw"], roles["ver"], roles["mon"]
    try:
        a = one(
            raw,
            "SELECT pg_has_role(session_user,'stdu_scan_worker','MEMBER') AS member, pg_has_role(session_user,'stdu_scan_worker','USAGE') AS usage, pg_has_role(session_user,'stdu_scan_worker','SET') AS can_set",
        )
        assert a == {"member": False, "usage": False, "can_set": False}, a
        for fn in [
            "public.inquiry_scan_claim(bytea,uuid)",
            "public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)",
            "m46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)",
            "m46.note_scanner_readiness(boolean,text,text,timestamptz,bytea)",
            "public.inquiry_scan_read_authorized(uuid,integer,bytea)",
        ]:
            assert not val(
                raw, "select has_function_privilege(session_user,%s,'EXECUTE')", (fn,)
            ), fn
        deny(raw, "SET ROLE stdu_scan_worker")
        for who, c in roles.items():
            for table in (
                "pdf_positive_claim_binding",
                "pdf_positive_stream_access",
                "pdf_positive_qualified_source",
                "pdf_positive_challenge",
                "pdf_positive_raw_evidence",
                "pdf_positive_verifier_evidence",
                "pdf_positive_receipt",
                "pdf_positive_health",
                "pdf_positive_corpus",
                "pdf_positive_expected_stream",
            ):
                assert not val(
                    c,
                    "SELECT has_table_privilege(session_user,%s,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')",
                    ("m46." + table,),
                ), (who, table)
        print(
            "ACTUAL ACL: MEMBER/USAGE/SET/old EXECUTE false; no direct positive table privileges",
            flush=True,
        )
        fns = {
            "raw": [
                "m46.pdf_positive_claim(uuid,bytea,uuid)",
                "m46.pdf_positive_record_raw(text)",
                "m46.pdf_positive_close(uuid,integer,bytea,uuid)",
            ],
            "ver": [
                "m46.pdf_positive_snapshot(uuid)",
                "m46.pdf_positive_record_verifier(text)",
            ],
            "runtime": ["m46.pdf_positive_read_authorized(uuid,integer,bytea)"],
            "mon": [
                "m46.pdf_positive_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint)"
            ],
        }
        for who, c in roles.items():
            for group, fs in fns.items():
                for f in fs:
                    assert val(
                        c,
                        "select has_function_privilege(session_user,%s,'EXECUTE')",
                        (f,),
                    ) == (who == group), (who, group, f)
        print("ACTUAL ACL: disjoint function capability matrix PASS", flush=True)
        # Controlled SQL-only monitor facts; not actual scanner evidence.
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

        heartbeat = beat()
        assert heartbeat["accepted"], heartbeat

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
        staff = uid()
        role = uid()
        session = uid()
        mail = f"{staff}@example.invalid"
        q(
            owner,
            "insert into staff_user(id,email,email_normalized,display_name,password_hash,state) values (%s,%s,%s,'Isolated engineer','$argon2id$synthetic-only','ACTIVE')",
            (staff, mail, mail),
        )
        q(
            owner,
            "insert into role(id,code,name,state) values(%s,%s,'Test engineer','ACTIVE')",
            (role, "m46-" + role),
        )
        q(
            owner,
            "insert into user_role(staff_user_id,role_id) values(%s,%s)",
            (staff, role),
        )
        q(
            owner,
            "insert into role_permission(role_id,permission_id) select %s,id from permission where code in ('specifications.process','specifications.read','specifications.review','inquiries.documents.read','inquiries.read_assigned')",
            (role,),
        )
        q(
            owner,
            "insert into staff_session(id,staff_user_id,token_hash,auth_version,absolute_expires_at,last_seen_at) values(%s,%s,%s,1,clock_timestamp()+interval '1 hour',clock_timestamp())",
            (session, staff, secrets.token_bytes(32)),
        )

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

        runtime, proc = roles["runtime"], roles["pdf_proc"]
        start_sql = "SELECT m46.pdf_start_extraction(%s,%s,%s,%s,%s,%s,%s)"
        step_sql = "SELECT * FROM m46.pdf_step_extraction(%s,%s,%s,%s)"
        store_sql = "SELECT m46.pdf_store_extraction(%s,%s,%s,%s::jsonb)"
        read_sql = "SELECT m46.pdf_read_extractions(%s,%s,%s,%s,%s,%s,%s,%s,%s)"
        cancel_sql = "SELECT m46.pdf_cancel_extraction(%s,%s,%s,%s,%s,%s)"
        for who, c in roles.items():
            for signature, expected_role in [
                (
                    "m46.pdf_start_extraction(uuid,uuid,integer,uuid,uuid,uuid,integer)",
                    "runtime",
                ),
                (
                    "m46.pdf_read_extractions(uuid,uuid,integer,uuid,uuid,text,uuid,integer,integer)",
                    "runtime",
                ),
                (
                    "m46.pdf_cancel_extraction(uuid,uuid,integer,uuid,uuid,uuid)",
                    "runtime",
                ),
                ("m46.pdf_step_extraction(uuid,bytea,text,uuid)", "pdf_proc"),
                ("m46.pdf_store_extraction(uuid,bytea,uuid,jsonb)", "pdf_proc"),
                ("m46.pdf_extraction_lock_source(uuid,uuid)", None),
            ]:
                assert val(
                    c,
                    "SELECT has_function_privilege(session_user,%s,'EXECUTE')",
                    (signature,),
                ) == (who == expected_role), (who, signature)
            for tbl in [
                "pdf_extraction_binding",
                "pdf_extraction_row_origin",
                "processing_grant",
                "extraction_run",
                "extraction_result",
                "extraction_candidate",
            ]:
                assert not val(
                    c,
                    "SELECT has_table_privilege(session_user,%s,'INSERT,UPDATE,DELETE,TRUNCATE')",
                    ("m46." + tbl,),
                ), (who, tbl)
        assert not val(
            proc,
            "SELECT has_function_privilege(session_user,'m46.step_extraction(uuid,bytea,text,uuid)','EXECUTE')",
        )
        assert not val(
            proc,
            "SELECT has_function_privilege(session_user,'m46.pdf_positive_claim(uuid,bytea,uuid)','EXECUTE')",
        )
        assert not val(
            proc,
            "SELECT has_table_privilege(session_user,'m46.pdf_extraction_binding','SELECT')",
        )
        deny(proc, "SET ROLE stdu_m46_pdf_processor")
        print(
            "ACTUAL ACL: separate PDF processor role and disjoint runtime functions PASS",
            flush=True,
        )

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

        def zero(run):
            assert one(
                owner,
                "SELECT (SELECT count(*) FROM m46.extraction_result WHERE run_id=%s) AS results,(SELECT count(*) FROM m46.extraction_candidate WHERE run_id=%s) AS candidates,(SELECT count(*) FROM m46.pdf_extraction_row_origin WHERE run_id=%s) AS origins",
                (run, run, run),
            ) == {"results": 0, "candidates": 0, "origins": 0}

        def claimed(info, token, transitive=False):
            gid = info["grantId"]
            if transitive:
                q(
                    owner,
                    "GRANT stdu_scan_operator TO stdu_m46_pdf_processor WITH INHERIT FALSE, SET FALSE",
                )
                try:
                    assert val(
                        proc,
                        "SELECT pg_has_role(session_user,'stdu_scan_operator','MEMBER')",
                    )
                    assert q(proc, step_sql, (gid, token, "CLAIM", uid())) == []
                    assert state_of(gid) == "ISSUED"
                finally:
                    q(owner, "REVOKE stdu_scan_operator FROM stdu_m46_pdf_processor")
            assert step(gid, token, "CLAIM")["ok"]
            assert not step(gid, secrets.token_bytes(32), "OPEN")["ok"]
            opened = step(gid, token, "OPEN")
            assert (
                opened["ok"]
                and opened["profile"] == "PDF-TEXT-1"
                and opened["mime"] == "application/pdf"
                and opened["storage_key"]
                and opened["budget_ms"] > 0
            )
            assert not step(gid, token, "OPEN")["ok"]
            assert step(gid, token, "DISPATCH")["ok"]
            checked = step(gid, token, "CHECK")
            assert (
                checked["ok"]
                and checked["storage_key"] is None
                and checked["sha"] is None
                and checked["profile"] is None
            )
            assert not step(gid, token, "FINISH")["ok"]
            return gid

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

        # Exact prior CSV path is still usable in the 09 installation. These
        # old attestation facts are CONTROLLED ONLY, never genuine scanner evidence.
        cf = one(
            owner,
            "SELECT sha,size_bytes FROM m46.fixture_corpus WHERE profile='CSV-ASCII-1' AND enabled ORDER BY size_bytes LIMIT 1",
        )
        ci, cd, ct = uid(), uid(), uid()
        csha = bytes(cf["sha"])
        csize = cf["size_bytes"]
        cw = roles["csv_worker"]
        cv = roles["csv_ver"]
        cp = roles["processor"]
        q(
            owner,
            "INSERT INTO inquiry(id,public_reference,kind,status,contact_snapshot,kind_details,upload_profile_code,assigned_engineer_user_id) VALUES(%s,%s,'EQUIPMENT','TRIAGE','{}','{}','MVP_SAFE',%s)",
            (ci, secrets.token_hex(16), staff),
        )
        q(
            owner,
            "INSERT INTO inquiry_upload_intent(id,inquiry_id,state,safe_filename,declared_mime_type,declared_size_bytes,expected_sha256,expires_at) VALUES(%s,%s,'CONSUMED','synthetic.csv','text/csv',%s,%s,clock_timestamp()+interval '5 minutes')",
            (ct, ci, csize, csha),
        )
        q(
            owner,
            "INSERT INTO inquiry_source_document(id,inquiry_id,upload_intent_id,uploader_kind,upload_channel,storage_key,sha256,size_bytes,detected_mime_type,original_filename,uploaded_at) VALUES(%s,%s,%s,'ANONYMOUS','PUBLIC_WEB',%s,%s,%s,'text/csv','synthetic.csv',clock_timestamp())",
            (cd, ci, ct, secrets.token_hex(32), csha, csize),
        )
        assert val(
            runtime,
            "SELECT m46.start_extraction_command(%s,%s,1,%s,%s,%s,%s)",
            (staff, session, ci, cd, uid(), version_of(ci)),
        ) == {"error": "NOT_FOUND"}
        ctoken = secrets.token_bytes(32)
        cj = one(cw, "SELECT * FROM public.inquiry_scan_claim(%s,%s)", (ctoken, uid()))
        assert cj["source_document_id"] == cd
        cjargs = (cj["job_id"], cj["job_version"])
        assert val(
            cv,
            "SELECT m46.record_fixture_proof(%s,%s,%s,%s,%s)",
            (*cjargs, "CSV-ASCII-1", csha, csize),
        )
        assert val(
            cw,
            "SELECT m46.pin_scan_profile(%s,%s,%s,%s,%s,%s)",
            (*cjargs, ctoken, "CSV-ASCII-1", csha, csize),
        )
        assert (
            one(
                runtime,
                "SELECT * FROM public.inquiry_scan_read_authorized(%s,%s,%s)",
                (*cjargs, ctoken),
            )["source_document_id"]
            == cd
        )
        assert val(
            cw,
            "SELECT m46.note_scanner_readiness(true,%s,%s,%s,%s)",
            (engine, version, sig_date, bytes.fromhex(fingerprint)),
        )
        age = int((datetime.datetime.now(datetime.UTC) - sig_date).total_seconds())
        signed = {
            "jobId": cjargs[0],
            "sourceDocumentId": cd,
            "completedJobVersion": cjargs[1],
            "leaseTokenHash": ctoken.hex(),
            "sourceSha256": csha.hex(),
            "sourceSizeBytes": str(csize),
            "result": "CLEAN",
            "failureCode": None,
            "engineVersion": engine,
            "signatureDatabaseVersion": version,
            "signatureDatabaseDate": date,
            "signatureSetFingerprint": fingerprint,
            "signatureAgeSeconds": age,
            "startReady": True,
            "endReady": True,
            "scanDurationMs": 1,
        }
        signed_fp = bytes.fromhex(digest(canon(signed)))
        cfinal = one(
            cw,
            "SELECT * FROM public.inquiry_scan_finalize(%s,%s,%s,'CLEAN',NULL,%s,%s,%s,%s,%s,%s,%s,true,%s,%s,%s,%s,%s,true,1,%s,%s)",
            (
                *cjargs,
                ctoken,
                csha,
                csize,
                engine,
                version,
                sig_date,
                bytes.fromhex(fingerprint),
                age,
                engine,
                version,
                sig_date,
                bytes.fromhex(fingerprint),
                age,
                signed_fp,
                uid(),
            ),
        )
        assert "COMPLETE" in cfinal.values() and "CLEAN" in cfinal.values()
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.qualified_source WHERE document_id=%s",
                (cd,),
            )
            == 1
        )
        cstart = val(
            runtime,
            "SELECT m46.start_extraction_command(%s,%s,1,%s,%s,%s,%s)",
            (staff, session, ci, cd, uid(), version_of(ci)),
        )
        assert cstart["created"]
        crun, cgid = cstart["runId"], cstart["grantId"]
        cptoken = secrets.token_bytes(32)
        assert one(
            cp,
            "SELECT * FROM m46.step_extraction(%s,%s,%s,%s)",
            (cgid, cptoken, "CLAIM", uid()),
        )["ok"]
        assert (
            one(
                cp,
                "SELECT * FROM m46.step_extraction(%s,%s,%s,%s)",
                (cgid, cptoken, "OPEN", uid()),
            )["mime"]
            == "text/csv"
        )
        assert (
            val(
                runtime,
                "SELECT m46.read_extractions(%s,%s,1,%s,NULL,'LIST',NULL,NULL,50)",
                (staff, session, ci),
            )["data"][0]["runId"]
            == crun
        )
        assert summarize(ci, crun) == {"error": "NOT_FOUND"} and begin(ci, cd) == {
            "error": "NOT_FOUND"
        }
        assert (
            val(
                runtime,
                "SELECT m46.cancel_extraction(%s,%s,1,%s,%s,%s)",
                (staff, session, ci, crun, uid()),
            )["data"]["state"]
            == "REVOKED"
        )
        print(
            "ACTUAL PG: prior scoped CSV grant, open and retained read/cancel preserved in 09 schema (controlled only)",
            flush=True,
        )

        unsupported = seed(fixture | {"sha": secrets.token_bytes(32)})
        assert begin(*unsupported[:2]) == {"error": "NOT_FOUND"}
        print(
            "ACTUAL PG: unsupported/hash mismatch refuses grant, no fake extraction",
            flush=True,
        )
        small = positive(fixture)
        expected = projection(fixture)
        iq, doc, _job, receipt = small
        key = uid()
        assert begin(iq, doc, expected=version_of(iq) + 1) == {
            "error": "VERSION_CONFLICT"
        }
        assert begin(unsupported[0], doc) == {"error": "NOT_FOUND"}
        assert beat()["accepted"]
        info = begin(iq, doc, key)
        assert info["created"] and info["grantId"]
        run, gid = info["runId"], info["grantId"]
        assert begin(iq, doc, key) == {"error": "INVALID_STATE_TRANSITION"}
        header = summarize(iq, run)["data"]
        assert (
            header["state"] == "IN_PROGRESS"
            and header["profile"] == "PDF-TEXT-1"
            and header["scanReceiptSha256"] == receipt["receipt_sha256"]
            and header["manifestSha256"] == receipt["manifest_sha256"]
        )
        assert (
            val(
                runtime,
                "SELECT m46.inspect_extraction(%s,%s,1,%s,%s)",
                (staff, session, iq, run),
            )
            is None
        )
        assert (
            val(
                runtime,
                "SELECT m46.read_extractions(%s,%s,1,%s,NULL,'LIST',NULL,NULL,50)",
                (staff, session, iq),
            )["data"]
            == []
        )
        assert val(
            runtime,
            "SELECT m46.start_extraction_command(%s,%s,1,%s,%s,%s,%s)",
            (staff, session, iq, doc, key, version_of(iq)),
        ) == {"error": "NOT_FOUND"}
        assert val(
            runtime,
            "SELECT m46.cancel_extraction(%s,%s,1,%s,%s,%s)",
            (staff, session, iq, run, uid()),
        ) == {"error": "NOT_FOUND"}
        assert (
            val(
                runtime,
                "SELECT m46.revoke(%s,%s,1,%s,%s,%s)",
                (staff, session, iq, gid, uid()),
            )
            is False
        )
        assert val(
            runtime,
            "SELECT m46.match_context(%s,%s,1,%s,%s,%s,'{}'::jsonb)",
            (staff, session, iq, run, uid()),
        ) == {"error": "NOT_FOUND"}
        assert val(
            runtime,
            "SELECT m46.read_engineering(%s,%s,1,%s,%s,'CURRENT',NULL,NULL,NULL,20,NULL,NULL)",
            (staff, session, iq, run),
        ) == {"error": "NOT_FOUND"}
        assert summarize(unsupported[0], run) == {"error": "NOT_FOUND"}
        token = secrets.token_bytes(32)
        assert (
            q(
                roles["processor"],
                "SELECT * FROM m46.step_extraction(%s,%s,%s,%s)",
                (gid, token, "CLAIM", uid()),
            )
            == []
        )
        assert (
            val(
                roles["processor"],
                "SELECT m46.store_extraction(%s,%s,%s,%s::jsonb)",
                (gid, token, uid(), canon(expected).decode()),
            )
            is False
        )
        claimed(info, token, True)
        for change in [
            "missing",
            "parsed",
            "raw",
            "page",
            "warning",
            "reordered",
            "sha",
        ]:
            bad = copy.deepcopy(expected)
            if change == "missing":
                bad["candidates"].pop()
            elif change == "parsed":
                bad["candidates"][1]["parsed_fields"]["quantity_decimal"] = "9.1"
            elif change == "raw":
                bad["candidates"][1]["original_text"] = "wrong"
            elif change == "page":
                bad["candidates"][1]["coordinate"]["page"] = 2
            elif change == "warning":
                bad["warnings"].append("PDF_OVERLAPPING_STREAMS")
            elif change == "reordered":
                bad["candidates"].reverse()
            elif change == "sha":
                bad["original"]["sha256"] = "00" * 32
            assert not val(proc, store_sql, (gid, token, uid(), canon(bad).decode())), (
                change
            )
            zero(run)
        # Store alone must never commit even valid complete candidate inventory.
        assert beat()["accepted"]
        proc.autocommit = False
        try:
            assert val(proc, store_sql, (gid, token, uid(), canon(expected).decode()))
            try:
                proc.commit()
                raise AssertionError("store without COMPLETE committed")
            except psycopg2.Error as er:
                assert er.pgcode == "23514"
                proc.rollback()
        finally:
            proc.autocommit = True
        zero(run)
        assert state_of(gid) == "DISPATCHED"
        assert beat()["accepted"]
        settle(gid, token, expected)
        done = summarize(iq, run)["data"]
        assert (
            done["state"] == "COMPLETE"
            and done["candidateCount"] == 4
            and done["result"]
            == {k: v for k, v in expected.items() if k != "candidates"}
        )
        assert summarize(iq, run, "ROWS", 0, 2)["data"] == expected["candidates"][:2]
        assert summarize(iq, run, "ROWS", 2, 2)["data"] == expected["candidates"][2:]
        assert begin(iq, doc, key) == {"runId": run, "created": False, "grantId": None}
        assert not step(gid, token, "CHECK")["ok"]
        assert not val(proc, store_sql, (gid, token, uid(), canon(expected).decode()))
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_extraction_row_origin WHERE run_id=%s",
                (run,),
            )
            == 4
        )
        print(
            "ACTUAL PG: old generic paths refused, forged projection denied, deferred paired atomic settlement and exact retained history PASS",
            flush=True,
        )
        # Distinct max sealed fixture preserves every physical stream + page-local row.
        large_f = one(
            owner,
            "SELECT * FROM m46.pdf_positive_corpus WHERE fixture_id='pdf-text-1-sixteen-pages-v1'",
        )
        liq, ldoc, _ljob, lreceipt = positive(large_f)
        large = projection(large_f)
        assert beat()["accepted"]
        lkey = uid()
        linfo = begin(liq, ldoc, lkey)
        lrun = linfo["runId"]
        ltoken = secrets.token_bytes(32)
        lgid = claimed(linfo, ltoken)
        assert beat()["accepted"]
        settle(lgid, ltoken, large)
        ldone = summarize(liq, lrun)["data"]
        assert (
            ldone["state"] == "NEEDS_MANUAL_REVIEW"
            and ldone["candidateCount"] == 64
            and ldone["result"]["warnings"] == ["PDF_OVERLAPPING_STREAMS"]
        )
        rows = []
        after = 0
        while True:
            page = summarize(liq, lrun, "ROWS", after, 20)
            rows.extend(page["data"])
            if page["nextCursor"] is None:
                break
            after = page["nextCursor"]
        assert rows == large["candidates"]
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_extraction_row_origin o JOIN m46.pdf_positive_expected_stream e ON e.fixture_id=o.fixture_id AND e.ordinal=o.stream_ordinal AND e.object_id=o.object_id AND e.page=o.page AND e.raw_offset=o.raw_offset AND e.raw_size=o.raw_size AND e.raw_sha=o.raw_sha AND e.decoded_size=o.decoded_size AND e.decoded_sha=o.decoded_sha WHERE o.run_id=%s",
                (lrun,),
            )
            == 64
        )
        assert ldone["manifestSha256"] == lreceipt["manifest_sha256"]
        print(
            "ACTUAL PG: sealed maximum 64 candidates, exact 32 stream origins and global overlap warning PASS",
            flush=True,
        )

        # Terminal cancellation and same-key replays are scoped, not restarts.
        assert beat()["accepted"]
        cancelled = begin(iq, doc)
        cancel_token = secrets.token_bytes(32)
        cancel_gid = claimed(cancelled, cancel_token)
        cancel_key = uid()
        cancel_arguments = (staff, session, 1, iq, cancelled["runId"], cancel_key)
        first = val(runtime, cancel_sql, cancel_arguments)
        assert first["data"]["state"] == "REVOKED"
        assert val(runtime, cancel_sql, cancel_arguments) == first
        assert val(runtime, cancel_sql, (*cancel_arguments[:-1], uid())) == {
            "error": "INVALID_STATE_TRANSITION"
        }
        assert not step(cancel_gid, cancel_token, "CHECK")["ok"]
        assert not val(
            proc, store_sql, (cancel_gid, cancel_token, uid(), canon(expected).decode())
        )
        zero(cancelled["runId"])
        # Actual expiry from trusted time after controlled test-only deadline shortening.
        assert beat()["accepted"]
        expired = begin(iq, doc)
        expired_gid = expired["grantId"]
        q(
            owner,
            "UPDATE m46.processing_grant SET expires_at=issued_at+interval '1 millisecond' WHERE id=%s",
            (expired_gid,),
        )
        time.sleep(0.01)
        assert not step(expired_gid, secrets.token_bytes(32), "CLAIM")["ok"]
        assert summarize(iq, expired["runId"])["data"]["state"] == "EXPIRED"
        zero(expired["runId"])
        print(
            "ACTUAL PG: scoped cancel replay and expired issued grant deny, no result or origin",
            flush=True,
        )

        # A controlled explicit transaction can hold successful STORE and FINISH
        # until monitor health actually expires. Deferred commit must roll all
        # candidates/origins/result/COMPLETE back rather than revive stale proof.
        assert beat()["accepted"]
        late = begin(iq, doc)
        late_token = secrets.token_bytes(32)
        late_gid = claimed(late, late_token)
        assert beat()["accepted"]
        proc.autocommit = False
        try:
            assert val(
                proc, store_sql, (late_gid, late_token, uid(), canon(expected).decode())
            )
            assert step(late_gid, late_token, "FINISH")["ok"]
            time.sleep(5.2)
            try:
                proc.commit()
                raise AssertionError("late deferred commit succeeded")
            except psycopg2.Error as er:
                assert er.pgcode == "42501"
                proc.rollback()
        finally:
            proc.autocommit = True
        zero(late["runId"])
        assert state_of(late_gid) == "DISPATCHED"
        assert step(late_gid, late_token, "FAIL")["ok"]
        # Monitor expiry rotates the exact 08 epoch; do not revive the old
        # receipt. Obtain a fresh controlled independent positive source.
        assert beat()["accepted"]
        assert begin(iq, doc, key) == {"error": "VERSION_CONFLICT"}
        biq, bdoc, _, _ = positive(fixture)
        blocked = begin(biq, bdoc)
        blocked_token = secrets.token_bytes(32)
        blocked_gid = claimed(blocked, blocked_token)
        assert beat()["accepted"]
        lock = controlled_connection("M46_PDF_EXTRACT_PROOF_OWNER_URL", "postgres")
        lock.autocommit = False
        q(lock, "LOCK TABLE m46.extraction_result IN SHARE MODE")
        failures = []

        def writer():
            proc.autocommit = False
            try:
                q(proc, "SET LOCAL lock_timeout='9s'")
                q(proc, "SET LOCAL statement_timeout='14s'")
                val(
                    proc,
                    store_sql,
                    (blocked_gid, blocked_token, uid(), canon(expected).decode()),
                )
                failures.append("unexpected-store")
            except psycopg2.Error as er:
                failures.append(er.pgcode)
            finally:
                proc.rollback()
                proc.autocommit = True

        thread = threading.Thread(target=writer, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline and not val(
                owner,
                "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE relation='m46.extraction_result'::regclass AND mode='RowExclusiveLock' AND NOT granted)",
            ):
                time.sleep(0.025)
            assert val(
                owner,
                "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE relation='m46.extraction_result'::regclass AND mode='RowExclusiveLock' AND NOT granted)",
            )
            time.sleep(5.1)
        finally:
            lock.rollback()
            lock.close()
            thread.join(15)
        assert not thread.is_alive() and failures == ["42501"], failures
        zero(blocked["runId"])
        assert state_of(blocked_gid) == "DISPATCHED"
        assert step(blocked_gid, blocked_token, "FAIL")["ok"]
        print(
            "ACTUAL PG: actual monitor expiry after settled writes and real table-lock wait rollback every result/candidate/origin/COMPLETE",
            flush=True,
        )
        # Current qualification loss does not rewrite approved source history.
        assert beat()["accepted"]
        riq, rdoc, _, _ = positive(large_f)
        revkey = uid()
        rev = begin(riq, rdoc, revkey)
        rtoken = secrets.token_bytes(32)
        rgid = claimed(rev, rtoken)
        q(
            owner,
            "UPDATE m46.pdf_positive_corpus SET enabled=false WHERE fixture_id=%s",
            (large_f["fixture_id"],),
        )
        q(
            owner,
            "UPDATE m46.pdf_positive_corpus SET enabled=true WHERE fixture_id=%s",
            (large_f["fixture_id"],),
        )
        assert not step(rgid, rtoken, "CHECK")["ok"]
        assert not val(proc, store_sql, (rgid, rtoken, uid(), canon(large).decode()))
        zero(rev["runId"])
        assert step(rgid, rtoken, "FAIL")["ok"]
        assert begin(riq, rdoc, revkey) == {"error": "VERSION_CONFLICT"} and begin(
            riq, rdoc
        ) == {"error": "NOT_FOUND"}
        assert summarize(liq, lrun)["data"] == ldone
        # Actual current staff session revocation fences active private access.
        assert beat()["accepted"]
        siq, sdoc, _, _ = positive(fixture)
        sessrun = begin(siq, sdoc)
        sess_token = secrets.token_bytes(32)
        sess_gid = claimed(sessrun, sess_token)
        q(
            owner,
            "UPDATE public.staff_session SET revoked_at=clock_timestamp(),revocation_reason='ADMIN_REVOKE' WHERE id=%s",
            (session,),
        )
        assert not step(sess_gid, sess_token, "CHECK")["ok"]
        assert not val(
            proc, store_sql, (sess_gid, sess_token, uid(), canon(expected).decode())
        )
        assert step(sess_gid, sess_token, "FAIL")["ok"]
        zero(sessrun["runId"])
        assert summarize(iq, run) == {"error": "NOT_FOUND"}
        assert val(owner, "SELECT count(*) FROM m46.extraction_result") == 2
        assert val(owner, "SELECT count(*) FROM m46.extraction_candidate") == 68
        assert val(owner, "SELECT count(*) FROM m46.pdf_extraction_row_origin") == 68
        assert (
            val(owner, "SELECT count(*) FROM m46.match_plan") == 0
            and val(owner, "SELECT count(*) FROM m46.technical_revision") == 0
        )
        print(
            "ACTUAL PG: corpus revoke/re-enable, stale replay, current session revoke and retained immutable history PASS",
            flush=True,
        )
        print("CONTROLLED PDF EXTRACTION DB CONTRACT ONLY PASS", flush=True)
    finally:
        for c in roles.values():
            c.close()
        owner.close()


if __name__ == "__main__":
    try:
        main()
    except BaseException as exc:
        print(
            "CONTROLLED PDF EXTRACTION DB CONTRACT FAILED:",
            type(exc).__name__,
            getattr(exc, "pgcode", None),
            flush=True,
        )
        raise
