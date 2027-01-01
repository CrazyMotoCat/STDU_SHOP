"""M3 SRC-07 same-run positive proof on one fresh, genuinely scanned synthetic file.

One format per disposable GitHub runner. The existing CSV/PDF apparatus owns and
attests infrastructure. Only fixture setup writes; the separately credentialed
browser has no write permission or visibility into setup secrets. No M4 fixture,
API role, catalog/data contract or source admission policy changes.
"""

import argparse
import base64
import hashlib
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

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
mod = importlib.util.spec_from_file_location(
    "m3_sealed", ROOT / "scripts/m46-pdf-technical-owned-run.py"
)
tech = importlib.util.module_from_spec(mod)
mod.loader.exec_module(tech)
base, dry, check, Error = tech.base, tech.dry, tech.check, tech.Error
UID, HEX = tech.UUID, re.compile("[a-f0-9]{64}")
COMMIT = re.compile("[0-9a-f]{40}")
TASK = "M3-SRC07-EXTRACTED"
READER = [
    "inquiries.read_all",
    "inquiries.documents.read",
    "specifications.read",
    "suppliers.read",
    "suppliers.offers.read",
]
WRITER = ["suppliers.write", "suppliers.offers.write"]
FILE = "scripts/m3-extracted-browser-proof.mjs"
PREP = "scripts/m3-extracted-prep.mjs"
CSV = "sku,quantity,unit\nMX17,1.125,pcs\nMX17,2.25,pcs\n"
SOURCES = {
    "csv": (
        "CSV-ASCII-1",
        "c1ca850f50bcf3f016a450d743ebe2b6817f4eac7175364231b8cb35f17acbb1",
        47,
        3,
    ),
    "pdf": (
        "PDF-TEXT-1",
        "93844899750fb6dce36cda0285bd7305e08df177775013cae727e4c8635c55d1",
        967,
        4,
    ),
}


# Snapshot the approved disposable topology before configure() alters any
# inherited module globals. These are resource identities, not claims that an
# optional legacy M4 control container was started by M3.
CSV_SERVICES = frozenset(base.SERVICES)
CSV_NETWORKS = frozenset(base.NETS)
PDF_SERVICES = frozenset(dry.GENUINE | {"m46-parser", "m46-browser"})
PDF_NETWORKS = frozenset((CSV_NETWORKS - {"m46-parse"}) | {"m46-pdf-parse"})
OBSERVER = "m3-file-browser"
SHARED_IMAGES = {
    "m46-postgres": "postgres:18.6-bookworm",
    "m46-redis": "redis:8.10.1-alpine3.23",
}
COMMON_IMAGE_ROLES = {
    "m46-api": "api",
    "m46-signatures": "clam",
    "m46-clamd": "clam",
    "m46-init": "build",
    "m46-browser": "browser",
    OBSERVER: "browser",
}
SERVICES_BY_FORMAT = {"csv": CSV_SERVICES, "pdf": PDF_SERVICES}
NETWORKS_BY_FORMAT = {"csv": CSV_NETWORKS, "pdf": PDF_NETWORKS}
IMAGE_ROLES_BY_FORMAT = {
    "csv": {
        **COMMON_IMAGE_ROLES,
        "m46-parser": "parser",
        "m46-scanner-smoke": "api",
        "m46-db-proof": "build",
        "m46-worker": "api",
        "m46-readiness": "api",
        "m46-verifier": "api",
    },
    "pdf": {
        **COMMON_IMAGE_ROLES,
        "m46-parser": "pdf-parser",
        "m46-pdf-monitor": "api",
        "m46-pdf-raw": "api",
        "m46-pdf-fixtures": "pdf",
        "m46-pdf-verifier": "pdf-positive",
    },
}
IMAGE_ID = re.compile("sha256:[a-f0-9]{64}")


def verify_resources(ledger, fmt, *, observer=True):
    containers = ledger["containers"]
    networks = ledger["networks"]
    images = ledger["images"]
    shared = ledger["shared_images"]
    project = ledger["project"]
    roles = IMAGE_ROLES_BY_FORMAT[fmt]
    tags = {role: f"{project}-{role}:trial" for role in set(roles.values())}
    expected = SERVICES_BY_FORMAT[fmt] | ({OBSERVER} if observer else set())
    check(
        set(containers) == expected
        and set(networks) == NETWORKS_BY_FORMAT[fmt]
        and set(images) == set(tags.values())
        and set(shared) == set(SHARED_IMAGES.values()),
        "incomplete exact resource inventory",
    )
    check(
        set(roles) | set(SHARED_IMAGES) == SERVICES_BY_FORMAT[fmt] | {OBSERVER},
        "resource profile mismatch",
    )
    all_ids = []
    for service, item in containers.items():
        expected_image = (
            shared[SHARED_IMAGES[service]]
            if service in SHARED_IMAGES
            else images[tags[roles[service]]]
        )
        check(
            isinstance(item, dict)
            and set(item) == {"id", "image_id"}
            and isinstance(item["id"], str)
            and HEX.fullmatch(item["id"])
            and item["image_id"] == expected_image,
            "container identity/image mismatch",
        )
        all_ids.append(item["id"])
    net_ids = list(networks.values())
    check(
        all(isinstance(x, str) and HEX.fullmatch(x) for x in net_ids)
        and len(set(all_ids + net_ids)) == len(all_ids + net_ids),
        "duplicate or invalid resource id",
    )
    image_ids = list(images.values()) + list(shared.values())
    check(
        all(isinstance(x, str) and IMAGE_ID.fullmatch(x) for x in image_ids)
        and len(set(image_ids)) == len(image_ids),
        "duplicate or invalid image identity",
    )
    if observer:
        check(
            containers[OBSERVER]["image_id"] == ledger["observer_image"],
            "observer image is not the attested browser image",
        )


def require_ids(*values):
    check(
        all(isinstance(x, str) and UID.fullmatch(x) for x in values),
        "invalid fixture identity",
    )


def blob(path):
    b = path.read_bytes()
    return hashlib.sha1(
        b"blob " + str(len(b)).encode() + b"\0" + b, usedforsecurity=False
    ).hexdigest()


def safe_exec(t, command, payload, failure, timeout=100, env=None):
    t.assert_target()
    r = subprocess.run(
        [t.binary, *command],
        input=json.dumps(payload),
        check=False,
        text=True,
        capture_output=True,
        env={**t.client, **(env or {})},
        cwd=base.ROOT,
        timeout=timeout,
    )
    if r.returncode:
        restricted = [
            line
            for line in r.stderr.splitlines()
            if re.fullmatch(
                r"M3_FILE_(?:FIXTURE|BROWSER)_FAILURE:[a-z-]+:[A-Za-z0-9_]+", line
            )
        ]
        raise Error(failure + (": " + restricted[-1] if restricted else ""))
    return r.stdout.strip()


def prep(t, mode, **fields):
    return dry.parse(
        safe_exec(
            t,
            [
                "exec",
                "-i",
                "-w",
                "/app",
                t.service("m46-api"),
                "node",
                "--input-type=module",
                "-e",
                (base.ROOT / PREP).read_text(),
            ],
            dict(mode=mode, **fields),
            "M3 fixture " + mode + " failed",
        )
    )


def generated_fixture_hash_wire(value):
    """Closed serialization contract for a hash produced by IdentityCrypto.

    This is not a password validator. The actual application verifies each
    generated hash in the isolated API before it can reach this binding step.
    Argon2 PHC parameters describe a named profile, not a positional tuple.
    """
    if not isinstance(value, str):
        return False
    match = re.fullmatch(
        r"\$argon2id\$v=19\$((?:[mpt]=[0-9]+,){2}[mpt]=[0-9]+)\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})",
        value,
    )
    if not match:
        return False
    # The fixture producer uses precisely this existing application profile;
    # require all three distinct named values in any encoded parameter order.
    if set(match[1].split(",")) != {"m=65536", "p=1", "t=3"}:
        return False
    for part in (match[2], match[3]):
        decoded = base64.b64decode(part + "=" * (-len(part) % 4), validate=True)
        if base64.b64encode(decoded).decode("ascii").rstrip("=") != part:
            return False
    return True


def identities(t):
    # Only bootstrap two ordinary application fixtures in the newly migrated, owned synthetic DB.
    # No DDL, database privilege changes, fixtures from real users, or writes to business tables.
    t.assert_target()
    reader, writer = secrets.token_urlsafe(34), secrets.token_urlsafe(34)
    hashes = prep(t, "password-fixture", reader=reader, writer=writer)
    check(
        set(hashes) == {"reader", "writer"} and reader != writer,
        "isolated credential generation failed",
    )
    statements = []
    for key, codes in [("reader", READER), ("writer", WRITER)]:
        ph = hashes[key]
        check(generated_fixture_hash_wire(ph), "unusable fixture hash")
        actor, role = uuid.uuid4(), uuid.uuid4()
        code = "m3-file-" + key
        email = code + "@example.invalid"
        requested = ",".join("'" + s + "'" for s in codes)
        statements.append(f"""
        INSERT INTO public.role(id,code,name,state) VALUES('{role}','{code}','M3 synthetic file {key}','ACTIVE');
        INSERT INTO public.role_permission(role_id,permission_id) SELECT '{role}',id FROM public.permission WHERE code IN ({requested});
        IF (SELECT count(*) FROM public.role_permission WHERE role_id='{role}') <> {len(codes)} THEN RAISE EXCEPTION 'fixture permission missing'; END IF;
        INSERT INTO public.staff_user(id,email,email_normalized,display_name,password_hash,state) VALUES('{actor}','{email}','{email}','M3 synthetic file {key}','{ph}','ACTIVE');
        INSERT INTO public.user_role(staff_user_id,role_id) VALUES('{actor}','{role}');""")
    t.sql(
        "BEGIN; DO $m3$ BEGIN IF current_database()<>'stdu_m46_isolated' OR current_user<>'postgres' OR NOT EXISTS(SELECT 1 FROM public.staff_user WHERE email='m46-engineer@example.invalid') OR EXISTS(SELECT 1 FROM public.supplier_offer) OR EXISTS(SELECT 1 FROM public.catalog_product) THEN RAISE EXCEPTION 'not fresh synthetic fixture'; END IF;"
        + " ".join(statements)
        + " END $m3$; COMMIT;"
    )
    return reader, writer


def boot(t, fmt):
    starts = [
        "m46-postgres",
        "m46-redis",
        "m46-signatures",
        "m46-pdf-fixtures" if fmt == "pdf" else "m46-parser",
    ]
    t.start(*starts)
    t.healthy("m46-postgres", 75)
    if fmt == "csv":
        t.healthy("m46-parser", 50)
    t.start("m46-init")
    t.finish("m46-init", 250)
    t.finish("m46-signatures", 420)
    t.start("m46-clamd")
    t.healthy("m46-clamd", 180)
    if fmt == "csv":
        t.start("m46-readiness", "m46-verifier", "m46-api")
        t.wait_sql(
            "SELECT count(*) FROM m46.scanner_status WHERE singleton AND ready AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();",
            "1",
            timeout=40,
            description="actual CSV scanner readiness",
        )
    else:
        t.finish("m46-pdf-fixtures", 30)
        t.start(
            "m46-api",
            "m46-pdf-monitor",
            "m46-pdf-raw",
            "m46-pdf-verifier",
            "m46-parser",
        )
        t.attest()
        t.parser_ready()
        t.wait_sql(
            "SELECT count(*) FROM m46.pdf_positive_health WHERE singleton AND ready AND observed_at BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp();",
            "1",
            timeout=40,
            description="actual positive PDF scanner readiness",
        )
    dry.PdfTrial.wait_ready_api(t)


def positive_csv(t):
    guest = prep(t, "upload-csv")
    check(
        set(guest) == {"reference", "intentId"}
        and dry.REF.fullmatch(guest["reference"]),
        "unknown guest receipt",
    )
    require_ids(guest["intentId"])
    r = dry.parse(
        t.sql(
            f"SELECT jsonb_build_object('inquiryId',i.id,'documentId',d.id,'sha',encode(d.sha256,'hex'),'size',d.size_bytes,'state',d.safety_state) FROM public.inquiry i JOIN public.inquiry_source_document d ON d.inquiry_id=i.id WHERE i.public_reference='{guest['reference']}' AND d.upload_intent_id='{guest['intentId']}';"
        )
    )
    i, d = r["inquiryId"], r["documentId"]
    require_ids(i, d)
    check(
        (r["sha"], r["size"], r["state"]) == (SOURCES["csv"][1], 47, "QUARANTINED"),
        "wrong CSV quarantine receipt",
    )
    prep(t, "assign", inquiryId=i)
    t.verify_scan(d, CSV)
    run = prep(t, "extract-csv", inquiryId=i, documentId=d)["runId"]
    require_ids(run)
    return {"inquiryId": i, "documentId": d, "runId": run}


def positive_pdf(t):
    generated = dry.parse(
        base.run(["docker", "logs", t.service("m46-pdf-fixtures")]), 131072
    )
    t.validate_generated(
        generated
    )  # includes the profile manifest; upload only the exact 2-page recipe.
    f = generated[0]
    check(
        (f["pages"], f["size"], f["sha"]) == (2, 967, SOURCES["pdf"][1]),
        "exact PDF recipe missing",
    )
    identity = t.upload(f)
    i, d = identity["inquiryId"], identity["documentId"]
    require_ids(i, d)
    prep(t, "assign", inquiryId=i)
    receipt = t.raw_verifier(d)
    t.readback(f, identity, receipt)
    t.current_qualified(d, f)
    pr = dry.parse(
        t.sql(
            f"SELECT jsonb_build_object('receiptSha',encode(q.receipt_sha,'hex'),'manifestSha',encode(v.manifest_sha,'hex')) FROM m46.pdf_positive_qualified_source q JOIN m46.pdf_positive_verifier_evidence v USING(job_id,job_version) WHERE q.document_id='{d}';"
        )
    )
    check(
        set(pr) == {"receiptSha", "manifestSha"}
        and all(HEX.fullmatch(v) for v in pr.values()),
        "no exact scan/decoded-stream verification",
    )
    item = {
        **identity,
        **pr,
        "fixture": {k: f[k] for k in ("pages", "size", "sha", "manifest")},
    }
    extracted = t.http_technical(item, "extract-before-stop", 90)
    check(
        set(extracted) == {"run", "key"}
        and {k: v for k, v in extracted["run"].items() if k != "runId"} == item,
        "PDF scoped run changed",
    )
    run = extracted["run"]["runId"]
    require_ids(run)
    t.owner_result(run, extracted["key"], item, f)
    # Only retained M4 reads are needed below. Stop processing, not the DB/API.
    t.assert_target()
    base.run(
        [
            "docker",
            "stop",
            "-t",
            "5",
            *[
                t.service(x)
                for x in (
                    "m46-parser",
                    "m46-pdf-monitor",
                    "m46-pdf-raw",
                    "m46-pdf-verifier",
                    "m46-clamd",
                )
            ],
        ],
        timeout=45,
    )
    check(t.processing_stopped(), "PDF processing not stopped")
    t.wait_sql(
        "SELECT count(*) FROM m46.pdf_positive_qualified_source;",
        "0",
        timeout=20,
        description="live PDF scan qualification expires",
    )
    t.retained(extracted["run"], True)
    return {"inquiryId": i, "documentId": d, "runId": run}


def compare_snapshot(t, f):
    """Independent observer: only retained business rows, NEVER audit/session/timestamp counters."""
    fmt = f["format"]
    i, d, r, p = [f[k] for k in ("inquiryId", "documentId", "runId", "planId")]
    require_ids(i, d, r, p)
    for o in f["offers"]:
        require_ids(o["id"], o["revisionId"])
    profile, sha, size, ordinal = SOURCES[fmt]
    amount = [("CNY", "14.25"), ("RUB", "980")]
    expected = []
    for o, (cur, price) in zip(f["offers"], amount, strict=True):
        check(o["currency"] == cur, "unexpected offer setup order")
        expected.append((o["id"], o["revisionId"], cur, price))
    # All rows are from one wholly disposable run. Hash a deterministic ordering
    # inside PostgreSQL so private fields never leave that database. No audit, scan
    # heartbeat, or session tables here: legitimate reads may append to them.
    tables = [
        "public.inquiry",
        "public.inquiry_line",
        "public.inquiry_comment",
        "public.inquiry_command_idempotency",
        "public.inquiry_source_document",
        "public.supplier",
        "public.supplier_revision",
        "public.supplier_offer",
        "public.supplier_offer_revision",
        "public.supplier_command_idempotency",
        "public.product_match_proposal",
        "public.brand",
        "public.category",
        "public.catalog_product",
        "public.catalog_product_revision",
        "m46.processing_grant",
        "m46.extraction_run",
        "m46.extraction_result",
        "m46.extraction_candidate",
        "m46.match_plan",
        "m46.match_decision",
        "m46.duplicate_group",
        "m46.duplicate_member",
        "m46.technical_revision",
        "m46.technical_event",
    ]
    tables += (
        [
            "m46.pdf_extraction_binding",
            "m46.pdf_extraction_row_origin",
            "m46.pdf_technical_handoff",
        ]
        if fmt == "pdf"
        else ["m46.technical_handoff"]
    )
    inventory = ",".join(
        f"(SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(b) ORDER BY to_jsonb(b)::text COLLATE \"C\"),'[]'::jsonb)::text,'UTF8')),'hex') FROM {table} AS b)"
        for table in tables
    )
    grant_profile = "g.profile=r.profile" if fmt == "pdf" else "g.mime='text/csv'"
    facts = dry.parse(
        t.sql(f"""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
      SELECT jsonb_build_object('chain',r.id='{r}' AND r.inquiry_id='{i}' AND r.document_id='{d}' AND r.profile='{profile}' AND g.state='COMPLETE' AND {grant_profile} AND g.inquiry_version=i.version AND p.inquiry_version=i.version AND g.size_bytes=r.size_bytes AND g.job_version=r.job_version AND g.scan_fingerprint=r.scan_fingerprint AND g.inquiry_id=r.inquiry_id AND g.document_id=r.document_id AND g.job_id=r.job_id AND g.sha=r.sha AND d.sha256=r.sha AND encode(r.sha,'hex')='{sha}' AND r.size_bytes={size} AND d.safety_state='CLEAN' AND r.size_bytes=d.size_bytes AND z.candidate_count={ordinal} AND p.id='{p}' AND p.number=1 AND p.id=(SELECT id FROM m46.match_plan WHERE run_id=r.id ORDER BY number DESC LIMIT 1),
        'cat',(SELECT count(*) FROM public.catalog_product), 'proposals',(SELECT count(*) FROM public.product_match_proposal),
        'offerHeads',(SELECT jsonb_agg(jsonb_build_array(o.id,rev.id,rev.currency,trim_scale(rev.purchase_cost)::text,o.version,o.current_match_proposal_id,rev.original_part_number,rev.modification_evidence,rev.lead_time_text,to_char(rev.source_observed_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US'),to_char(rev.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')) ORDER BY rev.currency) FROM public.supplier_offer o JOIN public.supplier_offer_revision rev ON o.current_revision_id=rev.id AND o.id=rev.offer_id),
        'suppliers',(SELECT count(DISTINCT supplier_id) FROM public.supplier_offer), 'offerRevisions',(SELECT count(*) FROM public.supplier_offer_revision), 'plans',(SELECT count(*) FROM m46.match_plan WHERE run_id=r.id),
        'technical',(SELECT count(*) FROM m46.technical_revision WHERE run_id=r.id), 'decisions',(SELECT count(*) FROM m46.match_decision WHERE run_id=r.id),
        'source',jsonb_build_array(i.version,i.status,i.assigned_manager_user_id,i.assigned_engineer_user_id,encode(z.digest,'hex'),encode(c.digest,'hex'),encode(p.digest,'hex'),c.ordinal,c.row_start,c.row_end,c.page,c.candidate->'parsed_fields',p.catalog_snapshot),
        'retainedInventory',jsonb_build_array({inventory}), 'scopeRows', jsonb_build_array((SELECT count(*) FROM public.inquiry),(SELECT count(*) FROM public.inquiry_line),(SELECT count(*) FROM public.inquiry_source_document),(SELECT count(*) FROM m46.extraction_run),(SELECT count(*) FROM m46.processing_grant)))
      FROM m46.extraction_run r JOIN m46.processing_grant g ON g.id=r.grant_id JOIN public.inquiry_source_document d ON d.id=r.document_id JOIN public.inquiry i ON i.id=d.inquiry_id JOIN m46.extraction_result z ON z.run_id=r.id JOIN m46.extraction_candidate c ON c.run_id=r.id AND c.ordinal={ordinal} JOIN m46.match_plan p ON p.run_id=r.id AND p.id='{p}' WHERE r.id='{r}'; COMMIT;""")
    )
    check(
        facts["chain"] is True
        and facts["cat"]
        == facts["proposals"]
        == facts["technical"]
        == facts["decisions"]
        == 0
        and facts["offerRevisions"] == facts["suppliers"] == 2
        and facts["plans"] == 1,
        "business state or file provenance invalid",
    )
    sku = "MX17" if fmt == "csv" else "MX18-0"
    want = [
        [
            *expected[0],
            1,
            None,
            sku,
            "CONFIRMED_NONE",
            "5 дней",
            "2021-01-02 03:04:05.123456",
            "2099-12-01 00:00:00",
        ],
        [
            *expected[1],
            1,
            None,
            sku,
            "CONFIRMED_NONE",
            None,
            "2021-01-02 03:04:05.123456",
            "2022-01-02 00:00:00",
        ],
    ]
    check(
        facts["offerHeads"] == want
        and facts["scopeRows"] == [1, 1, 1, 1, 1]
        and facts["source"][7:11]
        == [
            ordinal,
            3 if fmt == "csv" else 2,
            3 if fmt == "csv" else 2,
            None if fmt == "csv" else 2,
        ]
        and facts["source"][11]
        == {
            "sku": sku,
            "name": None,
            "unit": "pcs",
            "notes": None,
            "quantity_decimal": "2.25" if fmt == "csv" else "2.125",
        }
        and facts["source"][12]["snapshot"]["records"] == [],
        "unexpected durable offer/line facts",
    )
    return dry.digest(dry.canonical(facts))


def observer(t, f, password):
    # The original M4 engineer browser remains CREATED and never starts. Reuse its
    # exact UI image, not its engineer credential. A separately attested M3 container
    # has only a read-only mount of the ONE committed observer and the private web net.
    name = "m3-file-browser"
    image = t.images[t.owned_tags["BROWSER"]]
    net = t.project + "_m46-web"
    src = base.ROOT / FILE
    path = "/repo/" + FILE
    proof_blob = blob(src)
    opts = {
        "image": t.owned_tags["BROWSER"],
        "command": ["sleep", "infinity"],
        "user": "1000:1000",
        "read_only": True,
        "cap_drop": ["ALL"],
        "security_opt": ["no-new-privileges:true"],
        "ipc": "private",
        "pids_limit": 192,
        "mem_limit": "3g",
        "shm_size": "1g",
        "cpus": 2,
        "networks": ["m46-web"],
        "tmpfs": [
            "/tmp:rw,noexec,nosuid,nodev,size=512m,mode=1777",
            "/repo/apps/web/.next/standalone/apps/web/.next/cache:rw,noexec,nosuid,nodev,size=64m,uid=1000,gid=1000",
        ],
        "volumes": [
            {
                "type": "bind",
                "source": str(src),
                "target": path,
                "read_only": True,
                "bind": {"create_host_path": False},
            }
        ],
        "labels": {base.LABEL: t.id, "com.stdu.task": TASK},
    }
    overlay = t.scratch / "observer.json"
    overlay.write_text(
        json.dumps(
            {
                "services": {name: opts},
                "networks": {"m46-web": {"name": net, "external": True}},
            }
        )
    )
    cmd = [
        "docker",
        "compose",
        "--project-directory",
        str(base.ROOT),
        "-p",
        t.project,
        "-f",
        str(overlay),
    ]
    check(
        t.get("container", t.service("m46-browser"))["State"]["Status"] == "created",
        "original engineer browser must never start",
    )
    check(
        t.get("image", opts["image"])["Id"] == image
        and t.get("network", t.networks["m46-web"])["Name"] == net,
        "observer image/network changed",
    )
    t.assert_target()
    base.SERVICES.add(
        name
    )  # allow just this named resource in existing exact-ID ledger reconciliation
    t.intent(
        "compose-create-observer",
        {
            "service": name,
            "existing_internal_network": t.networks["m46-web"],
            "image_id": image,
            "observer_blob": proof_blob,
        },
    )
    base.run(cmd + ["create", "--no-build", "--pull", "never", name], timeout=45)
    t.collect()
    cid = t.service(name)
    x = t.get("container", cid)
    h = x["HostConfig"]
    env = x["Config"]["Env"]
    labels = x["Config"]["Labels"]
    check(
        x["Image"] == image
        and x["Config"]["User"] == "1000:1000"
        and labels.get("com.stdu.task") == TASK
        and labels.get(base.LABEL) == t.id
        and set(env) == set(t.get("image", image)["Config"]["Env"])
        and not any(
            re.match(r"(M46_|M3_|.*(?:DATABASE_URL|PASSWORD|TOKEN|SECRET|KEY)=)", k)
            for k in env
        )
        and h.get("ReadonlyRootfs")
        and h.get("CapDrop") == ["ALL"]
        and not h.get("CapAdd")
        and h["SecurityOpt"] == ["no-new-privileges:true"]
        and not h.get("Privileged")
        and not h.get("PortBindings")
        and not h.get("DeviceRequests")
        and not h.get("Devices")
        and not h.get("PidMode")
        and h["IpcMode"] == "private"
        and h["NetworkMode"] == net
        and set(x["NetworkSettings"]["Networks"]) == {net}
        and h["Memory"] == 3 * 1024**3
        and h["ShmSize"] == 1024**3
        and h["NanoCpus"] == 2_000_000_000
        and h["PidsLimit"] == 192
        and h["Tmpfs"] == dict(item.split(":", 1) for item in opts["tmpfs"]),
        "observer credential/resource boundary mismatch",
    )
    mounts = [
        (m.get("Source"), m["Destination"], m.get("RW"))
        for m in x["Mounts"]
        if m["Type"] == "bind"
    ]
    check(
        mounts == [(str(src), path, False)]
        and all(m["Type"] in ("bind", "tmpfs") for m in x["Mounts"]),
        "observer source or data mount mismatch",
    )
    t.start(name)
    network = t.get("network", t.networks["m46-web"])
    check(
        network["Internal"]
        and set(network["Containers"]) == {cid, t.service("m46-api")},
        "observer network not exclusive",
    )
    relay_source = "import {startBrowserRelay} from '/app/m46-browser-relay.mjs';const close=await startBrowserRelay('api');console.log('READY');await new Promise(r=>{process.once('SIGTERM',r);process.once('SIGINT',r)});await close();"
    with (t.scratch / "m3-private-relay.log").open("x+b") as out:
        relay = subprocess.Popen(
            [
                t.binary,
                "exec",
                t.service("m46-api"),
                "node",
                "--input-type=module",
                "-e",
                relay_source,
            ],
            stdout=out,
            stderr=out,
            env=t.client,
            cwd=base.ROOT,
        )
        try:
            end = time.monotonic() + 15
            while time.monotonic() < end:
                check(relay.poll() is None, "private relay exited")
                out.seek(0)
                if b"READY" in out.read().splitlines():
                    break
                time.sleep(0.15)
            else:
                raise Error("private relay timeout")
            value = safe_exec(
                t,
                ["exec", "-i", "-e", "M3_FILE_READER_PASSWORD", cid, "node", path],
                f,
                "isolated Chromium comparison failed",
                timeout=200,
                env={"M3_FILE_READER_PASSWORD": password},
            )
        finally:
            if relay.poll() is None:
                relay.terminate()
                try:
                    relay.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    relay.kill()
                    relay.wait(timeout=5)
    marker = "M3_FILE_BROWSER_OBSERVED:"
    check(
        len(value.splitlines()) == 1 and value.startswith(marker),
        "missing unique browser observation",
    )
    browser = dry.parse(value[len(marker) :])
    require_browser(browser, f["format"])
    t.ledger.update(browser=browser, observer_blob=proof_blob, observer_image=image)
    t.save()


def require_browser(b, fmt):
    check(
        isinstance(b, dict)
        and set(b) == {"format", "ordinal", "offers", "currencies", "businessWrites"}
        and b["format"] == fmt
        and type(b["ordinal"]) is int
        and b["ordinal"] == SOURCES[fmt][3]
        and type(b["offers"]) is int
        and b["offers"] == 2
        and b["currencies"] == ["CNY", "RUB"]
        and type(b["businessWrites"]) is int
        and b["businessWrites"] == 0,
        "invalid actual browser observation",
    )


def verify(value, fmt, commit):
    check(
        COMMIT.fullmatch(commit)
        and value.get("source_commit") == commit
        and value.get("task") == TASK
        and value.get("format") == fmt
        and value.get("marker") == f"M3_FILE_RUNTIME_PASS:{fmt}:{commit}"
        and value.get("result") == "GENUINE_SYNTHETIC_END_TO_END"
        and value.get("cleanup") == "CONFIRMED"
        and value.get("residual") == []
        and value.get("volumes") == []
        and value.get("retained")
        and re.fullmatch("[a-f0-9]{32}", value["run"])
        and value.get("project") == "stdu-m46-" + value["run"]
        and value.get("daemon")
        and value.get("endpoint", "").startswith("unix:///")
        and value.get("source_receipt") == list(SOURCES[fmt])
        and HEX.fullmatch(value["pre_business_sha256"])
        and value["pre_business_sha256"] == value["post_business_sha256"],
        "incomplete M3 synthetic runtime/cleanup ledger",
    )
    require_browser(value["browser"], fmt)
    keys = ("inquiryId", "documentId", "runId", "planId")
    f = value["fixture"]
    check(
        set(f) == {"format", "offers", *keys}
        and f["format"] == fmt
        and len(f["offers"]) == 2,
        "missing scope",
    )
    require_ids(
        *[f[k] for k in keys],
        *[o[k] for o in f["offers"] for k in ("id", "revisionId")],
    )
    check(
        [o["currency"] for o in f["offers"]] == ["CNY", "RUB"], "offer receipt missing"
    )
    verify_resources(value, fmt)
    check(
        COMMIT.fullmatch(value["observer_blob"])
        and COMMIT.fullmatch(value["prep_blob"]),
        "observer identity missing",
    )
    for key, file in [("observer_blob", FILE), ("prep_blob", PREP)]:
        expected = subprocess.check_output(
            ["git", "rev-parse", commit + ":" + file], cwd=ROOT, text=True
        ).strip()
        check(value[key] == expected, "fixture/observer not from exact commit")
    return True


def configure(fmt, context, scratch):
    base.ROOT = context
    base.TASK = TASK
    if fmt == "pdf":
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
        base.SERVICES = set(PDF_SERVICES)
        base.NETS = set(PDF_NETWORKS)
        base.FILES = [
            context / "infra/isolated-clam/compose.yaml",
            context / "infra/compose/compose.m46-ci-overrides.yaml",
            context / "infra/compose/compose.m46-pdf-technical.yaml",
        ]
    else:
        base.SERVICES = set(CSV_SERVICES)
        base.NETS = set(CSV_NETWORKS)
        base.FILES = [
            context / "infra/isolated-clam/compose.yaml",
            context / "infra/compose/compose.m46-admission.yaml",
            context / "infra/compose/compose.m46-ci-overrides.yaml",
        ]
    # A new owner label on the existing isolated scaffold. CSV starts ordinary
    # Nest only: never execute another lane's catalog-publishing fixture driver.
    parts = {
        name: {"labels": {"com.stdu.task": TASK}} for name in sorted(base.SERVICES)
    }
    if fmt == "csv":
        parts["m46-api"]["command"] = ["node", "dist/main.js"]
    overlay = scratch / "m3-ownership.json"
    overlay.write_text(
        json.dumps(
            {
                "services": parts,
                "networks": {
                    name: {"labels": {"com.stdu.task": TASK}}
                    for name in sorted(base.NETS)
                },
            }
        )
    )
    base.FILES.append(overlay)


class CsvTrial(base.Trial):
    def __init__(self, client, binary):
        self.client, self.binary = client, binary
        super().__init__()


def run(fmt):
    check(
        (
            os.getenv("GITHUB_ACTIONS") == "true"
            and os.getenv("RUNNER_ENVIRONMENT") == "github-hosted"
        )
        or os.getenv("M46_DISPOSABLE_VM") == "isolated-synthetic-only",
        "requires expressly selected disposable test VM or GitHub-hosted runner",
    )
    scratch = Path(
        tempfile.mkdtemp(prefix="stdu-m3-source-", dir=os.getenv("RUNNER_TEMP"))
    )
    client, binary = dry.establish_client(scratch)
    context, rev = dry.committed_source(scratch)
    if os.getenv("GITHUB_ACTIONS") == "true":
        check(os.getenv("GITHUB_SHA") == rev, "checkout differs from current candidate")
    configure(fmt, context, scratch)
    t = (
        tech.TechnicalTrial(client, binary, rev, "genuine")
        if fmt == "pdf"
        else CsvTrial(client, binary)
    )
    t.ledger.update(
        format=fmt,
        source_commit=rev,
        evidence="M3_GENUINE_FILE_COMPARISON_ONLY",
        prep_blob=blob(context / PREP),
    )
    t.save()

    def interrupted(*_):
        raise Error("M3 file trial interrupted")

    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, interrupted)
    try:
        t.begin()
        # Bind every registered container to the intended owned or shared image
        # before running any code; shared base images are recorded, not owned.
        t.ledger["shared_images"] = {
            name: t.get("image", name)["Id"] for name in SHARED_IMAGES.values()
        }
        verify_resources(t.ledger, fmt, observer=False)
        t.save()
        t.assert_target()
        check(
            t.get("container", t.service("m46-api"))["Config"]["Cmd"]
            == ["node", "dist/main.js"],
            "ordinary API start required",
        )
        boot(t, fmt)
        reader, writer = identities(t)
        f = {"format": fmt, **(positive_pdf(t) if fmt == "pdf" else positive_csv(t))}
        f.update(
            prep(t, "plan", format=fmt, inquiryId=f["inquiryId"], runId=f["runId"])
        )
        f.update(prep(t, "offers", format=fmt, writer=writer))
        before = compare_snapshot(t, f)
        t.ledger.update(
            fixture=f, source_receipt=list(SOURCES[fmt]), pre_business_sha256=before
        )
        t.save()
        observer(t, f, reader)
        after = compare_snapshot(t, f)
        check(after == before, "read-only comparison changed business rows")
        t.ledger.update(
            post_business_sha256=after, result="GENUINE_SYNTHETIC_END_TO_END"
        )
        t.save()
    finally:
        try:
            t.clean()
        except BaseException:
            t.ledger["cleanup"] = "BLOCKED"
            t.save()
            raise
        finally:
            print("M3_FILE_RESOURCE_LEDGER:" + str(t.ledger_path), flush=True)
    t.ledger["marker"] = "M3_FILE_RUNTIME_PASS:" + fmt + ":" + rev
    verify(t.ledger, fmt, rev)
    t.save()
    print(t.ledger["marker"], flush=True)


def main():
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument("--format", choices=("csv", "pdf"), required=True)
    a.add_argument("--verify-ledger", type=Path)
    a.add_argument("--commit")
    args = a.parse_args()
    if args.verify_ledger:
        check(
            args.commit
            and not args.verify_ledger.is_symlink()
            and args.verify_ledger.is_file()
            and args.verify_ledger.stat().st_size <= 1_000_000,
            "invalid ledger target",
        )
        verify(
            dry.parse(args.verify_ledger.read_text(), 1_000_000),
            args.format,
            args.commit,
        )
        print("M3_FILE_LEDGER_VERIFIED:" + args.format + ":" + args.commit)
    else:
        check(not args.commit, "--commit applies only to ledger verification")
        run(args.format)


if __name__ == "__main__":
    try:
        main()
    except (
        Error,
        OSError,
        ValueError,
        TypeError,
        KeyError,
        AssertionError,
        subprocess.SubprocessError,
    ) as e:
        print(
            "M3 file trial failed: "
            + (str(e) if isinstance(e, Error) else type(e).__name__),
            file=sys.stderr,
            flush=True,
        )
        sys.exit(1)
