"""Fresh separate sealed-PDF paired restore. Do not relax the CSV proof.

All originals, dump bytes and session tokens remain in bounded private memory and
owned tmpfs. The target uses restored schema and retained-only API authority;
no scanner/parser/processor credentials are installed in its API.
"""

import base64
import hashlib
import json
import re
import secrets
import time
import uuid

import m46_restore as shared

check, cli, text = shared.check, shared.cli, shared.text
compact, query_json, db_facts = shared.compact, shared.query_json, shared.db_facts
DB, HEX, UUID = shared.DB, shared.HEX, shared.UUID
ROLES = shared.ROLES | {
    "stdu_m46_pdf_positive_owner",
    "stdu_m46_pdf_positive_raw",
    "stdu_m46_pdf_positive_verifier",
    "stdu_m46_pdf_positive_monitor",
    "stdu_m46_pdf_pos_scan_test",
    "stdu_m46_pdf_pos_verifier_test",
    "stdu_m46_pdf_pos_monitor_test",
    "stdu_m46_pdf_processing_owner",
    "stdu_m46_pdf_processor",
    "stdu_m46_pdf_processor_test",
}
LOGINS = {
    **shared.LOGINS,
    "stdu_m46_pdf_pos_scan_test": "PDF_POS_RAW_PASSWORD",
    "stdu_m46_pdf_pos_verifier_test": "PDF_POS_VERIFIER_PASSWORD",
    "stdu_m46_pdf_pos_monitor_test": "PDF_POS_MONITOR_PASSWORD",
    "stdu_m46_pdf_processor_test": "PDF_PROCESSOR_PASSWORD",
}
NEW_MEMBERS = {
    ("stdu_m46_pdf_positive_raw", "stdu_m46_pdf_pos_scan_test"),
    ("stdu_m46_pdf_positive_verifier", "stdu_m46_pdf_pos_verifier_test"),
    ("stdu_m46_pdf_positive_monitor", "stdu_m46_pdf_pos_monitor_test"),
    ("stdu_m46_pdf_processor", "stdu_m46_pdf_processor_test"),
}
MEMBERSHIPS = shared.MEMBERSHIPS | NEW_MEMBERS
LIVE_LEASES = """SELECT count(*) FROM public.inquiry_source_document_scan_job
WHERE status='LEASED' OR lease_token_hash IS NOT NULL OR lease_expires_at IS NOT NULL;"""
QUIESCENCE = """SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
AND backend_type='client backend' AND pid<>pg_backend_pid();"""
SESSION_SQL = """SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'revoked',revoked_at,
 'reason',revocation_reason) ORDER BY id),'[]') FROM public.staff_session;"""
SEALED = "sealed-synthetic-v1"
HELPERS = (
    "m46-restore-storage.mjs",
    "m46-pdf-restore-storage.mjs",
    "m46-pdf-restore-http.mjs",
    "m46-pdf-technical-http.mjs",
)


def role_facts(sql):
    roles = query_json(sql, shared.ROLES_SQL)
    memberships = query_json(sql, shared.MEMBERS_SQL)
    settings = query_json(sql, shared.SETTINGS_SQL)
    db = query_json(sql, shared.DATABASE_SQL)
    check(
        len(roles) == len(ROLES) == 22
        and {r["name"] for r in roles} == ROLES
        and len(LOGINS) == 8,
        "unexpected PDF restore role inventory",
    )
    for r in roles:
        check(
            r["login"] == (r["name"] in LOGINS)
            and not any(
                r[k] for k in ("super", "createdb", "createrole", "replicate", "bypass")
            )
            and r["limit"] == -1
            and r["valid"] is None
            and r["config"] is None,
            "PDF restore unexpected role authority",
        )
    check(
        len(memberships) == len(MEMBERSHIPS) == 7
        and {(m["role"], m["member"]) for m in memberships} == MEMBERSHIPS,
        "unexpected PDF restore memberships",
    )
    for m in memberships:
        check(
            m["grantor"] == "postgres"
            and not m["admin"]
            and m["inherit"]
            and m["set"] == ((m["role"], m["member"]) in shared.MEMBERSHIPS),
            "PDF restore exact membership inherit/set authority",
        )
    check(
        settings
        == [
            {
                "role": "stdu_runtime",
                "database": DB,
                "config": ["TimeZone=Europe/Warsaw"],
            }
        ],
        "unexpected PDF restore database settings",
    )
    check(
        db["owner"] == "postgres"
        and db["acl"] is None
        and db["allow"]
        and not db["template"]
        and db["limit"] == -1,
        "unexpected PDF restore database identity",
    )
    return [roles, memberships, settings, db]


def assert_audit_sequence(before, after):
    # Before serving we already required exact all-sequence parity, including
    # last_value. After actual rejected CLAIM/OPEN and scoped requests, append
    # only the known immutable access-audit sequence; preserve all definition
    # fields. Any rollback may consume a sequence value without an audit row.
    old, new = before["sequences"], after["sequences"]
    check(len(old) == len(new) == 1, "unexpected access sequence inventory")
    a, b = old[0], new[0]
    check(
        a["schemaname"] == "m46"
        and a["sequencename"] == "access_event_id_seq"
        and a["increment_by"] == a["cache_size"] == 1
        and {k: v for k, v in a.items() if k != "last_value"}
        == {k: v for k, v in b.items() if k != "last_value"},
        "restored immutable audit sequence definition changed",
    )
    delta = (
        after["tables"]["m46.access_event"]["count"]
        - before["tables"]["m46.access_event"]["count"]
    )
    check(
        type(a["last_value"]) is int
        and type(b["last_value"]) is int
        and delta >= 4
        and b["last_value"] >= a["last_value"] + delta,
        "restored audit sequence did not advance for actual denied operations",
    )


def cookie_hash(value):
    check(
        re.fullmatch(r"[A-Za-z0-9_-]{43}", value), "invalid private synthetic session"
    )
    raw = base64.urlsafe_b64decode(value + "=")
    check(
        len(raw) == 32 and base64.urlsafe_b64encode(raw).decode().rstrip("=") == value,
        "invalid token encoding",
    )
    return hashlib.sha256(raw).hexdigest()


def role_passwords(sql):
    # Exact expected SCRAM principals only, never emit verifiers or passwords.
    # Fingerprints of actual salted SCRAM strings are private in-memory parity
    # witnesses; target rotation must change *every* verifier.
    data = query_json(
        sql,
        """
    SELECT coalesce(jsonb_agg(jsonb_build_object('role',rolname,
       'scram',rolpassword LIKE 'SCRAM-SHA-256$%',
       'fingerprint',encode(sha256(convert_to(rolpassword,'UTF8')),'hex'))
       ORDER BY rolname),'[]')
    FROM pg_authid WHERE rolname NOT LIKE 'pg_%' AND rolcanlogin;
    """,
    )
    check(
        {x["role"] for x in data} == {*LOGINS, "postgres"}
        and len(data) == 9
        and all(x["scram"] and HEX.fullmatch(x["fingerprint"]) for x in data),
        "unexpected SCRAM login verifier facts",
    )
    return {x["role"]: x["fingerprint"] for x in data}


class PdfRestoreTrial(shared.RestoreTrial):
    """Reuse exact resource ownership, bounded subprocess and cleanup primitives.

    New role/credential/Compose/storage logic is separate; old CSV 12-role
    functions/5-document proof and their file paths remain byte-identical.
    """

    def __init__(self, source):
        super().__init__(source)
        self.root = source.context
        self.env["M46_REPO_ROOT"] = str(self.root)
        for key in LOGINS.values():
            if "M46_RESTORE_" + key not in self.env:
                self.env["M46_RESTORE_" + key] = secrets.token_urlsafe(34)
        # Reuse source client's attested daemon/config only; no ambient proxy,
        # cloud/provider or unrelated environment variables.
        self.env.update(source.client)
        self.compose = [
            source.binary,
            "compose",
            "--project-directory",
            str(self.root),
            "-p",
            self.project,
            "-f",
            str(self.root / "infra/compose/compose.m46-pdf-restore-target.yaml"),
        ]

    def inspect_config(self):
        config = json.loads(
            cli(self.compose + ["config", "--format", "json"], env=self.env)
        )
        services, networks = config["services"], config["networks"]
        check(
            set(services) == shared.SERVICES
            and set(networks) == shared.NETS
            and not config.get("volumes"),
            "unexpected PDF target topology",
        )
        for n in networks.values():
            check(
                n["internal"] is True
                and not n.get("external")
                and n["labels"][shared.LABEL] == self.id
                and n["labels"]["com.stdu.task"] == shared.TASK,
                "PDF target network boundary",
            )
        expect_env = {
            "m46-postgres": {
                "POSTGRES_DB": DB,
                "POSTGRES_INITDB_ARGS": "--auth-host=scram-sha-256 --auth-local=trust",
                "POSTGRES_PASSWORD": self.env["M46_RESTORE_PG_PASSWORD"],
            },
            "m46-redis": {"REDIS_PASSWORD": self.env["M46_RESTORE_REDIS_PASSWORD"]},
            "m46-api": {
                "M46_ISOLATED_SCAN": "v1",
                "APP_ENV": "development",
                "NODE_ENV": "test",
                **{
                    k: SEALED
                    for k in (
                        "M46_PDF_POSITIVE",
                        "M46_PDF_EXTRACTION",
                        "M46_PDF_TECHNICAL",
                    )
                },
                "COOKIE_PROFILE": "loopback",
                "HOST": "127.0.0.1",
                "PORT": "3001",
                "STAFF_ORIGINS": "http://127.0.0.1:3000",
                "SESSION_HMAC_KEY": self.env["M46_RESTORE_SESSION_KEY"],
                "RATE_LIMIT_KEY": self.env["M46_RESTORE_RATE_KEY"],
                "STAFF_DATABASE_URL": f"postgresql://stdu_runtime:{self.env['M46_RESTORE_APP_PASSWORD']}@m46-postgres/{DB}",
                "REDIS_URL": f"redis://default:{self.env['M46_RESTORE_REDIS_PASSWORD']}@m46-redis:6379/0",
                "M46_ENGINEER_PASSWORD": self.env["M46_ENGINEER_PASSWORD"],
                "INQUIRY_PUBLIC_ENABLED": "false",
                "INQUIRY_UPLOAD_PROFILE": "MVP_SAFE",
                "FILE_STORAGE_ROOT": "/data/files",
            },
        }
        for name, s in services.items():
            check(
                s["environment"] == expect_env[name],
                "unexpected PDF target environment",
            )
            check(
                s["labels"][shared.LABEL] == self.id
                and s["labels"]["com.stdu.task"] == shared.TASK
                and not any(
                    s.get(k)
                    for k in (
                        "ports",
                        "network_mode",
                        "privileged",
                        "devices",
                        "device_requests",
                        "pid",
                        "ipc",
                        "extra_hosts",
                        "cap_add",
                    )
                ),
                "PDF target host boundary",
            )
            check(
                set(s["networks"])
                == (
                    shared.NETS
                    if name == "m46-api"
                    else {"m46-db"}
                    if name == "m46-postgres"
                    else {"m46-cache"}
                ),
                "PDF target exact private nets",
            )
            mb, pids = {
                "m46-api": (768, 96),
                "m46-postgres": (768, 96),
                "m46-redis": (128, 48),
            }[name]
            check(
                int(s["mem_limit"]) == mb * 1024**2
                and float(s["cpus"]) == 1
                and s["pids_limit"] == pids,
                "PDF target exact resource bound",
            )
            mounts = {v["target"]: v for v in s.get("volumes", [])}
            if name == "m46-api":
                check(
                    s["networks"]["m46-stream"].get("aliases") == ["m46-api-stream"]
                    and s["read_only"] is True
                    and s["cap_drop"] == ["ALL"]
                    and s["user"] == "1000:1000"
                    and s["security_opt"] == ["no-new-privileges:true"]
                    and s["command"] == ["sleep", "infinity"],
                    "PDF target API bound",
                )
                expected = {
                    "/app/" + p: str(self.root / "scripts" / p) for p in HELPERS
                }
                check(
                    set(mounts) == set(expected)
                    and all(
                        v["type"] == "bind"
                        and v["read_only"]
                        and v["source"] == expected[k]
                        for k, v in mounts.items()
                    ),
                    "PDF target exact readonly mounts",
                )
            else:
                check(not mounts, "PDF target DB/cache bind")
            image = self.source.get("image", s["image"])
            targets = {v.split(":", 1)[0] for v in s.get("tmpfs", [])} | set(mounts)
            check(
                image["Id"] == self.source.expected_images[name]
                and set(image["Config"].get("Volumes") or {}) <= targets,
                "exact source-approved image reuse",
            )
        return config

    def begin(self):
        super().begin()
        check(
            not (set(self.containers.values()) & set(self.source.containers.values())),
            "target container identity overlaps source",
        )
        for name, cid in self.containers.items():
            check(
                self.source.get("container", cid)["Image"]
                == self.source.expected_images[name],
                "fresh target image identity changed",
            )

    def provision(self, facts):
        roles, memberships, _settings, db = facts
        check(
            query_json(self.sql, shared.DATABASE_SQL) == db
            and query_json(self.sql, shared.ROLES_SQL) == [],
            "nonempty or different target DB",
        )
        statements = ["BEGIN;", "SET LOCAL password_encryption='scram-sha-256';"]
        for role in roles:
            name = role["name"]
            check(name in ROLES, "unexpected target role")
            login = name in LOGINS
            inherit = "INHERIT" if role["inherit"] else "NOINHERIT"
            secret = self.env["M46_RESTORE_" + LOGINS[name]] if login else None
            if secret:
                check(re.fullmatch(r"[A-Za-z0-9_-]{40,64}", secret), "secret format")
            statements.append(
                f"CREATE ROLE {name} {'LOGIN' if login else 'NOLOGIN'} {inherit} "
                "NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS"
                + (f" PASSWORD '{secret}'" if secret else "")
                + ";"
            )
        for m in memberships:
            setting = (
                "TRUE" if (m["role"], m["member"]) in shared.MEMBERSHIPS else "FALSE"
            )
            statements.append(
                f"GRANT {m['role']} TO {m['member']} WITH ADMIN FALSE, INHERIT TRUE, SET {setting};"
            )
        statements += [
            f"ALTER ROLE stdu_runtime IN DATABASE {DB} SET timezone TO 'Europe/Warsaw';",
            "COMMIT;",
        ]
        self.sql("\n".join(statements))
        check(role_facts(self.sql) == facts, "PDF restore role/membership facts differ")

    def tcp(self, role, statement, *, old=False, expect=0):
        self.target()
        keys = {**LOGINS, "postgres": "PG_PASSWORD"}
        key = keys[role]
        secret = (
            self.source.env["M46_" + key] if old else self.env["M46_RESTORE_" + key]
        )
        return text(
            [
                self.source.binary,
                "exec",
                "-i",
                "-e",
                "PGPASSWORD=" + secret,
                self.containers["m46-postgres"],
                "psql",
                "-X",
                "-w",
                "-h",
                "127.0.0.1",
                "-U",
                role,
                "-d",
                DB,
                "-v",
                "ON_ERROR_STOP=1",
                "-Atq",
            ],
            data=statement.encode(),
            env=self.source.client,
            expect=expect,
            timeout=20,
        )

    def verify_logins(self, source_passwords):
        target_passwords = role_passwords(self.sql)
        for role, key in {**LOGINS, "postgres": "PG_PASSWORD"}.items():
            check(
                self.env["M46_RESTORE_" + key] != self.source.env["M46_" + key]
                and target_passwords[role] != source_passwords[role],
                "rotated credential/verifier reused",
            )
            check(
                self.tcp(role, "SELECT current_user;") == role, "new TCP login refused"
            )
            self.tcp(role, "SELECT current_user;", old=True, expect=2)
            if role != "postgres":
                for rel in (
                    "m46.pdf_technical_handoff",
                    "m46.processing_grant",
                    "m46.extraction_result",
                    "m46.pdf_extraction_row_origin",
                    "m46.pdf_positive_receipt",
                ):
                    self.tcp(role, f"SELECT * FROM {rel} LIMIT 1;", expect=3)
        for group, login in NEW_MEMBERS:
            check(
                self.tcp(
                    login,
                    f"SELECT pg_has_role(current_user,'{group}','USAGE') "
                    f"AND NOT pg_has_role(current_user,'{group}','SET');",
                )
                == "t",
                "fresh actual SET FALSE membership lost",
            )
            self.tcp(login, f"SET ROLE {group};", expect=3)

    def storage(self, mode, body, expect=0):
        self.target()
        return cli(
            [
                self.source.binary,
                "exec",
                "-i",
                self.containers["m46-api"],
                "node",
                "/app/m46-pdf-restore-storage.mjs",
                mode,
            ],
            data=compact(body),
            env=self.source.client,
            expect=expect,
            timeout=50,
            limit=128 * 1024,
            stage="RESTORE_STORAGE_REJECT_CONTROL"
            if expect
            else "RESTORE_STORAGE_CAPTURE"
            if mode == "capture"
            else "RESTORE_STORAGE_WRITE",
        )

    def deny_grants(self, ids):
        for gid in ids:
            check(UUID.fullmatch(gid), "invalid exact old grant")
            for operation in ("CLAIM", "OPEN"):
                row = query_json(
                    lambda q: self.tcp("stdu_m46_pdf_processor_test", q),
                    f"""SELECT to_jsonb(x) FROM m46.pdf_step_extraction('{gid}',
                    decode('{secrets.token_hex(32)}','hex'),'{operation}','{uuid.uuid4()}') x;""",
                )
                check(
                    row
                    == {
                        "ok": False,
                        "storage_key": None,
                        "sha": None,
                        "size_bytes": None,
                        "mime": None,
                        "document_id": None,
                        "inquiry_id": None,
                        "budget_ms": None,
                        "profile": None,
                    },
                    "restored old grant acquired a descriptor or authority",
                )


def bind_committed_client(source):
    """Ensure inherited generic resource commands use the same clean, attested
    Docker client and archived checkout as the genuine source runner."""
    shared.ROOT = source.context
    original = shared.cli

    def scoped(args, *, env=None, **kw):
        check(args[0] in ("docker", source.binary), "unexpected restore command")
        if env is not None:
            extra = {k: v for k, v in env.items() if k.startswith("M46_")}
        else:
            extra = {}
        return original(
            [source.binary, *args[1:]], env={**source.client, **extra}, **kw
        )

    global cli
    cli = shared.cli = scoped


def capture(source, manifest):
    source.assert_target()
    return json.loads(
        cli(
            [
                source.binary,
                "exec",
                "-i",
                source.service("m46-api"),
                "node",
                "/app/m46-pdf-restore-storage.mjs",
                "capture",
            ],
            data=compact({"manifest": manifest}),
            env=source.client,
            limit=128 * 1024,
            timeout=50,
            stage="SOURCE_STORAGE_CAPTURE",
        )
    )


def revoke_target_sessions(restore, active_hash, revoked_hash):
    before = query_json(restore.sql, SESSION_SQL)
    live_count = sum(x["revoked"] is None for x in before)
    check(
        live_count > 0
        and restore.sql(
            f"SELECT count(*) FROM public.staff_session WHERE token_hash=decode('{active_hash}','hex') AND revoked_at IS NULL;"
        )
        == "1"
        and restore.sql(
            f"SELECT count(*) FROM public.staff_session WHERE token_hash=decode('{revoked_hash}','hex') AND revoked_at IS NOT NULL;"
        )
        == "1",
        "restored exact old active and revoked identities absent",
    )
    restore.sql("""
    BEGIN;
    WITH revoked AS (
     UPDATE public.staff_session SET revoked_at=clock_timestamp(),revocation_reason='ADMIN_REVOKE'
     WHERE revoked_at IS NULL RETURNING staff_user_id
    ), affected AS (SELECT staff_user_id,count(*)::int AS n FROM revoked GROUP BY staff_user_id)
    INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
    SELECT gen_random_uuid(),'OPERATOR','m46-synthetic-restore','staff.sessions.revoked','StaffUser',staff_user_id,
     'SUCCESS','ADMIN_REVOKE',gen_random_uuid(),jsonb_build_object('targetUserId',staff_user_id,'count',n)
    FROM affected;
    COMMIT;
    """)
    after = query_json(restore.sql, SESSION_SQL)
    check(
        len(before) == len(after)
        and restore.sql(
            "SELECT count(*) FROM public.staff_session WHERE revoked_at IS NULL;"
        )
        == "0",
        "target session inventory/revocation mismatch",
    )
    for a, b in zip(before, after, strict=True):
        check(
            a["id"] == b["id"]
            and (
                a == b
                if a["revoked"] is not None
                else b["revoked"] is not None and b["reason"] == "ADMIN_REVOKE"
            ),
            "restore changed earlier revoked session history",
        )
    check(
        restore.sql("""SELECT coalesce(sum((changes->>'count')::int),0)
       FROM public.audit_event WHERE action='staff.sessions.revoked' AND actor_kind='OPERATOR'
       AND operator_label='m46-synthetic-restore' AND reason_code='ADMIN_REVOKE' AND outcome='SUCCESS';""")
        == str(live_count),
        "actual target session revocation audit mismatch",
    )


def acceptance(source, runs, proof, expired):
    bind_committed_client(source)
    current, stale, overlap = (runs[k] for k in ("current", "stale", "overlap"))
    check(
        all(
            UUID.fullmatch(r[k])
            for r in runs.values()
            for k in ("inquiryId", "documentId", "runId")
        ),
        "invalid exact source identities",
    )
    check(
        UUID.fullmatch(expired["grantId"]) and UUID.fullmatch(expired["runId"]),
        "invalid old issued grant identity",
    )
    active_hash, revoked_hash = (
        cookie_hash(proof[k]) for k in ("activeCookie", "revokedCookie")
    )
    check(active_hash != revoked_hash, "same synthetic old session")
    check(
        source.sql(
            f"""SELECT count(*) FROM public.staff_session WHERE token_hash=decode('{active_hash}','hex')
        AND revoked_at IS NULL AND absolute_expires_at>clock_timestamp()
        AND last_seen_at+make_interval(secs=>idle_timeout_seconds)>clock_timestamp();"""
        )
        == "1"
        and source.sql(
            f"SELECT count(*) FROM public.staff_session WHERE token_hash=decode('{revoked_hash}','hex') AND revoked_at IS NOT NULL;"
        )
        == "1",
        "actual source old-session facts invalid",
    )
    end = time.monotonic() + 15
    while source.sql(QUIESCENCE) != "0":
        check(time.monotonic() < end, "source nonquiescent")
        time.sleep(0.2)
    check(
        source.processing_stopped()
        and source.sql(LIVE_LEASES) == "0"
        and source.sql("SELECT count(*) FROM m46.pdf_positive_qualified_source;")
        == "0",
        "source scanner/processor/admission not quiescent",
    )
    check(
        source.sql(f"""SELECT count(*) FROM m46.processing_grant g JOIN m46.extraction_run r ON r.grant_id=g.id
        WHERE g.id='{expired["grantId"]}' AND r.id='{expired["runId"]}'
        AND r.document_id='{current["documentId"]}' AND g.state='ISSUED' AND g.token_hash IS NULL
        AND g.expires_at<clock_timestamp() AND NOT EXISTS(SELECT 1 FROM m46.extraction_result z WHERE z.run_id=r.id);""")
        == "1",
        "source real issued grant is not actually expired",
    )
    completed = source.sql(
        f"SELECT grant_id FROM m46.extraction_run WHERE id='{current['runId']}';"
    )
    check(
        UUID.fullmatch(completed)
        and completed != expired["grantId"]
        and source.sql(
            f"SELECT count(*) FROM m46.processing_grant WHERE id='{completed}' AND state='COMPLETE' AND expires_at<clock_timestamp();"
        )
        == "1",
        "source actual old completed grant not terminal/expired",
    )
    scan_jobs = query_json(
        source.sql,
        """SELECT jsonb_agg(jsonb_build_object('id',id,'version',completed_job_version)
       ORDER BY id) FROM public.inquiry_source_document_scan_job WHERE status='COMPLETE';""",
    )
    check(
        len(scan_jobs) == 3
        and all(
            UUID.fullmatch(j["id"]) and type(j["version"]) is int and j["version"] > 0
            for j in scan_jobs
        ),
        "source exact old completed scan jobs",
    )
    current_id, stale_id = (
        proof["currentMarker"]["handoffId"],
        proof["staleProof"]["handoffId"],
    )
    check(
        UUID.fullmatch(current_id)
        and UUID.fullmatch(stale_id)
        and current_id != stale_id,
        "source exact current and stale handoffs",
    )
    check(
        query_json(
            source.sql,
            f"SELECT receipt FROM m46.pdf_technical_handoff WHERE id='{current_id}';",
        )
        == proof["currentProof"]["receipt"],
        "exact approved source receipt differs",
    )
    stale_receipt = query_json(
        source.sql,
        f"SELECT receipt FROM m46.pdf_technical_handoff WHERE id='{stale_id}';",
    )
    check(
        stale_receipt["handoffDigest"] == proof["staleProof"]["handoffDigest"],
        "source historical stale receipt differs",
    )
    roles, facts, passwords = (
        role_facts(source.sql),
        db_facts(source.sql),
        role_passwords(source.sql),
    )
    manifest = query_json(source.sql, shared.MANIFEST)
    expected = {
        (r["documentId"], r["fixture"]["sha"], r["fixture"]["size"])
        for r in runs.values()
    }
    check(
        len(manifest) == 3
        and {(m["id"], m["sha256"], m["size"]) for m in manifest} == expected,
        "source exact three actual sealed private originals",
    )
    snapshot = capture(source, manifest)
    dump = cli(
        [
            source.binary,
            "exec",
            source.service("m46-postgres"),
            "pg_dump",
            "--format=custom",
            "--no-password",
            "-U",
            "postgres",
            "-d",
            DB,
        ],
        env=source.client,
        timeout=120,
        stage="SOURCE_DATABASE_DUMP",
    )
    check(
        dump.startswith(b"PGDMP") and len(dump) > 1024,
        "actual custom source archive absent",
    )
    check(
        db_facts(source.sql) == facts
        and role_facts(source.sql) == roles
        and role_passwords(source.sql) == passwords
        and capture(source, manifest) == snapshot,
        "source changed during paired capture",
    )
    restore = PdfRestoreTrial(source)
    try:
        restore.begin()
        restore.provision(roles)
        cli(
            [
                source.binary,
                "exec",
                "-i",
                restore.containers["m46-postgres"],
                "pg_restore",
                "--exit-on-error",
                "--single-transaction",
                "--no-password",
                "-U",
                "postgres",
                "-d",
                DB,
            ],
            data=dump,
            env=source.client,
            timeout=150,
            stage="RESTORE_DATABASE_IMPORT",
        )
        check(
            role_facts(restore.sql) == roles and db_facts(restore.sql) == facts,
            "restored actual SQL rows/schema/ACL/sequence parity differs",
        )
        restore.verify_logins(passwords)
        check(
            all(
                restore.env["M46_RESTORE_" + k] != source.env["M46_" + k]
                for k in (
                    "PG_PASSWORD",
                    "REDIS_PASSWORD",
                    "SESSION_KEY",
                    "RATE_KEY",
                    *LOGINS.values(),
                )
            ),
            "source and target credentials not distinct",
        )
        check(
            query_json(restore.sql, shared.MANIFEST) == manifest,
            "restored DB original manifest differs",
        )
        # Corrupt/missing in-memory snapshots must reject before any file write.
        wrong = json.loads(compact(snapshot))
        altered = bytearray(base64.b64decode(wrong["files"][0]["bytes"]))
        check(bool(altered), "empty synthetic original")
        altered[0] ^= 1
        wrong["files"][0]["bytes"] = base64.b64encode(altered).decode()
        for bad in (wrong, {**snapshot, "files": snapshot["files"][1:]}):
            restore.storage(
                "restore", {"manifest": manifest, "snapshot": bad}, expect=1
            )
            check(
                text(
                    [
                        source.binary,
                        "exec",
                        restore.containers["m46-api"],
                        "ls",
                        "-A",
                        "/data/files",
                    ]
                )
                == "",
                "corrupt/missing pair wrote original",
            )
        check(
            restore.storage("restore", {"manifest": manifest, "snapshot": snapshot})
            == b"M46_STORAGE_RESTORED"
            and json.loads(restore.storage("capture", {"manifest": manifest}))
            == snapshot,
            "actual all three restored original bytes differ",
        )
        # Exact pre-service parity established; only target session history may
        # now be explicitly revoked/audited as a restore-only policy.
        revoke_target_sessions(restore, active_hash, revoked_hash)
        before_denials = query_json(
            restore.sql,
            "SELECT jsonb_build_object('access',(SELECT count(*) FROM m46.access_event),'extraction',(SELECT count(*) FROM m46.extraction_access_event));",
        )
        restore.deny_grants((completed, expired["grantId"]))
        after_denials = query_json(
            restore.sql,
            "SELECT jsonb_build_object('access',(SELECT count(*) FROM m46.access_event),'extraction',(SELECT count(*) FROM m46.extraction_access_event));",
        )
        check(
            after_denials == {k: v + 4 for k, v in before_denials.items()},
            "actual old complete/expired grant denials did not audit exactly four operations",
        )
        check(
            restore.sql(LIVE_LEASES) == "0"
            and restore.sql("SELECT count(*) FROM m46.pdf_positive_qualified_source;")
            == "0",
            "restore revived old live lease/qualification",
        )
        # Role-scoped actual HTTP against a fresh Nest app and Redis. No
        # processor/parser/raw credentials or peers in restored API topology.
        check(
            text(
                [
                    source.binary,
                    "exec",
                    "-i",
                    restore.containers["m46-api"],
                    "node",
                    "/app/m46-pdf-restore-http.mjs",
                    "target",
                ],
                data=compact(
                    {
                        "runs": runs,
                        "proof": proof,
                        "staleReceipt": stale_receipt,
                        "expired": expired,
                        "scanJobs": scan_jobs,
                    }
                ),
                timeout=140,
                stage="RESTORE_API_CHECK",
            ).endswith("PDF_RESTORE_HTTP_PASS"),
            "restored actual scoped PDF API verification failed",
        )
        check(
            restore.sql(LIVE_LEASES) == "0"
            and restore.sql("SELECT count(*) FROM m46.pdf_positive_qualified_source;")
            == "0"
            and restore.sql(f"""SELECT m46.pdf_retained_extraction_ok('{current["runId"]}','{current["inquiryId"]}')
                  AND m46.pdf_retained_extraction_ok('{stale["runId"]}','{stale["inquiryId"]}')
                  AND NOT m46.pdf_retained_extraction_ok('{overlap["runId"]}','{overlap["inquiryId"]}');""")
            == "t",
            "restored proof retention or corpus nonrevival changed",
        )
        after = db_facts(restore.sql)
        # Actual reads/denials append audit and auth events, but no workflow,
        # source, catalog, extraction, grant or approval history may change.
        for name, fact in facts["tables"].items():
            if name in {"public.staff_session", "public.audit_event"} or name.endswith(
                ("access_event", "workflow_event", "audit_event")
            ):
                continue
            check(
                after["tables"][name] == fact,
                "restored immutable business history altered",
            )
        check(
            after["acl"] == facts["acl"]
            and after["schema"] == facts["schema"]
            and after["functions"] == facts["functions"]
            and role_facts(restore.sql) == roles
            and json.loads(restore.storage("capture", {"manifest": manifest}))
            == snapshot,
            "restored access or paired original facts changed",
        )
        assert_audit_sequence(facts, after)
        # Independent post-restore readback of *source* proves restore didn't
        # touch source DB, original bytes, privileges or session history.
        check(
            db_facts(source.sql) == facts
            and role_facts(source.sql) == roles
            and role_passwords(source.sql) == passwords
            and capture(source, manifest) == snapshot,
            "source changed during restore",
        )
        restore.evidence.update(
            result="PASS_PAIRED_SYNTHETIC_PDF_RESTORE",
            documents=3,
            table_count=len(facts["tables"]),
            row_count=facts["rows"],
            roles=22,
            memberships=7,
            db_logins=8,
            wrong_and_missing_rejected=True,
            source_unchanged=True,
            no_live_scan_lease=True,
            no_restore_grant=True,
            old_grant_denied=True,
            expired_issued_grant_denied=True,
            revoked_session_denied=True,
            previously_active_cookie_denied=True,
            pre_restore_active_sessions_revoked=True,
            old_db_credentials_denied=True,
            roles_acl_equal=True,
            membership_set_false_preserved=True,
            m46_schema_and_public_inventory_equal=True,
            sequences_equal_before_service=True,
            exact_current_receipt=True,
            exact_physical_origins=True,
            stale_handoff_denied=True,
            overlap_warning_preserved=True,
            fresh_pdf_start_denied=True,
            l0_original_denied=True,
            private_9011_9012_denied=True,
            restored_public_creation_denied=True,
            foreign_scope_denied=True,
            role_approval_denied=True,
            old_session_replay_denied=True,
            no_new_grant_approval_receipt=True,
            immutable_history_equal=True,
            corpus_nonrevival_denied=True,
            paired_originals_equal=True,
            source_originals_unchanged=True,
            source_target_credentials_distinct=True,
        )
        source.save()
        source.observed(
            "actual fresh PDF paired full SQL/original restore; retained exact current receipt and origins, stale/overlap/expired/old sessions and L0 denied"
        )
    finally:
        try:
            restore.clean()
        except BaseException:
            restore.evidence["cleanup"] = "BLOCKED"
            source.save()
            raise
