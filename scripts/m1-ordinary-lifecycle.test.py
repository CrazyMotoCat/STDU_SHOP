"""Pure/no-Docker negative and positive controls for the hosted supervisor."""

import contextlib
import datetime as dt
import copy
import io
import json
import importlib.util
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("m1_ordinary", Path(__file__).with_name("m1-ordinary-lifecycle.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
PROJECT = "stdu-m1-" + "a" * 32
LABELS = {"stdu.task.id": m.TASK, "stdu.run.id": "a" * 32}
STAMP = "2027-01-01T04:00:00+00:00"
CID = "b" * 64
I = "sha256:" + "c" * 64


def model(host=False):
    obj = {"name": PROJECT, "services": {}, "volumes": {v: {"name": PROJECT + "_" + v} for v in m.VOLUMES}, "networks": {"backend": {"name": PROJECT + "_backend", "driver": "bridge"}}}
    ports = {"api": (3001, 3001), "web": (3000, 3000)}
    if host:
        ports |= {"postgres": (15432, 5432), "redis": (16379, 6379)}
    for service in m.SERVICES:
        value = {"networks": {"backend": None}}
        if service in m.BUILT:
            value["build"] = {"context": "/checkout", "dockerfile": f"{service}/Dockerfile"}
        else:
            value["image"] = m.SHARED[service]
        if service in m.MOUNTS:
            v, path = m.MOUNTS[service]
            value["volumes"] = [{"type": "volume", "source": v, "target": path}]
        if service in ports:
            external, internal = ports[service]
            value["ports"] = [{"host_ip": "127.0.0.1", "published": str(external), "target": internal, "protocol": "tcp"}]
        obj["services"][service] = value
    return obj


def labelled(obj):
    result = copy.deepcopy(obj)
    for svc in result["services"].values():
        svc["labels"] = dict(LABELS)
        if "build" in svc:
            svc["build"]["labels"] = dict(LABELS)
    for item in list(result["volumes"].values()) + list(result["networks"].values()):
        item["labels"] = dict(LABELS)
    return result


def volume():
    return {"Name": PROJECT + "_postgres-data", "Driver": "local", "Scope": "local", "Mountpoint": "/var/lib/docker/volumes/test/_data", "CreatedAt": STAMP, "Labels": {**LABELS, "com.docker.compose.project": PROJECT, "com.docker.compose.volume": "postgres-data"}, "Options": None}


def container():
    return {"Id": CID, "Name": "/" + PROJECT + "-postgres-1", "Created": STAMP, "Image": I, "Config": {"Labels": {**LABELS, "com.docker.compose.project": PROJECT, "com.docker.compose.service": "postgres"}, "Env": ["REDIS_PASSWORD=secret"]}, "Mounts": [{"Type": "volume", "Name": PROJECT + "_postgres-data", "Destination": "/var/lib/postgresql", "RW": True}], "HostConfig": {"NetworkMode": PROJECT + "_backend", "Privileged": False}}


class ModelTests(unittest.TestCase):
    def test_exact_metadata_only(self):
        for host in (False, True):
            plain = model(host)
            m.verify_models(plain, labelled(plain), LABELS, PROJECT, host)
        changed = m.labelled_source(m.BASE.read_text(), LABELS)
        self.assertEqual(changed.count("stdu.run.id"), 12)
        self.assertEqual(changed.count(LABELS["stdu.run.id"]), 12)

    def test_ordinary_model_rejects_security_critical_drift(self):
        original = model()
        for mutation in (
            lambda x: x["services"]["web"]["ports"][0].update(host_ip="0.0.0.0"),
            lambda x: x["services"]["web"]["ports"][0].update(published="23000"),
            lambda x: x["services"]["postgres"]["volumes"][0].update(type="tmpfs"),
            lambda x: x["services"]["postgres"]["volumes"][0].update(source="foreign-volume"),
            lambda x: x["services"]["api"].update(privileged=True),
            lambda x: x["services"]["api"].update(environment={"APP_ENV": "production"}),
            lambda x: x["volumes"]["private-files"].update(external=True),
            lambda x: x["networks"]["backend"].update(name="foreign-network"),
            lambda x: x["services"]["web"]["labels"].update(foreign="true"),
            lambda x: x["services"]["api"]["build"].pop("labels"),
        ):
            changed = labelled(original)
            mutation(changed)
            with self.assertRaises(m.Error):
                m.verify_models(original, changed, LABELS, PROJECT, False)

    def test_host_guard_fail_closed(self):
        with tempfile.TemporaryDirectory() as path:
            env = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_OS": "Linux", "GITHUB_WORKSPACE": str(m.ROOT), "GITHUB_SHA": "a" * 40, "RUNNER_TEMP": path}
            m.hosted_guard(env, "Linux", m.ROOT)
            for k, v in (("GITHUB_ACTIONS", "false"), ("RUNNER_ENVIRONMENT", "self-hosted"), ("RUNNER_OS", "Windows"), ("GITHUB_WORKSPACE", path), ("GITHUB_SHA", "main"), ("DOCKER_HOST", "tcp://remote:2375"), ("DOCKER_CONTEXT", "unknown"), ("DOCKER_CONFIG", "/external")):
                with self.assertRaises(m.Error):
                    m.hosted_guard({**env, k: v}, "Linux", m.ROOT)
            with self.assertRaises(m.Error):
                m.hosted_guard(env, "Windows", m.ROOT)

    def test_environment_no_inherited_configuration(self):
        from unittest.mock import patch
        with patch.dict(os.environ, {"DOCKER_HOST": "tcp://remote", "STDU_ISOLATED_TEST": "1", "STDU_SMOKE_WEB_PORT": "21000", "DATABASE_URL": "foreign", "COMPOSE_FILE": "foreign", "REDIS_URL": "foreign", "INQUIRY_PUBLIC_ENABLED": "true"}):
            env = m.child_env(PROJECT)
            self.assertEqual(env["STDU_COMPOSE_PROJECT"], PROJECT)
            self.assertEqual(env["DOCKER_CONTEXT"], "default")
            self.assertFalse(set(env) & {"DOCKER_HOST", "STDU_ISOLATED_TEST", "STDU_SMOKE_WEB_PORT", "DATABASE_URL", "COMPOSE_FILE", "REDIS_URL", "INQUIRY_PUBLIC_ENABLED"})


class OwnershipTests(unittest.TestCase):
    def test_volume_creation_identity_and_disposable_class(self):
        raw = volume()
        result = m.sanitize_identity("volume", raw, raw["Name"], PROJECT, LABELS, STAMP)
        self.assertEqual(result["authorization"], m.AUTHORIZATION)
        self.assertEqual(result["retention"], "DISPOSABLE_LAB")
        for change in (
            lambda x: x["Labels"].update({"stdu.run.id": "foreign"}),
            lambda x: x["Labels"].update({"com.docker.compose.project": "foreign"}),
            lambda x: x["Labels"].update({"com.docker.compose.volume": "foreign"}),
            lambda x: x.update(Options={"device": "/foreign"}),
            lambda x: x.update(Driver="nfs"),
            lambda x: x.update(Scope="global"),
            lambda x: x.update(CreatedAt="2026-01-01T00:00:00Z"),
            lambda x: x.update(CreatedAt=None),
        ):
            changed = volume()
            change(changed)
            with self.assertRaises(m.Error):
                m.sanitize_identity("volume", changed, raw["Name"], PROJECT, LABELS, STAMP)

    def test_container_mount_and_network_scope_and_secret_exclusion(self):
        raw = container()
        name = raw["Name"][1:]
        result = m.sanitize_identity("container", raw, name, PROJECT, LABELS, STAMP)
        self.assertEqual(result["id"], CID)
        self.assertNotIn("secret", str(result))
        for mutation in (
            lambda x: x["Mounts"][0].update(Type="bind"),
            lambda x: x["Mounts"][0].update(Name="foreign"),
            lambda x: x["Mounts"].append({"Type": "volume", "Name": "foreign", "Destination": "/private", "RW": True}),
            lambda x: x["HostConfig"].update(NetworkMode="host"),
            lambda x: x["Config"]["Labels"].update({"stdu.run.id": "other"}),
            lambda x: x.update(Id="not-an-id"),
        ):
            changed = container()
            mutation(changed)
            with self.assertRaises(m.Error):
                m.sanitize_identity("container", changed, name, PROJECT, LABELS, STAMP)

    def test_absence_only_exact_daemon_error(self):
        self.assertTrue(m.absent_response("container", CID, 1, "[]", f"Error: No such container: {CID}"))
        self.assertTrue(m.absent_response("volume", "named", 1, "[]", "Error response from daemon: get named: no such volume"))
        self.assertTrue(m.absent_response("network", CID, 1, "[]", f"Error response from daemon: network {CID} not found"))
        self.assertTrue(m.absent_response("image", I, 1, "[]", f"Error response from daemon: No such image: {I}"))
        for code, out, error in ((0, "[]", ""), (1, "", "Cannot connect to Docker daemon"), (1, "[]", "Error: No such container: foreign"), (1, "corrupt", f"Error: No such container: {CID}")):
            self.assertFalse(m.absent_response("container", CID, code, out, error))

    def trial(self):
        t = m.Trial.__new__(m.Trial)
        t.run_id = LABELS["stdu.run.id"]
        t.project = PROJECT
        t.labels = LABELS
        t.ledger = {"started": STAMP, "intents": [], "resources": [], "uncertain": False}
        t.pending = False
        t.active = {}
        t.save = Mock()
        t.assert_target = Mock()
        t.cli = Mock(return_value="")
        t.inspect = Mock()
        t.absent = Mock()
        t.baseline = {k: set() for k in ("container", "network", "volume", "image")}
        return t

    def restart_trial(self, services=("api",)):
        t = self.trial()
        by_kind = {k: set() for k in ("container", "network", "volume", "image")}
        raw_by_id = {}
        current = {}
        def add(kind, raw, name):
            record = m.sanitize_identity(kind, raw, name, PROJECT, LABELS, STAMP)
            identity = record.get("id", name)
            record.update(creation_intent=1, cleanup="PRESENT", confirmed_at=STAMP)
            current[(kind, name)] = record
            by_kind[kind].add((identity, name))
            raw_by_id[(kind, identity)] = raw
            t.ledger["resources"].append(record)
        for i, service in enumerate(services):
            image_id = "sha256:" + f"{i + 1:064x}"
            raw = container()
            raw.update(Id=f"{i + 101:064x}", Image=image_id, Name=f"/{PROJECT}-{service}-1")
            raw["Config"]["Labels"]["com.docker.compose.service"] = service
            raw["Mounts"] = [] if service not in m.MOUNTS else [{"Type": "volume", "Name": PROJECT + "_" + m.MOUNTS[service][0], "Destination": m.MOUNTS[service][1], "RW": True}]
            add("container", raw, raw["Name"][1:])
            if service in m.BUILT:
                tag = f"{PROJECT}-{service}:latest"
                add("image", {"Id": image_id, "RepoTags": [tag], "RepoDigests": [], "Created": STAMP, "Config": {"Labels": LABELS}}, tag)
        t.active = current
        t.inventory = Mock(side_effect=lambda: copy.deepcopy(by_kind))
        t.candidates = Mock(side_effect=lambda kind, inv: inv[kind])
        t.inspect = Mock(side_effect=lambda kind, identity: raw_by_id[(kind, identity)])
        def replace(service, *, image=None, created=None, identity=None, label=None, mount=None):
            name = f"{PROJECT}-{service}-1"
            old = current[("container", name)]
            raw = copy.deepcopy(raw_by_id[("container", old["id"])])
            new_id = identity or f"{int(old['id'], 16) + 500:064x}"
            raw.update(Id=new_id, Created=created or m.now())
            if image:
                raw["Image"] = image
            if label:
                raw["Config"]["Labels"]["stdu.run.id"] = label
            if mount:
                raw["Mounts"][0]["Name"] = mount
            by_kind["container"].remove((old["id"], name))
            by_kind["container"].add((new_id, name))
            raw_by_id[("container", new_id)] = raw
            return old, new_id
        return t, replace, by_kind, raw_by_id

    def test_restart_reconciles_exact_app_replacements_and_unchanged_dependencies(self):
        t, replace, _, _ = self.restart_trial(("api", "ingestion", "web", "postgres", "redis"))
        original = {r["service"]: r["id"] for r in t.active.values() if r["kind"] == "container"}
        replacements = ["api", "ingestion", "web"]
        t.mutate("compose:up:restart", lambda: [replace(s) for s in replacements])
        self.assertFalse(t.pending)
        intent = t.ledger["intents"][-1]
        self.assertEqual(intent["outcome"], "CONFIRMED")
        self.assertIs(intent["creation"], False)
        self.assertEqual(intent["replacement_services"], sorted(m.BUILT))
        histories = [r for r in t.ledger["resources"] if r["cleanup"] == "ABSENT_COMPOSE_RECREATE"]
        self.assertEqual({r["service"] for r in histories}, set(replacements))
        self.assertEqual({c.args for c in t.absent.call_args_list}, {("container", original[s]) for s in replacements})
        for old in histories:
            new = t.active[("container", old["name"])]
            self.assertEqual(new["replaces"], old["id"])
            self.assertEqual(old["replaced_by"], new["id"])
            self.assertEqual(old["replacement_intent"], new["creation_intent"])
        self.assertEqual(t.service("postgres")["id"], original["postgres"])
        self.assertEqual(t.service("redis")["id"], original["redis"])
        t.cli.assert_not_called()

    def test_restart_accepts_no_recreation_and_rejects_historical_id_reuse(self):
        t, _, _, _ = self.restart_trial()
        original = t.service("api")["id"]
        t.mutate("compose:up:restart", lambda: None)
        self.assertEqual(t.service("api")["id"], original)
        t.absent.assert_not_called()
        t, replace, _, _ = self.restart_trial()
        reused = "a" * 64
        old_history = copy.deepcopy(t.service("api"))
        old_history.update(id=reused, cleanup="ABSENT_COMPOSE_RECREATE")
        t.ledger["resources"].append(old_history)
        with self.assertRaises(m.Error):
            t.mutate("compose:up:restart", lambda: replace("api", identity=reused))
        self.assertTrue(t.pending and t.ledger["uncertain"])
        t.absent.assert_not_called()

    def test_restart_rejects_foreign_changed_stale_or_unconfirmed_replacement(self):
        cases = [("postgres", {}), ("redis", {}), ("api", {"image": "sha256:" + "f" * 64}), ("api", {"created": STAMP}), ("api", {"label": "foreign"}), ("api", {"mount": "foreign"})]
        for service, kwargs in cases:
            t, replace, _, _ = self.restart_trial((service,))
            with self.assertRaises(m.Error):
                t.mutate("compose:up:restart", lambda: replace(service, **kwargs))
            self.assertTrue(t.pending and t.ledger["uncertain"])
            t.absent.assert_not_called()
            with self.assertRaises(m.Error):
                t.cleanup()
            t.cli.assert_not_called()
        t, replace, _, _ = self.restart_trial()
        t.absent.side_effect = m.Error("daemon unavailable")
        with self.assertRaises(m.Error):
            t.mutate("compose:up:restart", lambda: replace("api"))
        self.assertTrue(t.pending and t.ledger["uncertain"])
        self.assertEqual(t.service("api")["cleanup"], "PRESENT")

    def test_restart_rejects_new_volume_network_or_image_even_with_own_labels(self):
        for kind in ("volume", "network", "image"):
            t, replace, inventory, raws = self.restart_trial()
            def mutate_inventory():
                replace("api")
                if kind == "volume":
                    raw = volume()
                    raw["CreatedAt"] = m.now()
                    name = identity = raw["Name"]
                elif kind == "network":
                    name, identity = PROJECT + "_backend", "d" * 64
                    raw = {"Id": identity, "Name": name, "Created": m.now(), "Driver": "bridge", "Scope": "local", "Labels": {**LABELS, "com.docker.compose.project": PROJECT, "com.docker.compose.network": "backend"}}
                else:
                    name, identity = PROJECT + "-web:latest", "sha256:" + "d" * 64
                    raw = {"Id": identity, "RepoTags": [name], "RepoDigests": [], "Created": m.now(), "Config": {"Labels": LABELS}}
                inventory[kind].add((identity, name))
                raws[(kind, identity)] = raw
            with self.assertRaises(m.Error):
                t.mutate("compose:up:restart", mutate_inventory)
            self.assertTrue(t.pending and t.ledger["uncertain"])
            self.assertEqual(t.ledger["intents"][-1]["outcome"], "PENDING")
            with self.assertRaises(m.Error):
                t.cleanup()
            t.cli.assert_not_called()

    def test_restart_rejects_replaced_volume_network_or_image_and_preserves_partial_receipt(self):
        for kind in ("volume", "network", "image"):
            t, replace, inventory, raws = self.restart_trial()
            if kind == "volume":
                raw = volume()
                name = identity = raw["Name"]
            elif kind == "network":
                name, identity = PROJECT + "_backend", "d" * 64
                raw = {"Id": identity, "Name": name, "Created": STAMP, "Driver": "bridge", "Scope": "local", "Labels": {**LABELS, "com.docker.compose.project": PROJECT, "com.docker.compose.network": "backend"}}
            else:
                name = PROJECT + "-api:latest"
                identity = t.active[("image", name)]["id"]
                raw = raws[(kind, identity)]
            if kind != "image":
                record = m.sanitize_identity(kind, raw, name, PROJECT, LABELS, STAMP)
                record.update(creation_intent=1, cleanup="PRESENT", confirmed_at=STAMP)
                t.active[(kind, name)] = record
                inventory[kind].add((identity, name))
                raws[(kind, identity)] = raw
                t.ledger["resources"].append(record)
            def changed():
                replace("api")
                mutated = copy.deepcopy(raw)
                if kind == "volume":
                    mutated["CreatedAt"] = m.now()
                    new_id = identity
                else:
                    new_id = ("sha256:" if kind == "image" else "") + "e" * 64
                    mutated.update(Id=new_id, Created=m.now())
                inventory[kind].remove((identity, name))
                inventory[kind].add((new_id, name))
                raws[(kind, new_id)] = mutated
            with self.assertRaises(m.Error):
                t.mutate("compose:up:restart", changed)
            self.assertTrue(t.pending and t.ledger["uncertain"])
            self.assertEqual(t.ledger["intents"][-1]["outcome"], "PENDING")
            self.assertEqual(len([r for r in t.ledger["resources"] if r["cleanup"] == "ABSENT_COMPOSE_RECREATE"]), 1)
            with self.assertRaises(m.Error):
                t.cleanup()
            t.cli.assert_not_called()

    def test_preexisting_or_foreign_name_never_candidate(self):
        t = self.trial()
        name = container()["Name"][1:]
        t.list_resources = Mock(return_value=set())
        with self.assertRaises(m.Error):
            t.candidates("container", {"container": {(CID, name)}})
        t.list_resources.return_value = {(CID, "other-project")}
        with self.assertRaises(m.Error):
            t.candidates("container", {"container": {(CID, "other-project")}})
        t.cli.assert_not_called()

    def test_mutation_failure_records_pending_and_blocks_all_cleanup(self):
        t = self.trial()
        t.owned_snapshot = Mock()
        def fail():
            raise m.Error("operation failed")
        with self.assertRaises(m.Error):
            t.mutate("infra:up", fail, creation=True)
        self.assertTrue(t.pending)
        self.assertTrue(t.ledger["uncertain"])
        self.assertEqual(t.ledger["intents"][0]["outcome"], "PENDING")
        with self.assertRaises(m.Error):
            t.cleanup()
        self.assertTrue(all(call.args[1] == "ls" for call in t.cli.call_args_list))

    def test_container_created_or_stopped_removal_uses_exact_id(self):
        for was_running in (False, True):
            t = self.trial()
            raw = container()
            r = m.sanitize_identity("container", raw, raw["Name"][1:], PROJECT, LABELS, STAMP)
            t.active[("container", r["name"])] = r
            t.assert_unchanged = Mock(return_value=CID)
            states = [dict(State=dict(Running=was_running, Paused=False, Restarting=False)), dict(State=dict(Running=False, Paused=False, Restarting=False))]
            t.inspect.side_effect = states
            t.remove_owned(r)
            expected = [("container", "rm", CID)]
            if was_running:
                expected.insert(0, ("stop", "--timeout", "10", CID))
            self.assertEqual([x.args for x in t.cli.call_args_list], expected)
            self.assertEqual(r["cleanup"], "ABSENT")
            t.absent.assert_called_once_with("container", CID)

    def test_replaced_identity_or_used_volume_prevents_removal(self):
        t = self.trial()
        raw = volume()
        r = m.sanitize_identity("volume", raw, raw["Name"], PROJECT, LABELS, STAMP)
        changed = copy.deepcopy(raw)
        changed["CreatedAt"] = "2027-01-01T05:00:00Z"
        t.inspect.return_value = changed
        with self.assertRaises(m.Error):
            t.remove_owned(r)
        t.cli.assert_not_called()
        t.inspect.return_value = raw
        r["confirmed_at"] = STAMP
        t.all_containers = Mock(return_value=[container()])
        with self.assertRaises(m.Error):
            t.remove_owned(r)
        t.cli.assert_not_called()
        t.all_containers = Mock(return_value=[])
        r["authorization"] = "unapproved"
        with self.assertRaises(m.Error):
            t.remove_owned(r)
        t.cli.assert_not_called()

    def test_failed_stop_never_removes_container(self):
        t = self.trial()
        raw = container()
        r = m.sanitize_identity("container", raw, raw["Name"][1:], PROJECT, LABELS, STAMP)
        t.inspect.return_value = {**raw, "State": {"Running": True, "Paused": False}}
        t.cli.side_effect = m.Error("timeout")
        with self.assertRaises(m.Error):
            t.remove_owned(r)
        self.assertEqual([x.args for x in t.cli.call_args_list], [("stop", "--timeout", "10", CID)])
        t.absent.assert_not_called()

    def test_foreign_or_shared_image_not_eligible(self):
        raw = {"Id": I, "RepoTags": [PROJECT + "-api:latest"], "RepoDigests": [], "Created": STAMP, "Config": {"Labels": LABELS}}
        name = raw["RepoTags"][0]
        self.assertEqual(m.sanitize_identity("image", raw, name, PROJECT, LABELS, STAMP)["id"], I)
        raw["RepoTags"].append("postgres:18.6-bookworm")
        with self.assertRaises(m.Error):
            m.sanitize_identity("image", raw, name, PROJECT, LABELS, STAMP)


def doctor_fixture(stage):
    services = ("postgres", "redis", "api", "web", "ingestion")
    if stage == "infra-ready":
        status, code = "INCOMPLETE", 1
        states = [("running", "healthy", "HEALTHY")] * 2 + [("absent", "none", "INCOMPLETE")] * 3
    elif stage == "compose-ready":
        status, code = "HEALTHY", 0
        states = [("running", "healthy", "HEALTHY")] * 5
    else:
        status, code = "DEGRADED", 1
        states = [("exited", health, "DEGRADED") for health in ("none", "healthy", "unhealthy", "starting", "healthy")]
    return {"stage": stage, "exit_code": code, "report": {"status": status, "services": [
        {"service": service, "state": state, "health": health, "status": verdict}
        for service, (state, health, verdict) in zip(services, states)
    ]}}


class DoctorEvidenceTests(unittest.TestCase):
    def test_strict_stage_exit_health_and_identity_matrix(self):
        for stage in ("infra-ready", "compose-ready", "project-stopped"):
            expected = doctor_fixture(stage)
            valid = expected["report"]
            code = expected["exit_code"]
            stdout = json.dumps(valid, separators=(",", ":")) + "\n"
            with self.subTest(stage=stage):
                self.assertEqual(m.doctor_receipt(stage, code, stdout, ""), expected)
                for bad_code, bad_out, bad_err in (
                    (2, stdout, ""), (True, stdout, ""), (0 if code else 1, stdout, ""),
                    (code, stdout, "SYNTHETIC_SECRET"), (code, stdout, " "),
                    (code, stdout + "\n[ELIFECYCLE]", ""), (code, stdout[:-1], ""),
                    (code, " " + stdout, ""), (code, stdout[:-1] + " \n", ""),
                    (code, stdout + "\n", ""), (code, stdout + " " * 4097, ""),
                    (code, "", ""), (code, "{" + "x" * 4097, ""),
                    (code, "SYNTHETIC_SECRET", ""),
                    (code, '{"status":"HEALTHY",' + stdout[1:], ""),
                    (code, stdout.replace('"service":"postgres"', '"service":"postgres","service":"postgres"'), ""),
                ):
                    with self.assertRaises(m.Error) as caught:
                        m.doctor_receipt(stage, bad_code, bad_out, bad_err)
                    self.assertNotIn("SYNTHETIC_SECRET", str(caught.exception))
                for mutate in (
                    lambda d: d.update(status="UNKNOWN"),
                    lambda d: d.update(unexpected="SYNTHETIC_SECRET"),
                    lambda d: d.update(services=[]),
                    lambda d: d["services"].append(copy.deepcopy(d["services"][0])),
                    lambda d: d["services"].reverse(),
                    lambda d: d["services"][0].update(service="redis"),
                    lambda d: d["services"][0].update(state="unknown"),
                    lambda d: d["services"][0].update(status="UNKNOWN"),
                    lambda d: d["services"][0].update(health="SYNTHETIC_SECRET"),
                    lambda d: d["services"][0].update(extra="SYNTHETIC_SECRET"),
                ):
                    changed = copy.deepcopy(valid)
                    mutate(changed)
                    with self.assertRaises(m.Error) as caught:
                        m.doctor_receipt(stage, code, json.dumps(changed) + "\n", "")
                    self.assertNotIn("SYNTHETIC_SECRET", str(caught.exception))

    def test_real_bounded_child_exact_byte_boundary_and_expected_exit_codes(self):
        for stage in ("infra-ready", "compose-ready", "project-stopped"):
            expected = doctor_fixture(stage)
            output = json.dumps(expected["report"], separators=(",", ":")) + "\n"
            padded = "{" + " " * (m.DOCTOR_OUTPUT_LIMIT - len(output.encode("utf-8"))) + output[1:]
            self.assertEqual(len(padded.encode("utf-8")), m.DOCTOR_OUTPUT_LIMIT)
            with self.subTest(stage=stage):
                self.assertEqual(m.run_doctor_command([sys.executable, "-c", "import sys; sys.stdout.write(sys.argv[1]); sys.exit(int(sys.argv[2]))", padded, str(expected["exit_code"])], os.environ.copy(), 5, stage), expected)

    def test_real_bounded_pipe_rejects_overflow_padding_stderr_and_malformed_bytes(self):
        expected = doctor_fixture("compose-ready")
        valid = json.dumps(expected["report"], separators=(",", ":")).encode() + b"\n"
        for name, stdout, stderr, message in (
            ("too-large", b"x" * (m.DOCTOR_OUTPUT_LIMIT + 1), b"", "stdout byte limit"),
            ("whitespace-overflow", valid + b" " * m.DOCTOR_OUTPUT_LIMIT, b"", "stdout byte limit"),
            ("whitespace-padding", b" " + valid, b"", "unpadded JSON"),
            ("stderr-space", valid, b" ", "emitted stderr"),
            ("stderr-secret", valid, b"SYNTHETIC_SECRET", "emitted stderr"),
            ("invalid-utf8", b"\xff", b"", "observation unavailable"),
            ("second-line", valid + b"{}\n", b"", "unpadded JSON"),
        ):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as work:
                pidfile = Path(work) / "child"
                code = "import os, pathlib, sys; pathlib.Path(sys.argv[1]).write_text(str(os.getpid())); sys.stdout.buffer.write(bytes.fromhex(sys.argv[2])); sys.stdout.flush(); sys.stderr.buffer.write(bytes.fromhex(sys.argv[3])); sys.stderr.flush()"
                with self.assertRaisesRegex(m.Error, message) as caught:
                    m.run_doctor_command([sys.executable, "-c", code, str(pidfile), stdout.hex(), stderr.hex()], os.environ.copy(), 5, "compose-ready")
                self.assertNotIn("SYNTHETIC_SECRET", str(caught.exception))
                self.assertTrue(pidfile.is_file())
                with self.assertRaises(ProcessLookupError):
                    os.kill(int(pidfile.read_text()), 0)

    def test_real_hung_process_group_stops_at_absolute_deadline_and_reaps_leader(self):
        # Finite, synthetic children; no Docker, no network or other service.
        # The descendant inherits pipes and would otherwise keep them open.
        with tempfile.TemporaryDirectory() as work:
            pidfile = Path(work) / "children"
            code = """
import os, pathlib, signal, subprocess, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(8)"])
pathlib.Path(sys.argv[1]).write_text(f"{os.getpid()} {child.pid}")
time.sleep(8)
"""
            started = time.monotonic()
            with self.assertRaisesRegex(m.Error, "observation deadline"):
                m.run_doctor_command([sys.executable, "-c", code, str(pidfile)], os.environ.copy(), 1.5, "compose-ready")
            self.assertLess(time.monotonic() - started, 5)
            self.assertTrue(pidfile.is_file())
            leader, descendant = map(int, pidfile.read_text().split())
            with self.assertRaises(ProcessLookupError):
                os.kill(leader, 0)
            stat = Path(f"/proc/{descendant}/stat")
            # An orphan can transiently be a zombie until the host adopts it;
            # it must no longer be executing or retaining either pipe.
            until = time.monotonic() + 1
            while time.monotonic() < until:
                try:
                    state = stat.read_text().rsplit(")", 1)[1].split()[0]
                except FileNotFoundError:
                    break
                if state == "Z":
                    break
                time.sleep(0.01)
            else:
                self.fail("doctor-owned descendant survived the deadline")

    def test_actual_diagnostic_command_plan_is_read_only_scoped_and_ledgered_in_order(self):
        t = m.Trial.__new__(m.Trial)
        t.env = {"STDU_COMPOSE_PROJECT": PROJECT}
        t.ledger = {}
        t.assert_target = Mock()
        t.allowance = Mock(return_value=20)
        t.save = Mock()
        stages = ("infra-ready", "compose-ready", "project-stopped")
        receipts = [doctor_fixture(stage) for stage in stages]
        with patch.object(m, "run_doctor_command", side_effect=receipts) as command, contextlib.redirect_stdout(io.StringIO()) as output:
            for stage in stages:
                t.doctor(stage)
            self.assertEqual(t.ledger["compose_doctor"], receipts)
            m.verify_doctor_receipts(receipts)
            self.assertEqual(t.assert_target.call_count, 6)
            self.assertEqual(t.allowance.call_args_list, [unittest.mock.call(m.DOCTOR_TIMEOUT)] * 3)
            self.assertEqual(command.call_args_list, [unittest.mock.call(["pnpm", "--silent", "run", "compose:doctor"], t.env, 20, stage) for stage in stages])
            self.assertEqual(t.save.call_count, 3)
            self.assertEqual([json.loads(line.split(":", 1)[1]) for line in output.getvalue().splitlines()], receipts)
            with self.assertRaises(m.Error):
                t.doctor("project-stopped")
            self.assertEqual(command.call_count, 3)

    def test_failed_phase_or_replaced_daemon_never_records_diagnostic(self):
        for cause in ("code", "daemon", "timeout"):
            t = m.Trial.__new__(m.Trial)
            t.env = {"STDU_COMPOSE_PROJECT": PROJECT}
            t.ledger = {}
            t.assert_target = Mock(side_effect=[None, m.Error("daemon changed")] if cause == "daemon" else None)
            t.allowance = Mock(return_value=20)
            t.save = Mock()
            result = doctor_fixture("infra-ready")
            if cause == "code":
                result["exit_code"] = 2
            with patch.object(m, "run_doctor_command", return_value=result, side_effect=m.Error("bounded timeout") if cause == "timeout" else None) as command, contextlib.redirect_stdout(io.StringIO()) as output:
                with self.assertRaises(m.Error):
                    t.doctor("compose-ready")  # cannot skip the first phase
                command.assert_not_called()
                with self.assertRaises(m.Error):
                    t.doctor("infra-ready")
                self.assertEqual(t.ledger["compose_doctor"], [])
                t.save.assert_not_called()
                self.assertEqual(output.getvalue(), "")


class EvidenceTests(unittest.TestCase):
    def test_exact_outage_readiness_and_no_extra_field(self):
        live = [(200, {"status": "ok"})] * 3
        ready = [(503, {"status": "not_ready", "checks": {"postgres": "down", "redis": "up"}}), (503, {"status": "not_ready"}), (503, {"status": "not_ready"})]
        self.assertTrue(m.health_matches(live, ready, "postgres"))
        for changed in (
            [(200, ready[0][1]), *ready[1:]],
            [(503, {"status": "not_ready", "checks": {"postgres": "up", "redis": "down"}}), *ready[1:]],
            [ready[0], (503, {"status": "not_ready", "extra": "secret"}), ready[2]],
            [ready[0], ready[1], (200, {"status": "ready"})],
        ):
            self.assertFalse(m.health_matches(live, changed, "postgres"))
        self.assertFalse(m.health_matches([(500, {"status": "ok"}), *live[1:]], ready, "postgres"))
        healthy = [(200, {"status": "ready", "checks": {"postgres": "up", "redis": "up"}}), (200, {"status": "ready"}), (200, {"status": "ready"})]
        self.assertTrue(m.health_matches(live, healthy))

    def test_each_persistent_witness_and_aof_failure_is_detected(self):
        t = m.Trial.__new__(m.Trial)
        t.run_id = LABELS["stdu.run.id"]
        results = [t.run_id, f"1:{t.run_id}\n2:{t.run_id}", t.run_id, "appendonly\nyes", "appendfsync\nalways", t.run_id]
        t.execute = Mock(side_effect=results)
        t.sentinel()
        for index in range(len(results)):
            bad = list(results)
            bad[index] = "changed"
            t.execute = Mock(side_effect=bad)
            with self.assertRaises(m.Error):
                t.sentinel()

    def test_pg_query_only_exact_unix_sockets_and_expected_user(self):
        t = m.Trial.__new__(m.Trial)
        t.run_id = LABELS["stdu.run.id"]
        t.execute = Mock(return_value="1")
        self.assertEqual(t.pg("SELECT 1;"), "1")
        self.assertIn("/var/run/postgresql", t.execute.call_args.args)
        self.assertEqual(t.execute.call_args.kwargs["user"], "postgres")
        root = "/tmp/stdu-m1-" + t.run_id
        self.assertEqual(t.pg("SELECT 1;", root + "/socket", 25432), "1")
        calls = t.execute.call_count
        for path, port in (("127.0.0.1", 5432), ("/other", 25432), (root + "/socket", 5432), ("/var/run/postgresql", 25432)):
            with self.assertRaises(m.Error):
                t.pg("SELECT 1;", path, port)
        self.assertEqual(t.execute.call_count, calls)

    def backup_trial(self, fail=None):
        t = m.Trial.__new__(m.Trial)
        t.run_id = LABELS["stdu.run.id"]
        t.deadline = time.monotonic() + 120
        t.ledger = {}
        t.save = Mock()
        t.observe = Mock()
        t.service = Mock(side_effect=lambda s: {"id": CID if s == "postgres" else s})
        t.inspect = Mock(side_effect=lambda kind, ident: {"State": {"Running": ident == CID, "Health": {"Status": "healthy"}}, "NetworkSettings": {"Ports": {"5432/tcp": None}}})
        root = "/tmp/stdu-m1-" + t.run_id
        locale = {"collate": "en_US.utf8", "ctype": "en_US.utf8", "provider": "c", "locale": None, "encoding": "UTF8"}
        fact = {"tables": 90, "rows": 100, "row_manifest_sha": "d" * 64, "schema": {"objects": 1001, "foreign_keys": 67, "sha": "e" * 64}, "witness": t.run_id, "related_witness_count": 2}
        t.pg_facts = Mock(return_value=fact)
        def pg(sql, socket="/var/run/postgresql", port=5432, **kwargs):
            target = port == 25432
            if "pg_stat_activity" in sql or "SELECT count(*) FROM pg_class" in sql:
                return "0"
            if "system_identifier" in sql:
                return "9876543210987654" if target and fail != "same_system" else "1234567890123456"
            if "data_directory" in sql:
                return root + "/data" if target else "/var/lib/postgresql/18/docker"
            if "jsonb_build_object('collate'" in sql:
                return json.dumps(locale)
            if "listen_addresses" in sql:
                return "" if fail != "network_listener" else "*"
            if "unix_socket_directories" in sql:
                return root + "/socket"
            if "SHOW port" in sql:
                return "25432"
            if "DO $$" in sql:
                if fail == "orphan":
                    raise m.Error("restored FK failed")
                return ""
            raise AssertionError(sql)
        t.pg = Mock(side_effect=pg)
        def execute(service, *args, **kwargs):
            self.assertEqual(service, "postgres")
            self.assertEqual(kwargs["user"], "postgres")
            if args[0] == "stat":
                return "10000"
            if args[0] == "sha256sum":
                return "a" * 64 + "  archive"
            if args[0] == "sed":
                return "123" if args[-1].startswith(root) else "321"
            if args[0] == "pg_ctl" and fail == "start_timeout":
                raise m.Error("start timeout")
            if args[0] == "pg_restore" and fail == "restore_failure":
                raise m.Error("restore failure")
            if args[0] == "sh" and fail == "stop_failure":
                raise m.Error("stop timeout")
            return ""
        t.execute = Mock(side_effect=execute)
        return t

    def test_backup_actual_command_plan_and_timed_scope(self):
        t = self.backup_trial()
        t.backup()
        evidence = t.ledger["logical_backup"]
        m.verify_backup(evidence, t.run_id)
        commands = [c.args for c in t.execute.call_args_list]
        capture = next(c for c in commands if c[1] == "pg_dump")
        restore = next(c for c in commands if c[1] == "pg_restore")
        start = next(c for c in commands if c[1] == "pg_ctl")
        stop = commands[-1]
        self.assertIn("/var/run/postgresql", capture)
        self.assertIn("5432", capture)
        self.assertIn("--single-transaction", restore)
        self.assertIn("25432", restore)
        self.assertIn("/tmp/stdu-m1-" + t.run_id + "/socket", restore)
        self.assertTrue(any("listen_addresses=''" in a for a in start))
        self.assertIn("pg_ctl -D", stop[3])
        t.observe.assert_called_once_with("logical-backup-restore")

    def test_backup_failure_paths_attempt_bounded_exact_shutdown_and_never_report_success(self):
        for failure in ("start_timeout", "same_system", "network_listener", "restore_failure", "orphan", "stop_failure"):
            t = self.backup_trial(failure)
            with self.assertRaises(m.Error):
                t.backup()
            self.assertEqual(t.execute.call_args.args[1], "sh")
            self.assertEqual(t.execute.call_args.kwargs["timeout"], 40)
            t.observe.assert_not_called()
            evidence = t.ledger["logical_backup"]
            self.assertTrue(evidence.get("restore_error") or evidence.get("shutdown_error"))
            if failure == "start_timeout":
                self.assertEqual(evidence["target_shutdown"], "START_UNCONFIRMED_RETAIN")
            elif failure == "stop_failure":
                self.assertEqual(evidence["target_shutdown"], "BLOCKED")

    def fake_ledger(self, directory, n, *, restart_replacements=True):
        run = str(n) * 32
        project = "stdu-m1-" + run
        labels = {"stdu.task.id": m.TASK, "stdu.run.id": run, "com.docker.compose.project": project}
        resources = []
        stamp = lambda phase, offset=0: (dt.datetime.fromisoformat(STAMP) + dt.timedelta(seconds=phase * 10 + offset)).isoformat()
        ops = ["infra:up", "compose:up", "stop:postgres", "start:postgres", "stop:redis", "start:redis", "compose:stop", "backup-source:start", "backup:independent-pgdata", "backup-source:stop", "compose:up:restart"]
        intents = [{"operation": op, "outcome": "CONFIRMED", "at": stamp(i), "creation": i < 2, "replacement_services": sorted(m.REPLACEMENT_OPERATIONS.get(op, ())), "prior_owned": []} for i, op in enumerate(ops)]
        def make(kind, name, phase=1, **detail):
            record = {"kind": kind, "name": name, "labels": labels, "creation": stamp(phase, 1), "confirmed_at": stamp(phase, 2), "verified_absent_at": stamp(11), "creation_intent": phase, "cleanup": "ABSENT", **detail}
            if kind in ("container", "image", "network"):
                record["id"] = ("sha256:" if kind == "image" else "") + f"{n * 100 + len(resources):064x}"
            resources.append(record)
            return record
        shared = {tag: {"id": I, "digests": [tag + "@" + I], "retention": "SHARED_PRESERVE"} for tag in m.SHARED.values()}
        images = {}
        for service in sorted(m.BUILT):
            tag = project + "-" + service + ":latest"
            images[service] = make("image", tag, tags=[tag])["id"]
        for service in sorted(m.SERVICES):
            detail = {"service": service, "labels": {**labels, "com.docker.compose.service": service}, "image_id": images[service] if service in m.BUILT else shared[m.SHARED[service]]["id"], "mounts": [] if service not in m.MOUNTS else [[project + "_" + m.MOUNTS[service][0], m.MOUNTS[service][1]]]}
            origin = 0 if service in m.DEPENDENCIES else 1
            name = project + "-" + service + "-1"
            old = make("container", name, phase=origin, **detail)
            if service in m.DEPENDENCIES or restart_replacements:
                phase = 1 if service in m.DEPENDENCIES else 10
                new = make("container", name, phase=phase, **detail, replaces=old["id"])
                old.update(cleanup="ABSENT_COMPOSE_RECREATE", verified_absent_at=stamp(phase, 2), replaced_by=new["id"], replacement_intent=phase)
                intents[phase]["prior_owned"].append(m.prior_identity(old))
        for vol in sorted(m.VOLUMES):
            make("volume", project + "_" + vol, driver="local", retention="DISPOSABLE_LAB", authorization=m.AUTHORIZATION)
        make("network", project + "_backend", phase=0)
        ledger = {"run": run, "project": project, "trial": n, "task": m.TASK, "source_commit": "f" * 40, "docker": {"context": "default", "endpoint": "unix:///var/run/docker.sock", "daemon_id": "same"}, "authorization": m.AUTHORIZATION, "observations": m.STAGES, "result": "PASS_REAL_ORDINARY_LIFECYCLE", "cleanup": "CONFIRMED", "uncertain": False, "residual": [], "evidence_saved_before_cleanup": True, "foreign_resources_untouched": True, "ports_released": list(m.PORTS), "checkout_restore": "CONFIRMED", "foreign_before": {}, "foreign_after": {}, "intents": intents, "resources": resources, "shared_images": shared}
        fact = {"tables": 90, "rows": 100, "row_manifest_sha": "d" * 64, "schema": {"objects": 1001, "foreign_keys": 67, "sha": "e" * 64}, "witness": run, "related_witness_count": 2}
        ledger["compose_doctor"] = [doctor_fixture(stage) for stage in ("infra-ready", "compose-ready", "project-stopped")]
        ledger["logical_backup"] = {"profile": "SYNTHETIC_DB_ONLY_NO_OWNER_ACL_NOT_PAIRED", "source_container_id": next(r["id"] for r in resources if r.get("service") == "postgres" and r["cleanup"] == "ABSENT"), "source_system_id": f"123456789012345{n}", "target_system_id": f"987654321098765{n}", "source_data_directory": "/var/lib/postgresql/18/docker", "target_data_directory": "/tmp/stdu-m1-" + run + "/data", "target_socket_directory": "/tmp/stdu-m1-" + run + "/socket", "target_port": 25432, "capture_ms": 125, "restore_ms": 256, "archive_bytes": 10000, "archive_sha": "c" * 64, "source_before": fact, "source_after": copy.deepcopy(fact), "target_after": copy.deepcopy(fact), "target_shutdown": "CONFIRMED", "source_clients_quiescent": True, "target_fk_rejects_orphan": True, "target_postmaster_pid": "123", "source_postmaster_pid": "321", "source_locale": {"provider": "c"}, "target_locale": {"provider": "c"}, "timing_scope": "MONOTONIC_WALL_MS_INCLUDING_DOCKER_EXEC_EXCLUDING_SETUP_AND_VERIFICATION"}
        ledger["operator_target"] = {"actual_commands_refused": ["role", "deploy"], "same_cluster_other_db": True, "both_snapshots_unchanged": True, "no_secret_output": True, "approved_role": True, "approved_deploy": True, "repeat_noop": True, "stale_receipt_stop_refused": True, "resources_unchanged": True, "original_receipt_restored": True}
        path = directory / run
        path.mkdir()
        file = path / "ledger.json"
        file.write_text(json.dumps(ledger))
        return file, ledger

    def test_three_distinct_ledgers_fail_closed_on_lost_witness_or_reused_identity(self):
        with tempfile.TemporaryDirectory() as work, contextlib.redirect_stdout(io.StringIO()):
            directory = Path(work)
            first = self.fake_ledger(directory, 1)
            second = self.fake_ledger(directory, 2, restart_replacements=False)
            third = self.fake_ledger(directory, 3)
            m.verify_ledgers(directory, "f" * 40)
            file, original = third
            for mutate in (
                lambda d: d.pop("compose_doctor"),
                lambda d: d["compose_doctor"].pop(),
                lambda d: d["compose_doctor"].reverse(),
                lambda d: d["compose_doctor"][2].update(exit_code=0),
                lambda d: d["compose_doctor"][1]["report"].update(status="INCOMPLETE"),
                lambda d: d["compose_doctor"][0]["report"]["services"][2].update(state="running"),
                lambda d: d["compose_doctor"][2]["report"]["services"][4].update(state="paused"),
                lambda d: d["compose_doctor"][1]["report"]["services"][0].update(secret="SYNTHETIC_SECRET"),
                lambda d: d.pop("operator_target"),
                lambda d: d["operator_target"].update(repeat_noop=False),
                lambda d: d["operator_target"].update(original_receipt_restored=False),
                lambda d: d["operator_target"].update(actual_commands_refused=["role"]),
                lambda d: d.update(cleanup="BLOCKED"),
                lambda d: d.update(ports_released=[]),
                lambda d: d.update(observations=m.STAGES[:-1]),
                lambda d: d["resources"][0].update(id=first[1]["resources"][0]["id"]),
                lambda d: next(r for r in d["resources"] if r["kind"] == "volume").update(authorization="unapproved"),
                lambda d: d["intents"][0].update(outcome="PENDING"),
                lambda d: d["intents"][10].update(replacement_services=sorted(m.SERVICES)),
                lambda d: d["intents"][10].update(prior_owned=[]),
                lambda d: next(r for r in d["resources"] if r.get("service") == "api" and r["cleanup"] == "ABSENT").update(replaces="f" * 64),
                lambda d: next(r for r in d["resources"] if r.get("service") == "api" and r["cleanup"] == "ABSENT").update(image_id="sha256:" + "f" * 64),
                lambda d: next(r for r in d["resources"] if r.get("service") == "api" and r["cleanup"] == "ABSENT_COMPOSE_RECREATE").update(verified_absent_at=STAMP),
                lambda d: next(r for r in d["resources"] if r.get("service") == "postgres" and r["cleanup"] == "ABSENT").update(creation_intent=10),
                lambda d: next(r for r in d["resources"] if r["kind"] == "volume").update(creation_intent=10),
                lambda d: next(r for r in d["resources"] if r["kind"] == "network").update(creation_intent=10),
                lambda d: d["logical_backup"].update(restore_ms=0),
                lambda d: d["logical_backup"].update(target_system_id=d["logical_backup"]["source_system_id"]),
                lambda d: d["logical_backup"].update(source_system_id=first[1]["logical_backup"]["source_system_id"]),
                lambda d: d["logical_backup"]["target_after"].update(row_manifest_sha="a" * 64),
                lambda d: d["logical_backup"]["source_after"]["schema"].update(foreign_keys=66),
                lambda d: d["logical_backup"].update(target_shutdown="STOP_INTENT"),
                lambda d: d["logical_backup"].update(source_container_id="f" * 64),
                lambda d: d["logical_backup"].update(target_fk_rejects_orphan=False),
                lambda d: d["logical_backup"].update(target_socket_directory="/var/run/postgresql"),
            ):
                changed = copy.deepcopy(original)
                mutate(changed)
                file.write_text(json.dumps(changed))
                with self.assertRaises(m.Error):
                    m.verify_ledgers(directory, "f" * 40)
                file.write_text(json.dumps(original))


if __name__ == "__main__":
    unittest.main()
