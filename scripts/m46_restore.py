"""Paired synthetic database/private-file restore, called by the owned M46 runner.

No production input, no retained volume, no dump artifact/log of originals or
credentials. The source must already be stopped at the explicitly quiesced
application marker while its private tmpfs stays alive. No migrations are
applied to the target: actual custom-format restore preserves object owners and
ACLs with distinct new disposable database login secrets.
"""

import base64
import hashlib
import json
import os
import re
import secrets
import selectors
import subprocess
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROLES = {
    "stdu_runtime",
    "stdu_catalog_document_scanner",
    "stdu_scan_migration_owner",
    "stdu_scan_worker",
    "stdu_scan_operator",
    "stdu_m46_verifier",
    "stdu_m46_admission_owner",
    "stdu_m46_processor",
    "stdu_m46_persistence_owner",
    "stdu_m46_scan_test",
    "stdu_m46_verifier_test",
    "stdu_m46_processor_test",
}
LOGINS = {
    "stdu_runtime": "APP_PASSWORD",
    "stdu_m46_scan_test": "SCANNER_PASSWORD",
    "stdu_m46_verifier_test": "VERIFIER_PASSWORD",
    "stdu_m46_processor_test": "PROCESSOR_PASSWORD",
}
MEMBERSHIPS = {
    ("stdu_scan_worker", "stdu_m46_scan_test"),
    ("stdu_m46_verifier", "stdu_m46_verifier_test"),
    ("stdu_m46_processor", "stdu_m46_processor_test"),
}
SERVICES = {"m46-postgres", "m46-redis", "m46-api"}
NETS = {"m46-db", "m46-cache", "m46-stream"}
LABEL = "com.stdu.run"
TASK = "M4.6.6-restore"
DB = "stdu_m46_isolated"
HEX = re.compile(r"[0-9a-f]{64}")
UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
IDENT = re.compile(r"[a-z_][a-z0-9_]{0,62}")
MAX_DUMP = 32 * 1024 * 1024
CLI_STAGES = {
    "SOURCE_STORAGE_CAPTURE",
    "SOURCE_DATABASE_DUMP",
    "RESTORE_DATABASE_IMPORT",
    "RESTORE_STORAGE_REJECT_CONTROL",
    "RESTORE_STORAGE_WRITE",
    "RESTORE_STORAGE_CAPTURE",
    "RESTORE_API_CHECK",
}


def check(ok, stage):
    if not ok:
        raise RuntimeError("M46 restore: " + stage)


def cli(args, *, data=None, env=None, timeout=30, expect=0, limit=MAX_DUMP, stage=None):
    # Concurrent bounded pipe I/O; no post-hoc limit after collecting an
    # arbitrarily large dump/stdout/stderr. Child CLI is always reaped.
    check(stage is None or stage in CLI_STAGES, "invalid CLI stage")
    check(data is None or len(data) <= MAX_DUMP, "input bound")
    p = subprocess.Popen(
        args,
        cwd=ROOT,
        env=env,
        stdin=subprocess.PIPE if data is not None else subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    out, err = bytearray(), bytearray()
    sent = 0
    deadline = time.monotonic() + timeout
    try:
        with selectors.DefaultSelector() as selector:
            for stream, label in ((p.stdout, "out"), (p.stderr, "err")):
                os.set_blocking(stream.fileno(), False)
                selector.register(stream, selectors.EVENT_READ, label)
            if p.stdin:
                os.set_blocking(p.stdin.fileno(), False)
                if data:
                    selector.register(p.stdin, selectors.EVENT_WRITE, "in")
                else:
                    p.stdin.close()
            while selector.get_map():
                remaining = deadline - time.monotonic()
                check(remaining > 0, "CLI deadline")
                for key, _ in selector.select(remaining):
                    f, label = key.fileobj, key.data
                    if label == "in":
                        try:
                            sent += os.write(f.fileno(), data[sent : sent + 65536])
                        except BrokenPipeError:
                            selector.unregister(f)
                            f.close()
                            continue
                        except BlockingIOError:
                            continue
                        if sent == len(data):
                            selector.unregister(f)
                            f.close()
                    else:
                        try:
                            chunk = os.read(f.fileno(), 65536)
                        except BlockingIOError:
                            continue
                        if not chunk:
                            selector.unregister(f)
                            f.close()
                            continue
                        target = out if label == "out" else err
                        check(len(target) + len(chunk) <= limit, "output bound")
                        target.extend(chunk)
        exit_code = p.wait(timeout=max(0.1, deadline - time.monotonic()))
        if exit_code != expect:
            # Exact safe category/stage/line diagnostics from the restored API
            # test only, never raw request/SQL/credentials or private content.
            if args[-1] == "/app/m46-restore-check.mjs":
                safe = [
                    x
                    for x in err.decode("utf-8", errors="replace").splitlines()
                    if re.fullmatch(
                        r"M46_RESTORE_HTTP_FAILURE:[A-Za-z0-9 ,:_-]{1,125}", x
                    )
                ]
                if safe:
                    print(safe[-1], flush=True)
            if stage in {
                "SOURCE_STORAGE_CAPTURE",
                "RESTORE_STORAGE_WRITE",
                "RESTORE_STORAGE_CAPTURE",
                "RESTORE_STORAGE_REJECT_CONTROL",
            }:
                allowed = r"M46_STORAGE_REJECTED:(?:BOUNDARY|MANIFEST|ROOT_MODE|ROOT_INVENTORY|QUARANTINE_MODE|FILE_INVENTORY|FILE_INTEGRITY)"
                safe = [
                    x
                    for x in err.decode("utf-8", errors="replace").splitlines()
                    if re.fullmatch(allowed, x)
                ]
                if safe:
                    print(safe[-1], flush=True)
            check(
                False,
                f"{stage} exit {exit_code}"
                if stage
                else f"{Path(args[0]).name} {args[1]} failed",
            )
        if expect == 0 and data is not None:
            check(sent == len(data), "partial input")
        return bytes(out)
    finally:
        if p.poll() is None:
            p.terminate()
            try:
                p.wait(timeout=3)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait(timeout=3)
        for f in (p.stdin, p.stdout, p.stderr):
            if f and not f.closed:
                f.close()


def text(args, **kw):
    return cli(args, **kw).decode().strip()


def compact(value):
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode()


def query_json(sql, query):
    return json.loads(sql(query))


MANIFEST = """
SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'key',storage_key,
'size',size_bytes,'sha256',encode(sha256,'hex')) ORDER BY id),'[]')
FROM public.inquiry_source_document;
"""
ROLES_SQL = """
SELECT coalesce(jsonb_agg(jsonb_build_object(
'name',rolname,'inherit',rolinherit,'login',rolcanlogin,'super',rolsuper,
'createdb',rolcreatedb,'createrole',rolcreaterole,'replicate',rolreplication,
'bypass',rolbypassrls,'limit',rolconnlimit,'valid',rolvaliduntil,
'config',rolconfig) ORDER BY rolname),'[]')
FROM pg_roles WHERE rolname NOT LIKE 'pg_%' AND rolname<>'postgres';
"""
MEMBERS_SQL = """
SELECT coalesce(jsonb_agg(jsonb_build_object('role',r.rolname,'member',m.rolname,
'grantor',g.rolname,'admin',a.admin_option,'inherit',a.inherit_option,'set',a.set_option)
ORDER BY r.rolname,m.rolname,g.rolname),'[]')
FROM pg_auth_members a JOIN pg_roles r ON r.oid=a.roleid
JOIN pg_roles m ON m.oid=a.member JOIN pg_roles g ON g.oid=a.grantor
WHERE r.rolname NOT LIKE 'pg_%' OR m.rolname NOT LIKE 'pg_%';
"""
SETTINGS_SQL = f"""
SELECT coalesce(jsonb_agg(jsonb_build_object('role',r.rolname,'database',d.datname,
'config',s.setconfig) ORDER BY r.rolname,d.datname),'[]')
FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid=s.setrole
LEFT JOIN pg_database d ON d.oid=s.setdatabase
WHERE d.datname='{DB}' OR r.rolname LIKE 'stdu_%';
"""
DATABASE_SQL = f"""
SELECT jsonb_build_object('owner',pg_get_userbyid(datdba),'acl',datacl,
'encoding',pg_encoding_to_char(encoding),'locale',datlocale,'collate',datcollate,
'ctype',datctype,'provider',datlocprovider,'limit',datconnlimit,
'allow',datallowconn,'template',datistemplate)
FROM pg_database WHERE datname='{DB}';
"""
TABLES_SQL = """
SELECT jsonb_agg(jsonb_build_array(n.nspname,c.relname) ORDER BY n.nspname,c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('public','m46') AND c.relkind='r';
"""
# Catalog proof is independent of pg_dump's serialization; normalize ACL entries
# to grantor/grantee names rather than internal OIDs or physical ACL order.
ACL_SQL = """
WITH objs AS (
SELECT 'schema'::text kind,n.nspname name,n.nspowner owner,
  COALESCE(n.nspacl,acldefault('n',n.nspowner)) acl FROM pg_namespace n
  WHERE n.nspname IN('public','m46')
UNION ALL
SELECT 'rel',n.nspname||'.'||c.relname,c.relowner,
  COALESCE(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 's' ELSE 'r' END::"char",c.relowner))
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname IN('public','m46') AND c.relkind IN('r','v','S','m','p')
UNION ALL
SELECT 'column',n.nspname||'.'||c.relname||'.'||a.attname,c.relowner,a.attacl
  FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname IN('public','m46') AND a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
UNION ALL
SELECT 'function',n.nspname||'.'||p.proname||'('||oidvectortypes(p.proargtypes)||')',
  p.proowner,COALESCE(p.proacl,acldefault('f',p.proowner))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname IN('public','m46')
UNION ALL
SELECT 'default',coalesce(n.nspname,'*')||':'||d.defaclobjtype::text||':'||pg_get_userbyid(d.defaclrole),
 d.defaclrole,d.defaclacl FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
 WHERE d.defaclnamespace=0 OR n.nspname IN('public','m46')
), normalized AS (
SELECT o.kind,o.name,pg_get_userbyid(o.owner) own,
COALESCE((SELECT jsonb_agg(jsonb_build_array(
pg_get_userbyid(a.grantor),CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
a.privilege_type,a.is_grantable) ORDER BY pg_get_userbyid(a.grantor),
CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,a.privilege_type,a.is_grantable)
FROM aclexplode(o.acl) a),'[]'::jsonb) acl FROM objs o
)
SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(normalized) ORDER BY kind,name)::text,'UTF8')),'hex')
FROM normalized;
"""
FUNCTION_SQL = """
SELECT encode(sha256(convert_to(jsonb_agg(jsonb_build_array(
 n.nspname,p.proname,oidvectortypes(p.proargtypes),pg_get_userbyid(p.proowner),
 p.prosecdef,p.proconfig,pg_get_functiondef(p.oid))
 ORDER BY n.nspname,p.proname,oidvectortypes(p.proargtypes))::text,'UTF8')),'hex')
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname IN ('public','m46') AND p.prokind IN('f','p');
"""


# pg_dump/restore reparses expressions. PostgreSQL may normalize redundant
# parentheses and varchar-array casts in legacy public DDL. Keep exact M46
# definitions (the admission/review/handoff boundary), full public object
# inventory and structural flags, plus exact all-schema function/ACL/data.
SCHEMA_SQL = """
WITH facts AS (
SELECT 'constraint' kind,n.nspname||'.'||c.relname||'.'||t.conname name,
 jsonb_build_array(CASE WHEN n.nspname='m46' THEN pg_get_constraintdef(t.oid) ELSE NULL END,
 t.contype,t.convalidated,t.condeferrable,t.condeferred,t.conkey,
 CASE WHEN t.confrelid=0 THEN NULL ELSE t.confrelid::regclass::text END,t.confkey,
 t.confupdtype,t.confdeltype,t.confmatchtype,t.conislocal) fact
 FROM pg_constraint t JOIN pg_class c ON c.oid=t.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN('public','m46')
UNION ALL
SELECT 'trigger',n.nspname||'.'||c.relname||'.'||t.tgname,
 jsonb_build_array(CASE WHEN n.nspname='m46' THEN pg_get_triggerdef(t.oid) ELSE NULL END,
 t.tgenabled,t.tgtype,t.tgfoid::regprocedure::text,t.tgattr::text,t.tgqual IS NOT NULL,t.tgdeferrable,t.tginitdeferred)
 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN('public','m46') AND NOT t.tgisinternal
UNION ALL
SELECT 'index',n.nspname||'.'||c.relname,
 jsonb_build_array(CASE WHEN n.nspname='m46' THEN pg_get_indexdef(c.oid) ELSE NULL END,
 i.indisvalid,i.indisready,i.indisunique,i.indisprimary,i.indnullsnotdistinct,
 i.indkey::text,i.indclass::text,i.indoption::text,i.indexprs IS NOT NULL,i.indpred IS NOT NULL)
 FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN('public','m46')
UNION ALL
SELECT 'view',n.nspname||'.'||c.relname,jsonb_build_array(pg_get_viewdef(c.oid))
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN('public','m46') AND c.relkind IN('v','m')
UNION ALL
SELECT 'column',n.nspname||'.'||c.relname||'.'||a.attname,
 jsonb_build_array(a.attnum,format_type(a.atttypid,a.atttypmod),a.attnotnull,a.attidentity,a.attgenerated,
  pg_get_expr(d.adbin,d.adrelid),a.attcollation::regcollation::text)
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON c.oid=a.attrelid
 LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
 WHERE n.nspname IN('public','m46') AND c.relkind IN('r','v','m','p') AND a.attnum>0 AND NOT a.attisdropped
)
SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(facts) ORDER BY kind,name)::text,'UTF8')),'hex') FROM facts;
"""
SEQUENCES_SQL = """
SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY schemaname,sequencename),'[]')
FROM pg_sequences s WHERE schemaname IN('public','m46');
"""


def role_facts(sql):
    roles = query_json(sql, ROLES_SQL)
    memberships = query_json(sql, MEMBERS_SQL)
    settings = query_json(sql, SETTINGS_SQL)
    db = query_json(sql, DATABASE_SQL)
    check({x["name"] for x in roles} == ROLES, "unexpected source roles")
    for x in roles:
        check(
            x["login"] == (x["name"] in LOGINS)
            and not any(
                x[k] for k in ("super", "createdb", "createrole", "replicate", "bypass")
            )
            and x["limit"] == -1
            and x["valid"] is None
            and x["config"] is None,
            "source role privilege/config bounds",
        )
    check(
        {(x["role"], x["member"]) for x in memberships} == MEMBERSHIPS,
        "unexpected memberships",
    )
    check(len(memberships) == len(MEMBERSHIPS), "duplicate membership")
    for x in memberships:
        check(
            x["grantor"] == "postgres" and not x["admin"] and x["inherit"] and x["set"],
            "unexpected membership authority",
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
        "unsupported database/role settings",
    )
    check(
        db["owner"] == "postgres"
        and db["acl"] is None
        and db["allow"]
        and not db["template"]
        and db["limit"] == -1,
        "unsupported source database metadata",
    )
    return [roles, memberships, settings, db]


def db_facts(sql):
    tables = query_json(sql, TABLES_SQL)
    check(
        isinstance(tables, list) and 20 <= len(tables) <= 150, "invalid table inventory"
    )
    facts = {}
    total = 0
    for schema, table in tables:
        check(
            schema in ("public", "m46") and IDENT.fullmatch(table),
            "unexpected relation identifier",
        )
        # Fixed timezone and bytea representation, order by entire row JSON text.
        # All rows are generated and bounded by the existing isolated trial.
        value = query_json(
            sql,
            f"""
SET timezone='UTC'; SET bytea_output='hex';
SELECT jsonb_build_object('count',count(*),'sha',encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text COLLATE "C"),''),'UTF8')),'hex'))
FROM "{schema}"."{table}" t;
""",
        )
        check(
            type(value["count"]) is int
            and 0 <= value["count"] <= 10000
            and HEX.fullmatch(value["sha"]),
            "unexpected table evidence",
        )
        total += value["count"]
        check(total <= 100000, "synthetic row bound")
        facts[schema + "." + table] = value
    acl, functions, schema = sql(ACL_SQL), sql(FUNCTION_SQL), sql(SCHEMA_SQL)
    check(all(HEX.fullmatch(x) for x in (acl, functions, schema)), "schema evidence")
    return {
        "tables": facts,
        "acl": acl,
        "functions": functions,
        "schema": schema,
        "sequences": query_json(sql, SEQUENCES_SQL),
        "rows": total,
    }


class RestoreTrial:
    def __init__(self, source):
        self.source = source
        self.started = time.monotonic()
        self.id = uuid.uuid4().hex
        self.project = "stdu-m46-restore-" + self.id
        self.env = {
            k: v
            for k, v in os.environ.items()
            if k
            in {
                "PATH",
                "HOME",
                "DOCKER_CONFIG",
                "DOCKER_CONTEXT",
                "DOCKER_HOST",
                "XDG_RUNTIME_DIR",
            }
        }
        self.env.update(
            M46_RESTORE_RUN_ID=self.id,
            M46_REPO_ROOT=str(ROOT),
            M46_API_IMAGE=source.env["M46_API_IMAGE"],
            M46_ENGINEER_PASSWORD=source.env["M46_ENGINEER_PASSWORD"],
        )
        for name in ("PG_PASSWORD", "REDIS_PASSWORD", *LOGINS.values()):
            self.env["M46_RESTORE_" + name] = secrets.token_urlsafe(34)
        for name in ("SESSION_KEY", "RATE_KEY"):
            self.env["M46_RESTORE_" + name] = secrets.token_hex(32)
        self.compose = [
            "docker",
            "compose",
            "--project-directory",
            str(ROOT),
            "-p",
            self.project,
            "-f",
            str(ROOT / "infra/compose/compose.m46-restore.yaml"),
        ]
        self.containers, self.networks = {}, {}
        self.creation = False
        self.evidence = {
            "project": self.project,
            "run": self.id,
            "containers": {},
            "networks": {},
            "volumes": [],
            "residual": [],
            "cleanup": "PENDING",
            "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        self.source.ledger["restore"] = self.evidence
        self.source.save()

    def target(self):
        self.source.assert_target()

    def inspect_config(self):
        config = json.loads(
            cli(self.compose + ["config", "--format", "json"], env=self.env)
        )
        check(
            set(config["services"]) == SERVICES
            and set(config["networks"]) == NETS
            and not config.get("volumes"),
            "restore topology",
        )
        for name, n in config["networks"].items():
            check(
                n["internal"] is True
                and not n.get("external")
                and n["labels"][LABEL] == self.id,
                "restore network boundary",
            )
        for name, s in config["services"].items():
            check(
                not any(
                    s.get(k)
                    for k in (
                        "ports",
                        "network_mode",
                        "privileged",
                        "devices",
                        "pid",
                        "ipc",
                        "extra_hosts",
                    )
                ),
                "restore host boundary",
            )
            check(
                s["labels"][LABEL] == self.id and s["labels"]["com.stdu.task"] == TASK,
                "restore service identity",
            )
            check(
                set(s["networks"])
                == (
                    {"m46-db", "m46-cache", "m46-stream"}
                    if name == "m46-api"
                    else {"m46-db"}
                    if name == "m46-postgres"
                    else {"m46-cache"}
                ),
                "restore service network",
            )
            expected_mb, expected_pids = {
                "m46-api": (768, 96),
                "m46-postgres": (768, 96),
                "m46-redis": (128, 48),
            }[name]
            check(
                int(s.get("mem_limit", 0)) == expected_mb * 1024**2
                and float(s.get("cpus", 0)) == 1
                and s.get("pids_limit") == expected_pids,
                "restore config resource bounds",
            )
            mounts = {v["target"]: v for v in s.get("volumes", [])}
            if name == "m46-api":
                check(
                    s["networks"]["m46-stream"].get("aliases") == ["m46-api-stream"],
                    "restore private stream alias",
                )
                check(
                    s["read_only"] is True
                    and s["cap_drop"] == ["ALL"]
                    and s["user"] == "1000:1000"
                    and s["security_opt"] == ["no-new-privileges:true"],
                    "target API confinement",
                )
                expected = {
                    "/app/" + x: str(ROOT / "scripts" / x)
                    for x in ("m46-restore-storage.mjs", "m46-restore-check.mjs")
                }
                check(
                    set(mounts) == set(expected)
                    and all(
                        v["type"] == "bind"
                        and v["read_only"] is True
                        and v["source"] == expected[k]
                        for k, v in mounts.items()
                    ),
                    "restore API mount",
                )
                check(
                    "M46_PARSER_TOKEN" not in s["environment"]
                    and "M46_PARSER_URL" not in s["environment"],
                    "restore must not reach parser",
                )
            else:
                check(not mounts, "restore DB/cache bind")
            image = self.source.get("image", s["image"])
            targets = {v.split(":", 1)[0] for v in s.get("tmpfs", [])} | set(mounts)
            check(
                set(image["Config"].get("Volumes") or {}) <= targets,
                "implicit restore volume",
            )
        return config

    def collect(self):
        self.target()
        if not self.creation:
            return
        filt = "label=com.docker.compose.project=" + self.project
        for cid in self.source.list_ids("container", filt):
            item = self.source.get("container", cid)
            labels = item["Config"]["Labels"]
            name = labels.get("com.docker.compose.service")
            check(
                HEX.fullmatch(cid)
                and name in SERVICES
                and labels.get(LABEL) == self.id
                and labels.get("com.stdu.task") == TASK
                and item["Name"] == "/" + self.project + "-" + name + "-1"
                and self.containers.get(name, cid) == cid,
                "unknown restore container",
            )
            check(
                not any(x["Type"] == "volume" for x in item["Mounts"]),
                "unexpected restore volume",
            )
            self.containers[name] = cid
            self.evidence["containers"][name] = {"id": cid, "image_id": item["Image"]}
            self.source.save()
        for nid in self.source.list_ids("network", filt):
            item = self.source.get("network", nid)
            labels = item["Labels"]
            name = labels.get("com.docker.compose.network")
            check(
                HEX.fullmatch(nid)
                and name in NETS
                and labels.get(LABEL) == self.id
                and labels.get("com.stdu.task") == TASK
                and item["Name"] == self.project + "_" + name
                and item["Internal"]
                and self.networks.get(name, nid) == nid,
                "unknown restore network",
            )
            self.networks[name] = nid
            self.evidence["networks"][name] = nid
            self.source.save()

    def begin(self):
        self.target()
        config = self.inspect_config()
        filt = "label=com.docker.compose.project=" + self.project
        check(
            not self.source.list_ids("container", filt)
            and not self.source.list_ids("network", filt),
            "restore identity collision",
        )
        self.creation = True
        self.evidence["creation_intent"] = {
            "services": sorted(SERVICES),
            "networks": sorted(NETS),
        }
        self.source.save()
        cli(
            self.compose + ["create", "--no-build", "--pull", "never"],
            env=self.env,
            timeout=120,
        )
        self.collect()
        check(
            set(self.containers) == SERVICES and set(self.networks) == NETS,
            "restore resources absent",
        )
        for name, cid in self.containers.items():
            item = self.source.get("container", cid)
            host, config_env = item["HostConfig"], item["Config"]["Env"]
            declared = config["services"][name]
            image = self.source.get("image", declared["image"])
            expected_env = dict(
                x.split("=", 1) for x in image["Config"].get("Env") or []
            )
            expected_env.update(declared["environment"])
            check(
                item["Image"] == image["Id"]
                and len(config_env) == len(expected_env)
                and dict(x.split("=", 1) for x in config_env) == expected_env,
                "actual restore image/env",
            )
            check(
                not host["Privileged"]
                and not host.get("PortBindings")
                and not host.get("Devices")
                and not host.get("ExtraHosts"),
                "actual restore host access",
            )
            check(
                set(item["NetworkSettings"]["Networks"])
                == {self.project + "_" + n for n in declared["networks"]},
                "actual restore network",
            )
            check(
                not any(
                    n in self.source.networks.values() for n in self.networks.values()
                ),
                "source and restore must differ",
            )
            limits = {
                "m46-api": (768, 96),
                "m46-postgres": (768, 96),
                "m46-redis": (128, 48),
            }
            mb, pids = limits[name]
            check(
                host["Memory"] == mb * 1024**2
                and host["NanoCpus"] == 10**9
                and host["PidsLimit"] == pids,
                "actual restore resource bounds",
            )
            expected_tmpfs = dict(x.split(":", 1) for x in declared.get("tmpfs", []))
            check(host.get("Tmpfs") == expected_tmpfs, "actual restore tmpfs boundary")
            expected_binds = {
                v["target"]: v["source"] for v in declared.get("volumes", [])
            }
            actual_binds = {
                v["Destination"]: v["Source"]
                for v in item["Mounts"]
                if v["Type"] == "bind" and not v["RW"]
            }
            check(
                actual_binds == expected_binds
                and all(
                    v["Type"] == "tmpfs" or (v["Type"] == "bind" and not v["RW"])
                    for v in item["Mounts"]
                ),
                "actual restore bind boundary",
            )
            if name == "m46-api":
                check(
                    item["Config"]["User"] == "1000:1000"
                    and host["ReadonlyRootfs"]
                    and host["CapDrop"] == ["ALL"]
                    and host["SecurityOpt"] == ["no-new-privileges:true"],
                    "actual restore API boundary",
                )
        cli(["docker", "start", *self.containers.values()], timeout=30)
        deadline = time.monotonic() + 85
        while time.monotonic() < deadline:
            state = self.source.get("container", self.containers["m46-postgres"])[
                "State"
            ]
            check(state["Running"], "restore postgres stopped")
            if state.get("Health", {}).get("Status") == "healthy":
                break
            time.sleep(1)
        else:
            raise RuntimeError("M46 restore: postgres health timeout")
        for name, members in {
            "m46-db": ("m46-postgres", "m46-api"),
            "m46-cache": ("m46-redis", "m46-api"),
            "m46-stream": ("m46-api",),
        }.items():
            net = self.source.get("network", self.networks[name])
            check(
                set(net["Containers"]) == {self.containers[s] for s in members},
                "actual restore network membership",
            )
        stream = self.source.get("network", self.networks["m46-stream"])
        check(
            set(stream["Containers"]) == {self.containers["m46-api"]},
            "restored private stream must have no peer",
        )
        stream_endpoint = self.source.get("container", self.containers["m46-api"])[
            "NetworkSettings"
        ]["Networks"][self.project + "_m46-stream"]
        check(
            "m46-api-stream" in stream_endpoint.get("Aliases", [])
            and stream_endpoint["NetworkID"] == self.networks["m46-stream"],
            "actual private stream alias",
        )
        check(
            self.sql(
                "SELECT current_user='postgres' AND current_database()='stdu_m46_isolated' AND to_regclass('public.staff_user') IS NULL;"
            )
            == "t",
            "restore target not empty",
        )
        check(
            self.sql("SHOW server_version_num;")
            == self.source.sql("SHOW server_version_num;")
            == "180006",
            "exact PostgreSQL version",
        )

    def sql(self, sql):
        self.target()
        return text(
            [
                "docker",
                "exec",
                "-i",
                self.containers["m46-postgres"],
                "psql",
                "-X",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                "postgres",
                "-d",
                DB,
                "-Atq",
            ],
            data=sql.encode(),
            timeout=45,
        )

    def provision(self, facts):
        roles, memberships, _settings, db = facts
        check(
            query_json(self.sql, DATABASE_SQL) == db,
            "different fresh database metadata",
        )
        check(query_json(self.sql, ROLES_SQL) == [], "nonempty target roles")
        statements = ["BEGIN;"]
        for role in roles:
            name = role["name"]
            check(name in ROLES, "unexpected role")
            login = name in LOGINS
            inherit = "INHERIT" if role["inherit"] else "NOINHERIT"
            secret = self.env["M46_RESTORE_" + LOGINS[name]] if login else None
            if secret:
                check(re.fullmatch(r"[A-Za-z0-9_-]{40,64}", secret), "secret format")
            statements.append(
                f"CREATE ROLE {name} {'LOGIN' if login else 'NOLOGIN'} {inherit} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS"
                + (f" PASSWORD '{secret}'" if secret else "")
                + ";"
            )
        for member in memberships:
            statements.append(
                f"GRANT {member['role']} TO {member['member']} WITH ADMIN FALSE, INHERIT TRUE, SET TRUE;"
            )
        statements.append(
            f"ALTER ROLE stdu_runtime IN DATABASE {DB} SET timezone TO 'Europe/Warsaw';"
        )
        statements.append("COMMIT;")
        self.sql("\n".join(statements))
        check(role_facts(self.sql) == facts, "restore role/ACL configuration changed")

    def verify_logins(self):
        # Actual TCP password auth in the fresh PG container. These freshly
        # generated role passwords are not copied from the source cluster.
        self.target()
        targets = {**LOGINS, "postgres": "PG_PASSWORD"}
        for role, key in targets.items():
            fresh = self.env["M46_RESTORE_" + key]
            old = self.source.env["M46_" + key]
            check(fresh != old, "restore credential reused")

            def cmd(password, role=role):
                return [
                    "docker",
                    "exec",
                    "-i",
                    "-e",
                    "PGPASSWORD=" + password,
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
                ]

            check(
                text(cmd(fresh), data=b"SELECT current_user;") == role,
                "fresh TCP login denied",
            )
            cli(cmd(old), data=b"SELECT current_user;", expect=2)
            if role != "postgres":
                for relation in (
                    "m46.technical_handoff",
                    "m46.processing_grant",
                    "m46.extraction_result",
                ):
                    cli(
                        cmd(fresh),
                        data=f"SELECT * FROM {relation} LIMIT 1;".encode(),
                        expect=3,
                    )

    def storage(self, mode, body, expect=0):
        self.target()
        return cli(
            [
                "docker",
                "exec",
                "-i",
                self.containers["m46-api"],
                "node",
                "/app/m46-restore-storage.mjs",
                mode,
            ],
            data=compact(body),
            expect=expect,
            timeout=50,
            stage="RESTORE_STORAGE_REJECT_CONTROL"
            if expect != 0
            else "RESTORE_STORAGE_CAPTURE"
            if mode == "capture"
            else "RESTORE_STORAGE_WRITE",
        )

    def clean(self):
        self.target()
        self.collect()
        for name, cid in self.containers.items():
            item = self.source.get("container", cid)
            check(
                item["Name"] == "/" + self.project + "-" + name + "-1"
                and item["Config"]["Labels"].get(LABEL) == self.id,
                "refuse changed restore container",
            )
            if item["State"]["Running"]:
                cli(["docker", "stop", "-t", "5", cid], timeout=15)
            cli(["docker", "container", "rm", cid])
            if cid in self.source.list_ids("container", "id=" + cid):
                self.evidence["residual"].append(cid)
        for name, nid in self.networks.items():
            item = self.source.get("network", nid)
            check(
                item["Name"] == self.project + "_" + name
                and item["Labels"].get(LABEL) == self.id
                and not item["Containers"],
                "refuse changed/shared restore network",
            )
            cli(["docker", "network", "rm", nid])
            if nid in self.source.list_ids("network", "id=" + nid):
                self.evidence["residual"].append(nid)
        self.evidence["cleanup"] = (
            "CONFIRMED" if not self.evidence["residual"] else "BLOCKED"
        )
        self.evidence["elapsed_seconds"] = max(1, int(time.monotonic() - self.started))
        self.evidence["finished"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.source.save()
        check(self.evidence["cleanup"] == "CONFIRMED", "restore cleanup incomplete")


def restore_acceptance(source, proof):
    """Called only after source app.close(), readiness stopped and proof marker.

    No owner SQL writes into source; target is independently empty. Snapshot
    originals and custom DB dump streamed directly into bounded private memory.
    Before target service starts, compare independent full row + ACL digests and
    verify byte inventory against DB. A mismatched snapshot cannot write.
    """
    source.assert_target()
    for key in ("inquiryId", "documentId", "runId", "expiredGrantId"):
        check(UUID.fullmatch(proof[key]), "invalid restore proof UUID")
    check(
        set(proof)
        == {
            "inquiryId",
            "documentId",
            "runId",
            "expiredGrantId",
            "receiptDigest",
            "sourceSha",
            "revokedCookie",
            "activeCookie",
        },
        "closed restore proof",
    )
    check(
        HEX.fullmatch(proof["receiptDigest"]) and HEX.fullmatch(proof["sourceSha"]),
        "invalid restore proof hash",
    )
    check(
        re.fullmatch(r"[A-Za-z0-9_-]{43}", proof["revokedCookie"]),
        "invalid synthetic revoked session",
    )
    token = base64.urlsafe_b64decode(proof["revokedCookie"] + "=")
    check(len(token) == 32, "invalid synthetic revoked token")
    token_hash = hashlib.sha256(token).hexdigest()
    check(
        re.fullmatch(r"[A-Za-z0-9_-]{43}", proof["activeCookie"])
        and proof["activeCookie"] != proof["revokedCookie"],
        "invalid known active synthetic session",
    )
    active = base64.urlsafe_b64decode(proof["activeCookie"] + "=")
    check(len(active) == 32, "invalid active synthetic token")
    active_hash = hashlib.sha256(active).hexdigest()
    check(
        source.sql(
            f"SELECT count(*) FROM public.staff_session WHERE token_hash=decode('{active_hash}','hex') AND revoked_at IS NULL AND absolute_expires_at>clock_timestamp() AND last_seen_at+make_interval(secs=>idle_timeout_seconds)>clock_timestamp();"
        )
        == "1",
        "source previously-active cookie not live",
    )
    check(
        source.sql(
            f"SELECT count(*) FROM public.staff_session WHERE token_hash=decode('{token_hash}','hex') AND revoked_at IS NOT NULL;"
        )
        == "1",
        "source revoked session not durable",
    )
    check(
        source.sql(
            f"SELECT count(*) FROM m46.processing_grant WHERE id='{proof['expiredGrantId']}' AND expires_at<clock_timestamp() AND state='ISSUED' AND token_hash IS NULL;"
        )
        == "1",
        "source grant not expired",
    )
    check(
        source.sql(
            f"SELECT count(*) FROM m46.technical_handoff WHERE run_id='{proof['runId']}' AND inquiry_id='{proof['inquiryId']}' AND document_id='{proof['documentId']}' AND encode(receipt_digest,'hex')='{proof['receiptDigest']}';"
        )
        == "1",
        "source current receipt absent",
    )
    check(
        source.sql("SELECT count(*) FROM m46.qualified_source;") == "0",
        "source scanner readiness not expired",
    )
    quiescence = "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid();"
    until = time.monotonic() + 15
    while source.sql(quiescence) != "0":
        check(time.monotonic() < until, "source not quiescent")
        time.sleep(0.2)
    live_leases = "SELECT count(*) FROM public.inquiry_source_document_scan_job WHERE status='LEASED' OR lease_token_hash IS NOT NULL OR lease_expires_at IS NOT NULL;"
    check(source.sql(live_leases) == "0", "source live scan lease")
    scan_job = query_json(
        source.sql,
        f"SELECT jsonb_build_object('scanJobId',id,'scanJobVersion',completed_job_version) FROM public.inquiry_source_document_scan_job WHERE source_document_id='{proof['documentId']}' AND status='COMPLETE';",
    )
    check(
        UUID.fullmatch(scan_job["scanJobId"])
        and type(scan_job["scanJobVersion"]) is int
        and scan_job["scanJobVersion"] > 0,
        "source completed scan identity",
    )
    roles, facts = role_facts(source.sql), db_facts(source.sql)
    manifest = query_json(source.sql, MANIFEST)
    check(
        isinstance(manifest, list) and len(manifest) == 5,
        "exact five genuine private originals required before DB-only controls",
    )
    check(
        any(
            x["id"] == proof["documentId"] and x["sha256"] == proof["sourceSha"]
            for x in manifest
        ),
        "source exact document binding",
    )
    data = cli(
        [
            "docker",
            "exec",
            "-i",
            source.service("m46-api"),
            "node",
            "/app/m46-restore-storage.mjs",
            "capture",
        ],
        data=compact({"manifest": manifest}),
        limit=12 * 1024 * 1024,
        timeout=50,
        stage="SOURCE_STORAGE_CAPTURE",
    )
    snapshot = json.loads(data)
    dump = cli(
        [
            "docker",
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
        timeout=120,
        stage="SOURCE_DATABASE_DUMP",
    )
    check(
        dump.startswith(b"PGDMP") and len(dump) > 1024,
        "actual custom database archive absent",
    )
    check(
        db_facts(source.sql) == facts and query_json(source.sql, MANIFEST) == manifest,
        "source changed during paired snapshot",
    )
    restore = RestoreTrial(source)
    try:
        restore.begin()
        restore.provision(roles)
        restore.target()
        cli(
            [
                "docker",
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
            timeout=150,
            stage="RESTORE_DATABASE_IMPORT",
        )
        check(
            role_facts(restore.sql) == roles and db_facts(restore.sql) == facts,
            "restored DB content/ownership/ACL mismatch",
        )
        restore.verify_logins()
        # Explicit isolated restore-only policy after exact pre-service parity:
        # retained historical approval remains, but every pre-restore session is
        # invalidated. Do not copy auth authority into a newly serviceable DB.
        old_sessions = query_json(
            restore.sql,
            """SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'revoked',revoked_at,'reason',revocation_reason) ORDER BY id),'[]') FROM public.staff_session;""",
        )
        live_count = sum(x["revoked"] is None for x in old_sessions)
        check(live_count > 0, "missing pre-restore active sessions")
        check(
            restore.sql(
                f"SELECT count(*) FROM public.staff_session WHERE token_hash=decode('{active_hash}','hex') AND revoked_at IS NULL;"
            )
            == "1",
            "active cookie missing in exact target snapshot",
        )
        # Closed established audit registry, explicit synthetic owner operation,
        # exact affected-user counts. No production authorization or new role.
        restore.sql("""
BEGIN;
WITH revoked AS (
 UPDATE public.staff_session SET revoked_at=clock_timestamp(),revocation_reason='ADMIN_REVOKE'
 WHERE revoked_at IS NULL RETURNING staff_user_id
), affected AS (SELECT staff_user_id,count(*)::int AS n FROM revoked GROUP BY staff_user_id)
INSERT INTO public.audit_event(id,actor_kind,operator_label,action,entity_type,entity_id,outcome,reason_code,request_id,changes)
SELECT gen_random_uuid(),'OPERATOR','m46-synthetic-restore','staff.sessions.revoked','StaffUser',staff_user_id,'SUCCESS','ADMIN_REVOKE',gen_random_uuid(),jsonb_build_object('targetUserId',staff_user_id,'count',n)
FROM affected;
COMMIT;
""")
        revoked_sessions = query_json(
            restore.sql,
            """SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'revoked',revoked_at,'reason',revocation_reason) ORDER BY id),'[]') FROM public.staff_session;""",
        )
        check(
            len(revoked_sessions) == len(old_sessions),
            "restore session inventory changed",
        )
        for before, after in zip(old_sessions, revoked_sessions, strict=True):
            check(
                before["id"] == after["id"]
                and (
                    before == after
                    if before["revoked"] is not None
                    else after["revoked"] is not None
                    and after["reason"] == "ADMIN_REVOKE"
                ),
                "restore session revocation changed historical entry",
            )
        check(
            restore.sql(
                "SELECT coalesce(sum((changes->>'count')::int),0) FROM public.audit_event WHERE action='staff.sessions.revoked' AND actor_kind='OPERATOR' AND operator_label='m46-synthetic-restore' AND reason_code='ADMIN_REVOKE' AND outcome='SUCCESS';"
            )
            == str(live_count),
            "restore audited session count",
        )
        check(
            source.sql(
                f"SELECT count(*) FROM public.staff_session WHERE token_hash=decode('{active_hash}','hex') AND revoked_at IS NULL;"
            )
            == "1",
            "restore revoked source session",
        )
        restored_manifest = query_json(restore.sql, MANIFEST)
        check(restored_manifest == manifest, "restored DB manifest differs")
        # Actual restored DB and private tmpfs: deliberately wrong content and
        # missing object must fail BEFORE placing even one original.
        wrong = json.loads(data)
        first = wrong["files"][0]
        altered = bytearray(base64.b64decode(first["bytes"]))
        check(bool(altered), "empty synthetic original")
        altered[0] ^= 1
        first["bytes"] = base64.b64encode(altered).decode()
        for bad in (wrong, {**snapshot, "files": snapshot["files"][1:]}):
            restore.storage(
                "restore", {"manifest": restored_manifest, "snapshot": bad}, expect=1
            )
            check(
                text(
                    [
                        "docker",
                        "exec",
                        restore.containers["m46-api"],
                        "ls",
                        "-A",
                        "/data/files",
                    ]
                )
                == "",
                "mismatched backup wrote original",
            )
        check(
            restore.storage(
                "restore", {"manifest": restored_manifest, "snapshot": snapshot}
            )
            == b"M46_STORAGE_RESTORED",
            "original restore failed",
        )
        check(
            json.loads(restore.storage("capture", {"manifest": restored_manifest}))
            == snapshot,
            "restored private bytes differ",
        )
        restore.target()
        check(
            text(
                [
                    "docker",
                    "exec",
                    "-i",
                    restore.containers["m46-api"],
                    "node",
                    "/app/m46-restore-check.mjs",
                ],
                data=compact({**proof, **scan_job}),
                timeout=80,
                stage="RESTORE_API_CHECK",
            ).endswith("M46_RESTORE_HTTP_PASS"),
            "restored authorized history/grant checks",
        )
        check(
            restore.sql("SELECT count(*) FROM m46.qualified_source;") == "0"
            and restore.sql(live_leases) == "0",
            "restore revived scanner admission or lease",
        )
        # Login/audit legitimately append after the exact pre-service snapshot;
        # immutable source/extraction/approval/handoff tables must still match.
        after = db_facts(restore.sql)
        for relation in (
            "public.inquiry",
            "public.inquiry_line",
            "public.inquiry_source_document",
            "public.inquiry_upload_intent",
        ):
            check(
                after["tables"][relation] == facts["tables"][relation],
                "restored public intake or source inventory changed",
            )
        for name, fact in facts["tables"].items():
            if name.startswith("m46.") and not name.endswith(
                ("access_event", "workflow_event", "audit_event")
            ):
                check(
                    after["tables"][name] == fact, "restored immutable history altered"
                )
        check(
            db_facts(source.sql) == facts and role_facts(source.sql) == roles,
            "source changed during restore",
        )
        restore.evidence.update(
            result="PASS_PAIRED_SYNTHETIC_RESTORE",
            documents=len(manifest),
            table_count=len(facts["tables"]),
            row_count=facts["rows"],
            no_restore_grant=True,
            wrong_and_missing_rejected=True,
            source_unchanged=True,
            no_live_scan_lease=True,
            expired_issued_grant_denied=True,
            revoked_session_denied=True,
            l0_original_denied=True,
            exact_current_receipt=True,
            roles_acl_equal=True,
            m46_schema_and_public_inventory_equal=True,
            sequences_equal_before_service=True,
            old_db_credentials_denied=True,
            pre_restore_active_sessions_revoked=True,
            previously_active_cookie_denied=True,
            restored_public_creation_denied=True,
        )
        source.save()
        source.observed(
            "actual custom PG restore + paired exact private synthetic bytes; fresh authorized receipt, L0, revoked/expired deny; corrupted/missing snapshots rejected"
        )
    finally:
        restore.clean()
