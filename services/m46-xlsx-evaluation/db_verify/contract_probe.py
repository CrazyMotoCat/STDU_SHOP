"""Actual distinct-login CONTROLLED PostgreSQL tests, never scanner evidence.

Only this separate disposable test process receives its isolated setup-owner
connection. Every generated row is metadata about one of the three exact
synthetic seals (or an explicitly wrong metadata control). No source body or
scanner network is read, and only a fixed check-name receipt is emitted.
"""

# Fixed SQL statements remain as coherent diagnostic-free literals.
# ruff: noqa: E501

from __future__ import annotations

import json
import os
import re
import secrets
import sys
import time
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import psycopg2  # noqa: E402
from psycopg2.extras import RealDictCursor  # noqa: E402

from db_verify.codec import INSTALLATION_SCHEMA, MIME, PROFILE, need, now_ms, parse_snapshot  # noqa: E402
from db_verify.controlled_vectors import raw_candidate, verifier_candidate  # noqa: E402
from db_verify.oracle import all_seeds, canonical, seed, sha  # noqa: E402
from db_verify.parent import scope, seal_parent  # noqa: E402

# Exact independent check inventory. No aggregate success via skipped checks.
CHECKS = frozenset(
    "installationIdentity immutableModeRun baselineCorpus exactCorpus distinctPrincipals "
    "legacyMembershipDenied directTableDenied crossRoleDenied ownerRoleDenied publicWrapperDenied "
    "genericCleanPinReadDenied realNegativeClose sourceMismatch emptyClaimRollback unrelatedClaimRollback "
    "scanErrorRefused duplicateChallenge duplicateRaw duplicateVerifier repeatClose corpusRevocation "
    "healthRevocation rawVerifierMismatch occurrencePositionMismatch mappedControlMiss malformedEvidence "
    "deadlineEquality auditRollback exactNoAuthority missingPairCloseDenied healthReplayDenied "
    "invalidClockDenied immutableEvidenceDenied oldVersionLeaseDenied wrongSealDenied staleMonitorCloseDenied "
    "corpusGenerationRollbackDenied postInsertExpiryRollback".split()
)

_ROLES = {
    "raw": ("M46_XLSX_RAW_DATABASE_URL", "stdu_m46_xlsx_scan_test"),
    "ver": ("M46_XLSX_DB_VERIFIER_DATABASE_URL", "stdu_m46_xlsx_verifier_test"),
    "mon": ("M46_XLSX_MONITOR_DATABASE_URL", "stdu_m46_xlsx_monitor_test"),
    "csvworker": ("M46_WORKER_DATABASE_URL", "stdu_m46_scan_test"),
    "csvver": ("M46_VERIFIER_DATABASE_URL", "stdu_m46_verifier_test"),
    "processor": ("M46_PROCESSOR_DATABASE_URL", "stdu_m46_processor_test"),
    "runtime": ("STAFF_DATABASE_URL", "stdu_runtime"),
}
_TABLES = (
    "installation",
    "corpus",
    "expected_member",
    "expected_occurrence",
    "health",
    "claim_binding",
    "challenge",
    "raw_evidence",
    "verifier_evidence",
    "receipt",
)
_FUNCTIONS = {
    "raw": (
        "m46.xlsx_dry_claim(uuid,bytea,uuid)",
        "m46.xlsx_dry_record_raw(text)",
        "m46.xlsx_dry_close(uuid,integer,bytea,uuid)",
    ),
    "ver": ("m46.xlsx_dry_snapshot(uuid)", "m46.xlsx_dry_record_verifier(text,bigint)"),
    "mon": ("m46.xlsx_dry_note_health(boolean,text,text,text,timestamptz,bytea,bigint,bigint)",),
}
_OLD = (
    "public.inquiry_scan_claim(bytea,uuid)",
    "public.inquiry_scan_finalize(uuid,integer,bytea,text,text,bytea,bigint,text,text,timestamptz,bytea,"
    "integer,boolean,text,text,timestamptz,bytea,integer,boolean,integer,bytea,uuid)",
    "m46.pin_scan_profile(uuid,integer,bytea,text,bytea,bigint)",
    "m46.note_scanner_readiness(boolean,text,text,timestamptz,bytea)",
    "public.inquiry_scan_read_authorized(uuid,integer,bytea)",
)
_BASELINE = frozenset(
    {
        (
            "c1ca850f50bcf3f016a450d743ebe2b6817f4eac7175364231b8cb35f17acbb1",
            47,
            "CSV-ASCII-1",
            True,
            1,
        ),
        (
            "7c99c9b3c0af4563cf2aede4a91c1d128863ac4b672fe20d85bafcafd0f6cdd2",
            40,
            "CSV-ASCII-1",
            True,
            1,
        ),
        (
            "c4a67c11936a29aeb904cf3a32111096ab3d5766183dd040e20adfa09b208aec",
            34,
            "NEGATIVE-SCAN-1",
            True,
            1,
        ),
    }
)


def _connect(key, login):
    scope("CONTROLLED")
    url = urlsplit(os.environ[key])
    need(
        url.scheme in ("postgresql", "postgres")
        and url.hostname in ("m46-postgres", "127.0.0.1")
        and url.path == "/stdu_m46_isolated"
        and url.username == login
        and not url.query
        and not url.fragment
        and url.password is not None
        and re.fullmatch(r"[A-Za-z0-9_-]{32,64}", url.password)
        and (
            url.port in (None, 5432)
            if url.hostname == "m46-postgres"
            else 1024 <= (url.port or 5432) <= 65535
        )
    )
    c = psycopg2.connect(
        host=url.hostname,
        port=url.port or 5432,
        dbname="stdu_m46_isolated",
        user=login,
        password=url.password,
        connect_timeout=3,
        application_name="xlsx_dry_controlled_contract",
        options="-c statement_timeout=3500 -c lock_timeout=1500 -c transaction_timeout=5000 "
        "-c idle_in_transaction_session_timeout=1000 -c timezone=UTC",
        keepalives=1,
        keepalives_idle=2,
        keepalives_interval=1,
        keepalives_count=3,
        tcp_user_timeout=3500,
    )
    c.autocommit = True
    return c


def q(c, sql, args=()):
    with c.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute(sql, args if args else None)
        return [dict(row) for row in cur.fetchall()] if cur.description else []


def one(c, sql, args=()):
    rows = q(c, sql, args)
    need(len(rows) == 1)
    return rows[0]


def val(c, sql, args=()):
    row = one(c, sql, args)
    need(len(row) == 1)
    return next(iter(row.values()))


def deny(c, sql, args=(), code="42501"):
    try:
        q(c, sql, args)
    except psycopg2.Error as exc:
        need(code is None or exc.pgcode == code)
        return
    raise ValueError("CONTROLLED_UNEXPECTED_ALLOW")


def uid():
    return str(uuid.uuid4())


def mutate(raw, key, change):
    obj = json.loads(raw)
    obj.pop(key)
    change(obj)
    return canonical({**obj, key: sha(canonical(obj))}).decode("ascii")


class Trial:
    def __init__(self):
        self.run_id = scope("CONTROLLED")
        seal_parent()
        keys = ["M46_XLSX_PROOF_OWNER_URL", *(x[0] for x in _ROLES.values())]
        passwords = [urlsplit(os.environ[key]).password for key in keys]
        need(len(set(passwords)) == len(keys))
        self.connections = []
        self.owner = self.open("M46_XLSX_PROOF_OWNER_URL", "postgres")
        # Never reach mutation helpers before validating the immutable CONTROLLED marker.
        expected = {
            "installation_run": self.run_id,
            "mode": "CONTROLLED",
            "profile": PROFILE,
            "schema": INSTALLATION_SCHEMA,
        }
        need(
            one(
                self.owner,
                "SELECT installation_run::text,mode,profile,schema FROM m46.xlsx_dry_installation",
            )
            == expected
        )
        for table in (
            "inquiry",
            "inquiry_upload_intent",
            "inquiry_source_document",
            "inquiry_source_document_scan_job",
        ):
            need(val(self.owner, f"SELECT count(*) FROM public.{table}") == 0)
        for table in ("claim_binding", "challenge", "raw_evidence", "verifier_evidence", "receipt"):
            need(val(self.owner, f"SELECT count(*) FROM m46.xlsx_dry_{table}") == 0)
        self.roles = {k: self.open(*v) for k, v in _ROLES.items()}
        self.raw, self.ver, self.mon = (self.roles[k] for k in ("raw", "ver", "mon"))
        self.checks = {}
        sig = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)
        self.sig_date, self.sig_ms = sig, int(sig.timestamp() * 1000)
        self.date = sig.strftime("%Y-%m-%dT%H:%M:%S.000Z")
        self.instance = "12345678-1234-1234-1234-123456789abc:7:8"
        self.version = "28224"
        self.fingerprint = bytes.fromhex(sha(canonical(["ClamAV 1.4.7", self.version, self.date])))
        self.names = expected

    def open(self, key, login):
        conn = _connect(key, login)
        self.connections.append(conn)
        return conn

    def done(self, name):
        need(name in CHECKS and name not in self.checks)
        self.checks[name] = True

    def close_connections(self):
        for conn in self.connections:
            conn.close()

    def all_state(self):
        # Readback kept in private memory only, never archive source/storage IDs.
        return [
            q(self.owner, sql)
            for sql in (
                "SELECT to_jsonb(j) FROM inquiry_source_document_scan_job j ORDER BY id",
                "SELECT to_jsonb(d) FROM inquiry_source_document d ORDER BY id",
                "SELECT to_jsonb(a) FROM audit_event a ORDER BY id",
                *[
                    f"SELECT count(*) FROM m46.xlsx_dry_{n}"
                    for n in (
                        "claim_binding",
                        "challenge",
                        "raw_evidence",
                        "verifier_evidence",
                        "receipt",
                    )
                ],
            )
        ]

    def denied_unchanged(self, conn, sql, args=()):
        before = self.all_state()
        deny(conn, sql, args)
        need(before == self.all_state())

    def acl(self):
        identity = "m46.xlsx_dry_identity()"
        for key in ("raw", "ver", "mon"):
            conn = self.roles[key]
            need(one(conn, f"SELECT * FROM {identity}") == self.names)
            need(
                val(
                    conn,
                    "SELECT current_database()='stdu_m46_isolated' AND current_user=session_user "
                    "AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) "
                    "FROM pg_roles WHERE rolname=current_user",
                )
                is True
            )
        self.done("installationIdentity")
        before = one(self.owner, "SELECT * FROM m46.xlsx_dry_installation")
        for stmt in (
            "UPDATE m46.xlsx_dry_installation SET mode='GENUINE'",
            "UPDATE m46.xlsx_dry_installation SET installation_run=gen_random_uuid()",
            "DELETE FROM m46.xlsx_dry_installation",
            "TRUNCATE m46.xlsx_dry_installation",
        ):
            deny(self.owner, stmt, code=None)
        need(one(self.owner, "SELECT * FROM m46.xlsx_dry_installation") == before)
        self.done("immutableModeRun")
        # Use distinct SELECT aliases so RealDictCursor does not overwrite names.
        actual = {
            (r["principal"], r["grp"], r["inherit_option"], r["set_option"], r["admin_option"])
            for r in q(
                self.owner,
                "SELECT p.rolname principal,g.rolname grp,m.inherit_option,m.set_option,m.admin_option FROM pg_auth_members m "
                "JOIN pg_roles p ON p.oid=m.member JOIN pg_roles g ON g.oid=m.roleid WHERE p.rolname LIKE 'stdu_m46_xlsx_%'",
            )
        }
        need(
            actual
            == {
                ("stdu_m46_xlsx_scan_test", "stdu_m46_xlsx_dry_raw", True, False, False),
                ("stdu_m46_xlsx_verifier_test", "stdu_m46_xlsx_dry_verifier", True, False, False),
                ("stdu_m46_xlsx_monitor_test", "stdu_m46_xlsx_dry_monitor", True, False, False),
                ("stdu_m46_xlsx_scan_test", "stdu_scan_worker", False, False, False),
            }
        )
        self.done("distinctPrincipals")
        need(
            one(
                self.raw,
                "SELECT pg_has_role(session_user,'stdu_scan_worker','MEMBER') AS member, "
                "pg_has_role(session_user,'stdu_scan_worker','USAGE') AS usage, "
                "pg_has_role(session_user,'stdu_scan_worker','SET') AS can_set",
            )
            == {"member": True, "usage": False, "can_set": False}
        )
        deny(self.raw, "SET ROLE stdu_scan_worker")
        self.done("legacyMembershipDenied")
        for name, conn in self.roles.items():
            for table in _TABLES:
                relation = "m46.xlsx_dry_" + table
                need(
                    not val(
                        conn,
                        "SELECT has_table_privilege(session_user,%s,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')",
                        (relation,),
                    )
                )
                deny(conn, "SELECT * FROM " + relation)
            for group, functions in _FUNCTIONS.items():
                for fn in functions:
                    need(
                        val(conn, "SELECT has_function_privilege(session_user,%s,'EXECUTE')", (fn,))
                        is (name == group)
                    )
            need(
                val(conn, "SELECT has_function_privilege(session_user,%s,'EXECUTE')", (identity,))
                is (name in ("raw", "ver", "mon"))
            )
            deny(conn, "SET ROLE stdu_m46_xlsx_dry_owner")
        self.done("directTableDenied")
        self.done("crossRoleDenied")
        self.done("ownerRoleDenied")
        for fn in (identity, *(f for fs in _FUNCTIONS.values() for f in fs)):
            need(
                not val(
                    self.owner,
                    "SELECT EXISTS(SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=%s::regprocedure AND a.grantee=0 AND privilege_type='EXECUTE')",
                    (fn,),
                )
            )
        self.done("publicWrapperDenied")
        for conn in (self.raw, self.ver, self.mon):
            for fn in _OLD:
                need(
                    not val(conn, "SELECT has_function_privilege(session_user,%s,'EXECUTE')", (fn,))
                )
        deny(
            self.raw,
            "SELECT * FROM public.inquiry_scan_claim(%s::bytea,%s::uuid)",
            (secrets.token_bytes(32), uid()),
        )
        deny(
            self.raw,
            "SELECT * FROM public.inquiry_scan_read_authorized(%s::uuid,2,%s::bytea)",
            (uid(), secrets.token_bytes(32)),
        )
        self.done("genericCleanPinReadDenied")

    def corpus(self):
        expect = all_seeds()
        records = q(
            self.owner,
            "SELECT encode(sha,'hex') AS sha,size_bytes,profile,enabled,generation FROM m46.fixture_corpus",
        )
        need(len(records) == 6)
        original = {
            tuple(row.values())
            for row in records
            if row["sha"] not in {v["originalSha256"] for v in expect}
        }
        need(original == _BASELINE)
        self.done("baselineCorpus")
        for v in expect:
            ident = v["fixtureId"]
            r = one(
                self.owner,
                "SELECT encode(sha,'hex') AS sha,size_bytes,members,occurrences,literal_bytes,"
                "encode(manifest_sha,'hex') AS manifest,encode(projection_sha,'hex') AS projection,"
                "encode(occurrence_inventory_sha,'hex') AS inventory,enabled,generation "
                "FROM m46.xlsx_dry_corpus WHERE fixture_id=%s",
                (ident,),
            )
            need(
                r
                == {
                    "sha": v["originalSha256"],
                    "size_bytes": v["originalSize"],
                    "members": len(v["members"]),
                    "occurrences": 32,
                    "literal_bytes": v["literalBytes"],
                    "manifest": v["manifestSha256"],
                    "projection": v["projectionSha256"],
                    "inventory": v["occurrenceInventorySha256"],
                    "enabled": True,
                    "generation": 2,
                }
            )
            for table, key, order in (
                ("expected_member", "members", "index"),
                ("expected_occurrence", "occurrences", "ordinal"),
            ):
                need(
                    [
                        row["metadata"]
                        for row in q(
                            self.owner,
                            f"SELECT metadata FROM m46.xlsx_dry_{table} WHERE fixture_id=%s ORDER BY {order}",
                            (ident,),
                        )
                    ]
                    == v[key]
                )
            legacy = next(row for row in records if row["sha"] == v["originalSha256"])
            need(
                legacy
                == {
                    "sha": v["originalSha256"],
                    "size_bytes": v["originalSize"],
                    "profile": "NEGATIVE-SCAN-1",
                    "enabled": True,
                    "generation": 2,
                }
            )
        self.done("exactCorpus")

    def beat(self, *, ready=True, before=None, after=None, instance=None):
        time.sleep(0.004)
        after = now_ms() - 1 if after is None else after
        before = after - 1 if before is None else before
        return one(
            self.mon,
            "SELECT * FROM m46.xlsx_dry_note_health(%s,%s,%s,%s,%s,%s,%s,%s)",
            (
                ready,
                instance or self.instance,
                "ClamAV 1.4.7",
                self.version,
                self.sig_date,
                self.fingerprint,
                before,
                after,
            ),
        )

    def healthy(self):
        need(self.beat()["accepted"] is True)

    def new_source(self, recipe="e2e07-store", *, wrong=False):
        r = seed(recipe)
        sh = bytes.fromhex(r["originalSha256"]) if not wrong else bytes(32)
        inquiry, doc, intent = uid(), uid(), uid()
        q(
            self.owner,
            "INSERT INTO inquiry(id,public_reference,kind,status,contact_snapshot,kind_details,upload_profile_code) VALUES(%s,%s,'EQUIPMENT','TRIAGE','{}','{}','MVP_SAFE')",
            (inquiry, secrets.token_hex(16)),
        )
        q(
            self.owner,
            "INSERT INTO inquiry_upload_intent(id,inquiry_id,state,safe_filename,declared_mime_type,declared_size_bytes,expected_sha256,expires_at) VALUES(%s,%s,'CONSUMED','synthetic.xlsx',%s,%s,%s,clock_timestamp()+interval '5 minutes')",
            (intent, inquiry, MIME, r["originalSize"], sh),
        )
        q(
            self.owner,
            "INSERT INTO inquiry_source_document(id,inquiry_id,upload_intent_id,uploader_kind,upload_channel,storage_key,sha256,size_bytes,detected_mime_type,original_filename,uploaded_at) VALUES(%s,%s,%s,'ANONYMOUS','PUBLIC_WEB',%s,%s,%s,%s,'synthetic.xlsx',clock_timestamp())",
            (doc, inquiry, intent, secrets.token_hex(32), sh, r["originalSize"], MIME),
        )
        job = val(
            self.owner,
            "SELECT id FROM inquiry_source_document_scan_job WHERE source_document_id=%s",
            (doc,),
        )
        return {"document": doc, "job": job, "intent": intent, "inquiry": inquiry}

    def park(self, source):
        # Controlled negative test housekeeping only; never mint a receipt or a grant.
        q(
            self.owner,
            "UPDATE inquiry_source_document_scan_job SET status='STOPPED',lease_token_hash=NULL,"
            "lease_expires_at=NULL,completed_at=clock_timestamp(),failure_code='SCANNER_UNAVAILABLE' "
            "WHERE id=%s AND status<>'STOPPED'",
            (source["job"],),
        )

    def claim(self, source):
        self.healthy()
        token, request = secrets.token_bytes(32), uid()
        c = one(
            self.raw,
            "SELECT * FROM m46.xlsx_dry_claim(%s,%s,%s)",
            (source["document"], token, request),
        )
        need(
            c["source_document_id"] == source["document"]
            and c["job_id"] == source["job"]
            and c["mode"] == "CONTROLLED"
        )
        return c, token

    def reject_claim(self, source):
        self.healthy()
        self.denied_unchanged(
            self.raw,
            "SELECT * FROM m46.xlsx_dry_claim(%s,%s,%s)",
            (source["document"], secrets.token_bytes(32), uid()),
        )

    def challenge(self, source):
        row = one(self.ver, "SELECT * FROM m46.xlsx_dry_snapshot(%s)", (source["document"],))
        raw = row["snapshot_text"].encode("ascii")
        s = parse_snapshot(raw, now_ms(), self.run_id, "CONTROLLED")
        need(
            bytes(row["snapshot_sha256"]).hex() == sha(raw)
            and row["negative_generation"] == s["negative_generation"]
        )
        return raw, s

    def candidates(self, raw, snap):
        start = now_ms()
        time.sleep(0.008)
        end = now_ms()
        need(end - start >= 4)
        return (
            raw_candidate(snap, start, end, end - 3, end - 1, self.sig_ms).decode("ascii"),
            verifier_candidate(raw, snap, start, end, end - 3, end - 1).decode("ascii"),
        )

    def record(self, snap, r, v):
        need(val(self.raw, "SELECT m46.xlsx_dry_record_raw(%s)", (r,)) is True)
        need(
            val(
                self.ver,
                "SELECT m46.xlsx_dry_record_verifier(%s,%s)",
                (v, snap["negative_generation"]),
            )
            is True
        )

    def close_args(self, snap, token):
        return (snap["job_id"], snap["job_version"], token, uid())

    def close(self, snap, token, *, reject=False):
        args = self.close_args(snap, token)
        if reject:
            self.denied_unchanged(self.raw, "SELECT m46.xlsx_dry_close(%s,%s,%s,%s)", args)
            return None
        return val(self.raw, "SELECT m46.xlsx_dry_close(%s,%s,%s,%s)", args)

    def claim_controls(self):
        s = self.new_source(wrong=True)
        self.reject_claim(s)
        self.park(s)
        self.done("wrongSealDenied")
        for corrupt in ("intent", "storage", "mime"):
            s = self.new_source()
            if corrupt == "intent":
                q(
                    self.owner,
                    "UPDATE inquiry_upload_intent SET expected_sha256=%s WHERE id=%s",
                    (bytes(32), s["intent"]),
                )
            elif corrupt == "storage":
                q(
                    self.owner,
                    "UPDATE inquiry_source_document_scan_job SET source_storage_key=%s WHERE id=%s",
                    (secrets.token_hex(32), s["job"]),
                )
            else:
                q(
                    self.owner,
                    "UPDATE inquiry_upload_intent SET declared_mime_type='application/pdf' WHERE id=%s",
                    (s["intent"],),
                )
            self.reject_claim(s)
            self.park(s)
        self.done("sourceMismatch")
        s = self.new_source()
        q(
            self.owner,
            "UPDATE inquiry_source_document SET safety_state='SCAN_ERROR' WHERE id=%s",
            (s["document"],),
        )
        self.reject_claim(s)
        self.park(s)
        self.done("scanErrorRefused")
        decoy, target = self.new_source(), self.new_source()
        q(
            self.owner,
            "UPDATE inquiry_source_document_scan_job SET available_at=clock_timestamp()-interval '1 minute' WHERE id=%s",
            (decoy["job"],),
        )
        self.reject_claim(target)
        self.park(decoy)
        self.park(target)
        self.done("unrelatedClaimRollback")
        decoy, target = self.new_source(), self.new_source()
        q(
            self.owner,
            "UPDATE inquiry_source_document_scan_job SET status='LEASED',attempt_count=5,version=6,"
            "lease_token_hash=%s,lease_expires_at=clock_timestamp()-interval '1 second',"
            "last_attempt_at=clock_timestamp()-interval '241 seconds' WHERE id=%s",
            (secrets.token_bytes(32), decoy["job"]),
        )
        self.reject_claim(target)
        self.park(decoy)
        self.park(target)
        self.done("emptyClaimRollback")

    def epoch_controls(self):
        self.healthy()
        h = one(self.owner, "SELECT * FROM m46.xlsx_dry_health")
        for kw in (
            {"before": h["probe_before_ms"], "after": h["probe_after_ms"]},
            {"before": now_ms() - 6000, "after": now_ms() - 5900},
            {"before": now_ms() + 60000, "after": now_ms() + 60001},
        ):
            r = self.beat(**kw)
            need(r["accepted"] is False and r["health_epoch"] > h["epoch"])
            self.healthy()
            h = one(self.owner, "SELECT * FROM m46.xlsx_dry_health")
        self.done("healthReplayDenied")
        self.done("invalidClockDenied")

    def record_controls_and_close(self):
        s = self.new_source("av-control")
        _, token = self.claim(s)
        raw, snap = self.challenge(s)
        self.denied_unchanged(self.ver, "SELECT * FROM m46.xlsx_dry_snapshot(%s)", (s["document"],))
        self.done("duplicateChallenge")
        r, v = self.candidates(raw, snap)
        self.close(snap, token, reject=True)
        self.done("missingPairCloseDenied")
        for rv in (
            r + "\n",
            mutate(r, "body_sha256", lambda d: d.update(complete_trailer=False)),
            mutate(r, "body_sha256", lambda d: d.update(raw_stream_id=True)),
            mutate(r, "body_sha256", lambda d: d.update(mode="GENUINE")),
            mutate(
                r,
                "body_sha256",
                lambda d: d.update(raw_signature="unapproved", raw_reply="DETECTION"),
            ),
        ):
            self.denied_unchanged(self.raw, "SELECT m46.xlsx_dry_record_raw(%s)", (rv,))
        for change in (
            lambda d: d["document"]["members"].reverse(),
            lambda d: d["document"]["occurrences"].pop(),
            lambda d: d["document"]["occurrences"].append(d["document"]["occurrences"][0]),
            lambda d: d["document"]["occurrences"][0].update(tokenStart=1),
            lambda d: d["document"]["occurrences"][6].update(literalMemberIndex=0),
            lambda d: d["document"].update(terminalEof=False),
            lambda d: d["document"].update(pingId=True),
            lambda d: d["document"].update(calibration={"extra": True}),
            lambda d: d["snapshot"].update(installation_run=uid()),
        ):
            self.denied_unchanged(
                self.ver,
                "SELECT m46.xlsx_dry_record_verifier(%s,%s)",
                (mutate(v, "bodySha256", change), snap["negative_generation"]),
            )
        self.done("occurrencePositionMismatch")
        miss = mutate(
            v,
            "bodySha256",
            lambda d: d["document"]["occurrences"][-1].update(
                scannerReply="NO_DETECTION", signature=None
            ),
        )
        self.denied_unchanged(
            self.ver,
            "SELECT m46.xlsx_dry_record_verifier(%s,%s)",
            (miss, snap["negative_generation"]),
        )
        self.done("mappedControlMiss")
        for invalid in (v + "\n", '{"schema":1,"schema":2}', '{"n":1.0}', '{"n":9007199254740992}'):
            self.denied_unchanged(
                self.ver,
                "SELECT m46.xlsx_dry_record_verifier(%s,%s)",
                (invalid, snap["negative_generation"]),
            )
        self.done("malformedEvidence")
        # Refresh only actual observation timestamps, never the challenge or deadline.
        r, v = self.candidates(raw, snap)
        self.record(snap, r, v)
        self.denied_unchanged(self.raw, "SELECT m46.xlsx_dry_record_raw(%s)", (r,))
        self.done("duplicateRaw")
        self.denied_unchanged(
            self.ver, "SELECT m46.xlsx_dry_record_verifier(%s,%s)", (v, snap["negative_generation"])
        )
        self.done("duplicateVerifier")
        self.close(snap, token, reject=True)
        self.done("staleMonitorCloseDenied")
        self.healthy()
        self.denied_unchanged(
            self.raw,
            "SELECT m46.xlsx_dry_close(%s,%s,%s,%s)",
            (snap["job_id"], snap["job_version"], token, snap["claim_request"]),
        )
        for ver, hash_ in ((snap["job_version"] + 1, token), (snap["job_version"], bytes(32))):
            self.denied_unchanged(
                self.raw,
                "SELECT m46.xlsx_dry_close(%s,%s,%s,%s)",
                (snap["job_id"], ver, hash_, uid()),
            )
        self.done("oldVersionLeaseDenied")
        # A controlled post-finalizer receipt fault must roll back legacy close and audit.
        self.setup_fault("raise")
        try:
            self.healthy()
            self.close(snap, token, reject=True)
            need(val(self.owner, "SELECT is_called FROM m46.xlsx_dry_control_fault_seq") is True)
        finally:
            self.remove_fault()
        self.done("auditRollback")
        self.healthy()
        receipt = self.close(snap, token)
        need(
            receipt["mode"] == "CONTROLLED"
            and receipt["genuineScannerEvidence"] is False
            and receipt["authority"] == "NONE"
            and receipt["positiveAdmission"] is False
        )
        row = one(
            self.owner,
            "SELECT j.status,j.version,j.failure_code,j.lease_token_hash,j.lease_expires_at,d.safety_state FROM inquiry_source_document_scan_job j JOIN inquiry_source_document d ON d.id=j.source_document_id WHERE j.id=%s",
            (s["job"],),
        )
        need(
            row
            == {
                "status": "STOPPED",
                "version": snap["job_version"] + 1,
                "failure_code": "ENCRYPTED_OR_UNSCANNABLE",
                "lease_token_hash": None,
                "lease_expires_at": None,
                "safety_state": "SCAN_ERROR",
            }
        )
        need(
            val(
                self.owner,
                "SELECT count(*) FROM audit_event WHERE entity_id=%s AND action='inquiry.document.scan_job_control_changed' AND reason_code='SCAN_ATTEMPT_CLAIMED'",
                (s["job"],),
            )
            == 1
        )
        need(
            val(
                self.owner,
                "SELECT count(*) FROM audit_event WHERE entity_id=%s AND action='inquiry.document.scan_state_changed' AND outcome='FAILURE' AND reason_code='INTERNAL_ERROR'",
                (s["document"],),
            )
            == 1
        )
        self.done("realNegativeClose")
        self.close(snap, token, reject=True)
        self.done("repeatClose")
        for table in ("claim_binding", "challenge", "raw_evidence", "verifier_evidence", "receipt"):
            for sql in (f"DELETE FROM m46.xlsx_dry_{table}", f"TRUNCATE m46.xlsx_dry_{table}"):
                deny(self.owner, sql, code=None)
        self.done("immutableEvidenceDenied")
        # A second otherwise valid claim audit on the same job must prevent
        # finalization, even with both valid evidence rows already retained.
        another, bound, token2 = self.pair("e2e07-deflate")
        q(
            self.owner,
            "INSERT INTO audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,"
            "outcome,reason_code,request_id,changes) SELECT gen_random_uuid(),actor_kind,"
            "operator_label,action,entity_type,entity_id,outcome,reason_code,%s,changes "
            "FROM audit_event WHERE entity_id=%s AND action='inquiry.document.scan_job_control_changed'",
            (uid(), another["job"]),
        )
        self.healthy()
        self.close(bound, token2, reject=True)
        self.park(another)

    def setup_fault(self, kind):
        need(kind in ("raise", "late"))
        q(self.owner, "CREATE SEQUENCE m46.xlsx_dry_control_fault_seq")
        behavior = (
            "RAISE EXCEPTION 'SYNTHETIC_CONTROLLED_FAULT';"
            if kind == "raise"
            else "PERFORM pg_sleep(2.4); RETURN NEW;"
        )
        q(
            self.owner,
            "CREATE FUNCTION m46.xlsx_dry_control_fault() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER "
            "SET search_path=pg_catalog,pg_temp AS $$ BEGIN PERFORM nextval('m46.xlsx_dry_control_fault_seq'); "
            + behavior
            + " END $$",
        )
        q(self.owner, "REVOKE ALL ON FUNCTION m46.xlsx_dry_control_fault() FROM PUBLIC")
        q(
            self.owner,
            "CREATE TRIGGER xlsx_dry_control_fault BEFORE INSERT ON m46.xlsx_dry_receipt FOR EACH ROW EXECUTE FUNCTION m46.xlsx_dry_control_fault()",
        )

    def remove_fault(self):
        q(self.owner, "DROP TRIGGER xlsx_dry_control_fault ON m46.xlsx_dry_receipt")
        q(self.owner, "DROP FUNCTION m46.xlsx_dry_control_fault()")
        q(self.owner, "DROP SEQUENCE m46.xlsx_dry_control_fault_seq")

    def pair(self, recipe="e2e07-store", mismatch=False):
        s = self.new_source(recipe)
        _, token = self.claim(s)
        raw, snap = self.challenge(s)
        r, v = self.candidates(raw, snap)
        if mismatch:
            r = mutate(
                r,
                "body_sha256",
                lambda d: d.update(raw_reply="DETECTION", raw_signature="Eicar-Test-Signature"),
            )
        self.record(snap, r, v)
        return s, snap, token

    def revocation_controls(self):
        s, snap, token = self.pair("av-control", mismatch=True)
        self.healthy()
        self.close(snap, token, reject=True)
        self.park(s)
        self.done("rawVerifierMismatch")
        s, snap, token = self.pair()
        q(
            self.owner,
            "UPDATE m46.xlsx_dry_corpus SET enabled=false WHERE fixture_id=%s",
            (snap["fixture_id"],),
        )
        self.healthy()
        self.close(snap, token, reject=True)
        q(
            self.owner,
            "UPDATE m46.xlsx_dry_corpus SET enabled=true WHERE fixture_id=%s",
            (snap["fixture_id"],),
        )
        self.close(snap, token, reject=True)
        deny(
            self.owner,
            "UPDATE m46.xlsx_dry_corpus SET generation=generation-1 WHERE fixture_id=%s",
            (snap["fixture_id"],),
            code=None,
        )
        self.park(s)
        # The legacy independently maintained negative-corpus generation is a
        # separate fence. Revoke after a COMPLETE observation; neither a new
        # record nor a close may consume an earlier read after recovery.
        s = self.new_source("e2e07-store")
        _, token = self.claim(s)
        raw, snap = self.challenge(s)
        r, v = self.candidates(raw, snap)
        need(val(self.raw, "SELECT m46.xlsx_dry_record_raw(%s)", (r,)) is True)
        toggle = (
            "UPDATE m46.fixture_corpus SET enabled=%s WHERE sha=%s AND size_bytes=%s "
            "AND profile='NEGATIVE-SCAN-1'"
        )
        identity = (bytes.fromhex(snap["source_sha256"]), snap["source_size"])
        for enabled in (False, True):
            q(self.owner, toggle, (enabled, *identity))
            self.healthy()
            self.denied_unchanged(
                self.ver,
                "SELECT m46.xlsx_dry_record_verifier(%s,%s)",
                (v, snap["negative_generation"]),
            )
            self.close(snap, token, reject=True)
        self.park(s)
        # Separately hold both evidence rows to prove revocation is a real
        # close fence rather than merely a missing-pair refusal.
        s, snap, token = self.pair("e2e07-store")
        identity = (bytes.fromhex(snap["source_sha256"]), snap["source_size"])
        for enabled in (False, True):
            q(self.owner, toggle, (enabled, *identity))
            self.healthy()
            self.close(snap, token, reject=True)
        deny(
            self.owner,
            "UPDATE m46.fixture_corpus SET generation=generation-1 "
            "WHERE sha=%s AND size_bytes=%s AND profile='NEGATIVE-SCAN-1'",
            identity,
            code=None,
        )
        self.park(s)
        self.done("corpusRevocation")
        self.done("corpusGenerationRollbackDenied")
        s, snap, token = self.pair("e2e07-deflate")
        r = self.beat(ready=False)
        need(r["accepted"] is False)
        self.close(snap, token, reject=True)
        self.healthy()
        self.close(snap, token, reject=True)
        self.park(s)
        self.done("healthRevocation")

    def deadline_controls(self):
        # One actual 180s deadline, not a per-operation timer. Monitor remains
        # live in the controlled model; historical evidence is only DB metadata.
        s, snap, token = self.pair("e2e07-deflate")
        self.setup_fault("late")
        stop = time.monotonic() + (snap["deadline_ms"] - now_ms()) / 1000
        try:
            while stop - time.monotonic() > 1.6:
                self.healthy()
                time.sleep(min(0.8, max(0, stop - time.monotonic() - 1.6)))
            self.healthy()
            self.close(snap, token, reject=True)
            need(val(self.owner, "SELECT is_called FROM m46.xlsx_dry_control_fault_seq") is True)
        finally:
            self.remove_fault()
        self.done("postInsertExpiryRollback")
        self.healthy()
        self.close(snap, token, reject=True)
        # Explicit equality in the SQL helper must be false, in addition to
        # the real elapsed-deadline wrapper refusal and unchanged readback.
        need(
            val(
                self.owner,
                "SELECT m46.xlsx_dry_times(b,%s,%s,%s,%s,to_timestamp(%s/1000.0)) FROM m46.xlsx_dry_claim_binding b WHERE job_id=%s",
                (
                    snap["deadline_ms"] - 10,
                    snap["deadline_ms"],
                    snap["deadline_ms"] - 9,
                    snap["deadline_ms"] - 1,
                    snap["deadline_ms"],
                    snap["job_id"],
                ),
            )
            is False
        )
        self.park(s)
        self.done("deadlineEquality")

    def run(self):
        self.acl()
        self.corpus()
        self.epoch_controls()
        self.claim_controls()
        self.record_controls_and_close()
        self.revocation_controls()
        self.deadline_controls()
        for table in ("profile_proof", "processing_grant", "extraction_run"):
            need(val(self.owner, f"SELECT count(*) FROM m46.{table}") == 0)
        need(
            val(
                self.owner,
                "SELECT count(*) FROM inquiry_source_document WHERE safety_state NOT IN ('QUARANTINED','SCAN_ERROR')",
            )
            == 0
        )
        need(val(self.owner, "SELECT count(*) FROM m46.xlsx_dry_receipt") == 1)
        self.done("exactNoAuthority")
        need(set(self.checks) == CHECKS)
        return self.checks


def main():
    trial = None
    try:
        need(len(sys.argv) == 1)
        trial = Trial()
        output = trial.run()
        print(
            canonical(
                {
                    "mode": "CONTROLLED",
                    "genuineScannerEvidence": False,
                    "installation_run": trial.run_id,
                    "checks": output,
                }
            ).decode("ascii"),
            flush=True,
        )
        return 0
    except Exception:
        # Do not log SQL errors, DSNs, IDs, secrets, storage or source content.
        print("XLSX controlled DB contract refused.", file=sys.stderr)
        return 1
    finally:
        if trial is not None:
            trial.close_connections()


if __name__ == "__main__":
    raise SystemExit(main())
