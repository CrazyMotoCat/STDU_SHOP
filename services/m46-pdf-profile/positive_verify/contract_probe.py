"""Controlled synthetic DB contract tests in a separate disposable DB.

Does not scan an original and cannot serve as genuine scanner evidence.
Run only after fresh dedicated 01--05 + 08 setup, with dedicated initialized test logins.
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
    owner = controlled_connection("M46_PDF_POS_PROOF_OWNER_URL", "postgres")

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
        sha = bytes(fixture["sha"])
        size = fixture["size_bytes"]
        fid = fixture["fixture_id"]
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

        def retire(job):
            # Privileged cleanup of this controlled disposable test row only.
            q(
                owner,
                "UPDATE inquiry_source_document_scan_job SET status='STOPPED',lease_token_hash=NULL,lease_expires_at=NULL,failure_code='INTERNAL_ERROR',completed_at=clock_timestamp() WHERE id=%s",
                (job,),
            )

        def state(job):
            return one(
                owner,
                "SELECT status,version,attempt_count,lease_token_hash,lease_expires_at,failure_code FROM inquiry_source_document_scan_job WHERE id=%s",
                (job,),
            )

        # Unsupported actual controlled row and legacy corpus insertion denied;
        # dedicated claim ignores unrelated older pending row without mutation.
        _other_iq, other_doc, other_job = seed(
            fixture | {"sha": secrets.token_bytes(32)}
        )
        iq, doc, job = seed()
        before = state(other_job)
        audit_count = val(owner, "SELECT count(*) FROM audit_event")
        beat()
        deny(
            raw,
            "SELECT * FROM m46.pdf_positive_claim(%s,%s,%s)",
            (other_doc, secrets.token_bytes(32), uid()),
            "42501",
        )
        deny(
            owner,
            "INSERT INTO m46.fixture_corpus(sha,size_bytes,profile,enabled) VALUES(%s,%s,'NEGATIVE-SCAN-1',true)",
            (sha, size),
            "42501",
        )
        assert (
            state(other_job) == before
            and val(owner, "SELECT count(*) FROM audit_event") == audit_count
        )
        # The generic worker can claim an unrelated job, but cannot take the
        # exact positive sealed PDF job even when it is the next pending row.
        retire(other_job)
        deny(
            roles["csv_worker"],
            "SELECT * FROM public.inquiry_scan_claim(%s,%s)",
            (secrets.token_bytes(32), uid()),
            "42501",
        )
        assert state(job)["status"] == "PENDING"
        cl, token = claim(doc)
        meta = snap(doc)
        # Missing actual runtime read authorization or missing observations
        # cannot establish positive evidence or finalize.
        deny(
            raw,
            "SELECT m46.pdf_positive_record_raw(%s)",
            (canon(arti_raw(cl, token, False)).decode(),),
            "42501",
        )
        deny(
            raw,
            "SELECT m46.pdf_positive_close(%s,%s,%s,%s)",
            (job, cl["job_version"], token, uid()),
            "42501",
        )
        print(
            "ACTUAL PG: unsupported/legacy corpus/generic worker and missing stream denied",
            flush=True,
        )
        deny(ver, "SELECT * FROM m46.pdf_positive_snapshot(%s)", (doc,), "42501")
        rawx = arti_raw(cl, token)
        vx = arti_ver(meta)
        # Wrong source / lease / digest and altered raw facts cannot create a row.
        for key, value in (
            ("document_id", other_doc),
            ("lease_hash", "00" * 32),
            ("source_sha256", "00" * 32),
            ("complete_trailer", False),
            ("raw_reply", "DETECTION"),
            ("scanner_instance", instance + ":1"),
        ):
            bad = with_digest(
                {k: v for k, v in (rawx | {key: value}).items() if k != "body_sha256"}
            )
            deny(
                raw,
                "SELECT m46.pdf_positive_record_raw(%s)",
                (canon(bad).decode(),),
                "42501",
            )
        for changed in (
            "dry_schema",
            "missing",
            "offset",
            "decoded",
            "duplicate",
            "snapshot",
            "body",
            "native",
        ):
            bad = copy.deepcopy(vx)
            if changed == "dry_schema":
                bad["schema"] = "m46-pdf-observation-candidate-v1"
            elif changed == "missing":
                bad["manifest"]["streams"].pop()
            elif changed == "offset":
                bad["manifest"]["streams"][0]["raw_offset"] += 1
            elif changed == "decoded":
                bad["manifest"]["streams"][0]["decoded_sha256"] = "00" * 32
            elif changed == "duplicate":
                bad["manifest"]["streams"].append(
                    copy.deepcopy(bad["manifest"]["streams"][0])
                )
            elif changed == "snapshot":
                bad["lease_snapshot"]["snapshot_ms"] += 1
            elif changed == "native":
                bad["observed_environment"] = "NATIVE_SYNTHETIC_ONLY"
            bad["manifest_sha256"] = digest(canon(bad["manifest"]))
            if changed != "body":
                bad = with_digest({k: v for k, v in bad.items() if k != "body_sha256"})
            else:
                bad["body_sha256"] = "00" * 32
            deny(
                ver,
                "SELECT m46.pdf_positive_record_verifier(%s)",
                (canon(bad).decode(),),
                "42501",
            )
        deny(
            ver,
            "SELECT m46.pdf_positive_record_verifier(%s)",
            (canon(vx).decode()[:-1] + ',"authority":"NONE"}',),
            "42501",
        )
        assert val(owner, "SELECT count(*) FROM m46.pdf_positive_raw_evidence") == 0
        assert (
            val(owner, "SELECT count(*) FROM m46.pdf_positive_verifier_evidence") == 0
        )
        print(
            "ACTUAL PG: malformed/cross-source/partial/duplicate/forged metadata denied",
            flush=True,
        )
        assert (
            val(raw, "SELECT m46.pdf_positive_record_raw(%s)", (canon(rawx).decode(),))
            is True
        )
        deny(
            raw,
            "SELECT m46.pdf_positive_record_raw(%s)",
            (canon(rawx).decode(),),
            "42501",
        )
        assert (
            val(
                ver,
                "SELECT m46.pdf_positive_record_verifier(%s)",
                (canon(vx).decode(),),
            )
            is True
        )
        deny(
            ver,
            "SELECT m46.pdf_positive_record_verifier(%s)",
            (canon(vx).decode(),),
            "42501",
        )
        # Positive observations never satisfy old CSV proof or generic CLEAN guards.
        for prof in ("PDF-TEXT-1", "CSV-ASCII-1"):
            assert (
                val(
                    roles["csv_ver"],
                    "SELECT m46.record_fixture_proof(%s,%s,%s,%s,%s)",
                    (job, cl["job_version"], prof, sha, size),
                )
                is False
            )
        assert (
            val(
                roles["csv_worker"],
                "SELECT m46.pin_scan_profile(%s,%s,%s,%s,%s,%s)",
                (job, cl["job_version"], token, "CSV-ASCII-1", sha, size),
            )
            is False
        )
        try:
            q(
                roles["csv_worker"],
                "SELECT * FROM public.inquiry_scan_finalize(%s,%s,%s,'CLEAN',NULL,%s,%s,%s,%s,%s,%s,1,true,%s,%s,%s,%s,1,true,1,%s,%s)",
                (
                    job,
                    cl["job_version"],
                    token,
                    sha,
                    size,
                    engine,
                    version,
                    sig_date,
                    bytes.fromhex(fingerprint),
                    engine,
                    version,
                    sig_date,
                    bytes.fromhex(fingerprint),
                    bytes(32),
                    uid(),
                ),
            )
            raise AssertionError("CLEAN must not be granted")
        except psycopg2.Error as err:
            assert err.diag.message_primary == "INQUIRY_SCAN_COMPLETENESS_POLICY_DENIED"
        assert (
            val(owner, "SELECT count(*) FROM m46.profile_proof WHERE job_id=%s", (job,))
            == 0
        )
        time.sleep(0.01)
        beat()
        res = val(
            raw,
            "SELECT m46.pdf_positive_close(%s,%s,%s,%s)",
            (cl["job_id"], cl["job_version"], token, uid()),
        )
        assert (
            res["authority"] == "SEALED_PDF_SCAN_ONLY"
            and res["job_status"] == "COMPLETE"
            and res["source_state"] == "CLEAN"
        ), res
        qstate = one(
            owner,
            "SELECT j.status,j.failure_code,j.completed_job_version,s.safety_state FROM public.inquiry_source_document_scan_job j JOIN public.inquiry_source_document s ON s.id=j.source_document_id WHERE j.id=%s",
            (job,),
        )
        assert (
            qstate["status"] == "COMPLETE"
            and qstate["safety_state"] == "CLEAN"
            and qstate["failure_code"] is None
        ), qstate
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.qualified_source WHERE document_id=%s",
                (doc,),
            )
            == 0
        )
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id=%s",
                (doc,),
            )
            == 1
        )
        # Corrupted nonnull finalize digest cannot qualify, not even with
        # exact historical receipt. Controlled owner change rolled back.
        owner.autocommit = False
        try:
            q(
                owner,
                "UPDATE public.inquiry_source_document_scan_job SET finalize_fingerprint=%s WHERE id=%s",
                (bytes(32), job),
            )
            assert (
                val(
                    owner,
                    "SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id=%s",
                    (doc,),
                )
                == 0
            )
        finally:
            owner.rollback()
            owner.autocommit = True
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id=%s",
                (doc,),
            )
            == 1
        )

        assert (
            val(owner, "SELECT count(*) FROM m46.profile_proof WHERE job_id=%s", (job,))
            == 0
        )
        assert (
            val(
                roles["runtime"],
                "SELECT m46.issue(%s,%s,1,%s,%s,%s)",
                (staff, session, iq, doc, uid()),
            )
            is None
        )
        deny(
            raw,
            "SELECT m46.pdf_positive_close(%s,%s,%s,%s)",
            (cl["job_id"], cl["job_version"], token, uid()),
            "42501",
        )
        # A second same-hash document has a distinct claim/challenge. Old
        # canonical observations cannot be used for it.
        _iq2, doc2, job2 = seed()
        cl2, token2 = claim(doc2)
        _m2 = snap(doc2)
        deny(
            raw,
            "SELECT m46.pdf_positive_record_raw(%s)",
            (canon(rawx).decode(),),
            "42501",
        )
        deny(
            ver,
            "SELECT m46.pdf_positive_record_verifier(%s)",
            (canon(vx).decode(),),
            "42501",
        )
        raw2 = arti_raw(cl2, token2)
        # Competing transaction revokes corpus while record waits on the exact row.
        locker = controlled_connection("M46_PDF_POS_PROOF_OWNER_URL", "postgres")
        locker.autocommit = False
        with locker.cursor() as cc:
            cc.execute(
                "UPDATE m46.pdf_positive_corpus SET enabled=false WHERE fixture_id=%s",
                (fid,),
            )
        errors = []

        def blocked_raw():
            try:
                q(
                    raw,
                    "SELECT m46.pdf_positive_record_raw(%s)",
                    (canon(raw2).decode(),),
                )
            except psycopg2.Error as e:
                errors.append(e.pgcode)

        thread = threading.Thread(target=blocked_raw)
        thread.start()
        for _ in range(40):
            waiting = val(
                owner,
                "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pid=%s AND wait_event_type='Lock')",
                (raw.get_backend_pid(),),
            )
            if waiting:
                break
            time.sleep(0.01)
        assert waiting
        locker.commit()
        locker.close()
        thread.join(2)
        assert not thread.is_alive() and errors == ["42501"], errors
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_positive_raw_evidence WHERE job_id=%s",
                (job2,),
            )
            == 0
        )
        enable()
        deny(
            raw,
            "SELECT m46.pdf_positive_record_raw(%s)",
            (canon(raw2).decode(),),
            "42501",
        )
        retire(job2)
        print(
            "ACTUAL PG: cross-source replay and concurrent revoke/rotate fail closed",
            flush=True,
        )
        # Existing current qualification cannot revive after corpus generation rotation.
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id=%s",
                (doc,),
            )
            == 0
        )
        deny(owner, "DELETE FROM m46.pdf_positive_corpus WHERE fixture_id=%s", (fid,))
        deny(owner, "TRUNCATE m46.pdf_positive_corpus")
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.fixture_corpus x JOIN m46.pdf_positive_corpus c USING(sha,size_bytes)",
            )
            == 0
        )
        print(
            "ACTUAL PG: historical receipt retained, positive qualification revocation irreversible by re-enable",
            flush=True,
        )

        # Same-signature monitor restart changes epoch; old claim can never revive.
        _iq3, doc3, job3 = seed()
        cl3, tok3 = claim(doc3)
        m3 = snap(doc3)
        raw3 = arti_raw(cl3, tok3)
        vx3 = arti_ver(m3)
        new_instance = "12345678-1234-1234-1234-123456789adc:7:9"
        changed = beat(new_instance)
        assert changed["accepted"] and changed["health_epoch"] > cl3["health_epoch"]
        deny(
            raw,
            "SELECT m46.pdf_positive_record_raw(%s)",
            (canon(raw3).decode(),),
            "42501",
        )
        deny(
            ver,
            "SELECT m46.pdf_positive_record_verifier(%s)",
            (canon(vx3).decode(),),
            "42501",
        )
        beat(instance)
        retire(job3)
        # Duplicate exact measurement never refreshes TTL. A stale actual probe
        # gap rotates epoch even if the previous DB heartbeat is still <10s old.
        gap_instance = "12345678-1234-1234-1234-123456789aff:7:10"
        a = ms() - 4500
        first = beat(gap_instance, before=a - 1, after=a)
        assert first["accepted"]
        old = one(owner, "SELECT epoch,observed_at FROM m46.pdf_positive_health")
        duplicate = beat(gap_instance, before=a - 1, after=a)
        assert not duplicate["accepted"]
        assert (
            one(owner, "SELECT epoch,observed_at FROM m46.pdf_positive_health") == old
        )
        time.sleep(0.7)
        recovered = beat(gap_instance)
        assert recovered["health_epoch"] > old["epoch"]
        invalid = beat(gap_instance, before=a - 1, after=a, fp="00" * 32)
        assert not invalid["accepted"]
        assert val(owner, "SELECT ready FROM m46.pdf_positive_health") is False
        # Explicit owner-induced expiration of controlled lease; no fake clock.
        _iq4, doc4, job4 = seed()
        cl4, tok4 = claim(doc4)
        m4 = snap(doc4)
        raw4 = arti_raw(cl4, tok4)
        vx4 = arti_ver(m4)
        q(
            owner,
            "UPDATE inquiry_source_document_scan_job SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=%s",
            (job4,),
        )
        deny(
            raw,
            "SELECT m46.pdf_positive_record_raw(%s)",
            (canon(raw4).decode(),),
            "42501",
        )
        deny(
            ver,
            "SELECT m46.pdf_positive_record_verifier(%s)",
            (canon(vx4).decode(),),
            "42501",
        )
        retire(job4)
        print(
            "ACTUAL PG: same-signature instance/epoch, replayed/stale probe, expired lease refused",
            flush=True,
        )
        # Exact raw evidence passes its first freshness check, waits only on
        # the insert relation, then crosses the real 5-second probe deadline.
        # The independent monitor remains fresh; post-INSERT time recheck must
        # invalidate the evidence and roll back the insertion. No fake clock.
        _iq5, doc5, job5 = seed()
        cl5, tok5 = claim(doc5)
        raw5 = arti_raw(cl5, tok5)
        locker = controlled_connection("M46_PDF_POS_PROOF_OWNER_URL", "postgres")
        locker.autocommit = False
        with locker.cursor() as cc:
            cc.execute(
                "LOCK TABLE m46.pdf_positive_raw_evidence IN ACCESS EXCLUSIVE MODE"
            )
        error5 = []

        def late_insert():
            try:
                q(
                    raw,
                    "SELECT m46.pdf_positive_record_raw(%s)",
                    (canon(raw5).decode(),),
                )
            except psycopg2.Error as e:
                error5.append(e.pgcode)

        during = None
        try:
            while ms() - raw5["probe_after_ms"] < 4300:
                time.sleep(0.02)
            beat()
            thread5 = threading.Thread(target=late_insert)
            thread5.start()
            for _ in range(40):
                during = val(
                    owner,
                    "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid=%s AND relation='m46.pdf_positive_raw_evidence'::regclass AND NOT granted)",
                    (raw.get_backend_pid(),),
                )
                if during:
                    break
                time.sleep(0.01)
            assert during and ms() - raw5["probe_after_ms"] < 5000
            while ms() - raw5["probe_after_ms"] <= 5050:
                time.sleep(0.01)
            locker.commit()
            thread5.join(2)
            assert not thread5.is_alive() and error5 == ["42501"], error5
        finally:
            locker.close()
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_positive_raw_evidence WHERE job_id=%s",
                (job5,),
            )
            == 0
        )
        assert state(job5)["status"] == "LEASED"
        retire(job5)
        print(
            "ACTUAL PG: evidence insert lock released after real probe deadline; INSERT rolled back PASS",
            flush=True,
        )
        # Maximum sealed 16-page / 32-stream inventory must also match exactly.
        large = one(
            owner,
            "SELECT * FROM m46.pdf_positive_corpus WHERE fixture_id='pdf-text-1-sixteen-pages-v1'",
        )
        _iq6, doc6, job6 = seed(large)
        cl6, tok6 = claim(doc6)
        m6 = snap(doc6)
        raw6 = arti_raw(cl6, tok6)
        vx6 = arti_ver(m6)
        assert len(vx6["manifest"]["streams"]) == 32 and vx6["manifest"]["pages"] == 16
        swapped = copy.deepcopy(vx6)
        swapped["manifest"]["streams"][30], swapped["manifest"]["streams"][31] = (
            swapped["manifest"]["streams"][31],
            swapped["manifest"]["streams"][30],
        )
        swapped["manifest_sha256"] = digest(canon(swapped["manifest"]))
        swapped = with_digest({k: v for k, v in swapped.items() if k != "body_sha256"})
        deny(
            ver,
            "SELECT m46.pdf_positive_record_verifier(%s)",
            (canon(swapped).decode(),),
            "42501",
        )
        assert (
            val(raw, "SELECT m46.pdf_positive_record_raw(%s)", (canon(raw6).decode(),))
            is True
        )
        assert (
            val(
                ver,
                "SELECT m46.pdf_positive_record_verifier(%s)",
                (canon(vx6).decode(),),
            )
            is True
        )
        time.sleep(0.01)
        beat()
        large_receipt = val(
            raw,
            "SELECT m46.pdf_positive_close(%s,%s,%s,%s)",
            (job6, cl6["job_version"], tok6, uid()),
        )
        assert (
            large_receipt["authority"] == "SEALED_PDF_SCAN_ONLY"
            and large_receipt["job_status"] == "COMPLETE"
            and large_receipt["source_state"] == "CLEAN"
        )
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.qualified_source WHERE document_id=%s",
                (doc6,),
            )
            == 0
        )
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_positive_qualified_source WHERE document_id=%s",
                (doc6,),
            )
            == 1
        )
        print(
            "ACTUAL PG: exact maximum 16-page / 32-stream inventory and order; positive close PASS",
            flush=True,
        )
        # Finalizer may already run before receipt INSERT waits. If a real
        # monitor freshness deadline crosses while waiting, all job/source,
        # audit and receipt changes must roll back together.
        _iq7, doc7, job7 = seed()
        cl7, tok7 = claim(doc7)
        m7 = snap(doc7)
        raw7 = arti_raw(cl7, tok7)
        ver7 = arti_ver(m7)
        assert (
            val(raw, "SELECT m46.pdf_positive_record_raw(%s)", (canon(raw7).decode(),))
            is True
        )
        assert (
            val(
                ver,
                "SELECT m46.pdf_positive_record_verifier(%s)",
                (canon(ver7).decode(),),
            )
            is True
        )
        time.sleep(0.01)
        probe7 = ms() - 1
        assert beat(before=probe7 - 1, after=probe7)["accepted"]
        before7 = state(job7)
        audit7 = val(owner, "SELECT count(*) FROM audit_event")
        locker = controlled_connection("M46_PDF_POS_PROOF_OWNER_URL", "postgres")
        locker.autocommit = False
        with locker.cursor() as cc:
            cc.execute("LOCK TABLE m46.pdf_positive_receipt IN ACCESS EXCLUSIVE MODE")
        error7 = []

        def late_close():
            try:
                q(
                    raw,
                    "SELECT m46.pdf_positive_close(%s,%s,%s,%s)",
                    (job7, cl7["job_version"], tok7, uid()),
                )
            except psycopg2.Error as e:
                error7.append(e.pgcode)

        try:
            while ms() - probe7 < 4200:
                time.sleep(0.02)
            thread7 = threading.Thread(target=late_close)
            thread7.start()
            for _ in range(45):
                waiting7 = val(
                    owner,
                    "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE pid=%s AND relation='m46.pdf_positive_receipt'::regclass AND NOT granted)",
                    (raw.get_backend_pid(),),
                )
                if waiting7:
                    break
                time.sleep(0.01)
            assert waiting7 and ms() - probe7 < 5000
            while ms() - probe7 <= 5050:
                time.sleep(0.01)
            locker.commit()
            thread7.join(2)
            assert not thread7.is_alive() and error7 == ["42501"], error7
        finally:
            locker.close()
        assert state(job7) == before7
        assert val(owner, "SELECT count(*) FROM audit_event") == audit7
        assert (
            val(
                owner,
                "SELECT safety_state FROM inquiry_source_document WHERE id=%s",
                (doc7,),
            )
            == "QUARANTINED"
        )
        assert (
            val(
                owner,
                "SELECT count(*) FROM m46.pdf_positive_receipt WHERE job_id=%s",
                (job7,),
            )
            == 0
        )
        retire(job7)
        print(
            "ACTUAL PG: close receipt lock released after real monitor freshness deadline; positive CLEAN, audit and receipt all rolled back PASS",
            flush=True,
        )
        print(
            "CONTROLLED PDF POSITIVE DB CONTRACT ONLY PASS",
            flush=True,
        )
    finally:
        for c in roles.values():
            c.close()
        owner.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as failure:  # noqa: BLE001 -- no credential or source diagnostics.
        # No DB connection strings/raw records; controlled test only.
        print("PDF positive controlled DB contract failed:", type(failure).__name__)
        raise SystemExit(1) from None
