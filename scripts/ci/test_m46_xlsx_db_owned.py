"""Offline-only host boundary controls. No Docker, DB, scanner or real source IO."""

from __future__ import annotations

import contextlib
import copy
import importlib.util
import io
import json
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "xlsx_db_owned_policy", ROOT / "scripts/m46-xlsx-db-owned-run.py"
)
assert SPEC is not None and SPEC.loader is not None
host = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(host)


class HostBoundary(unittest.TestCase):
    def test_exact_oracle_3_20_96_no_literal_values(self):
        value = object.__new__(host.XlsxTrial).expected_fixtures()
        self.assertEqual([x["fixtureId"] for x in value], list(host.CASES))
        self.assertEqual(sum(len(x["members"]) for x in value), 20)
        self.assertEqual(sum(len(x["occurrences"]) for x in value), 96)
        self.assertEqual([x["literalBytes"] for x in value], [183, 183, 239])
        encoded = host.canonical(value)
        self.assertNotIn(host.oracle.dry.AV_CONTROL.encode("ascii"), encoded)
        self.assertNotIn(b'"raw":', encoded)
        self.assertNotIn(b'"value":', encoded)
        self.assertNotIn(b'"storage_key":', encoded)

    def test_bounded_raw_stdout_before_decode(self):
        for size in (64, 65):
            with subprocess.Popen(
                [
                    sys.executable,
                    "-I",
                    "-B",
                    "-c",
                    "import sys; sys.stdout.buffer.write(b' '*int(sys.argv[1]))",
                    str(size),
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
            ) as child:
                if size == 64:
                    self.assertEqual(host._read_output(child, time.monotonic() + 3, 64), b" " * 64)
                else:
                    with self.assertRaises(host.Error):
                        host._read_output(child, time.monotonic() + 3, 64)

    def test_marker_read_cannot_swallow_following_receipt(self):
        with subprocess.Popen(
            [sys.executable, "-I", "-B", "-c", "print('CLAIMED'); print('RECORDED'); print('{}')"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        ) as child:
            stop = time.monotonic() + 3
            self.assertEqual(
                host._read_output(child, stop, 64, marker=b"RECORDED\n"), b"CLAIMED\nRECORDED\n"
            )
            self.assertEqual(host._read_output(child, stop, 64), b"{}\n")

    def test_component_projection_of_metadata_only_controlled_vectors(self):
        # Pure shape/negative regression for the host projection, NOT a DB or
        # scanner result. Vectors are explicitly CONTROLLED and generated only.
        package = ROOT / "services/m46-xlsx-evaluation"
        with patch.object(sys, "path", [str(package), *sys.path]):
            vectors = importlib.import_module("db_verify.controlled_vectors")
        now = int(time.time() * 1000)
        date = datetime.fromtimestamp((now - 3600000) / 1000, UTC).strftime(
            "%Y-%m-%dT%H:%M:%S.000Z"
        )
        epoch = ["ClamAV 1.4.7", "28224", date]
        receipts = []
        for i, recipe in enumerate(host.CASES):
            snapshot = {
                "mode": "CONTROLLED",
                "fixture_id": recipe,
                "scanner_engine": epoch[0],
                "scanner_db_version": epoch[1],
                "scanner_db_date": epoch[2],
                "scanner_fingerprint": host.digest(host.canonical(epoch)),
                "scanner_instance": "12345678-1234-1234-1234-123456789abc:7:8",
            }
            start = now - 1000 + i * 20
            vector = host.parse(
                vectors.verifier_candidate(
                    host.canonical(snapshot),
                    snapshot,
                    start,
                    start + 10,
                    start + 1,
                    start + 9,
                ).decode("ascii")
            )
            receipts.append(vector)
        t = object.__new__(host.XlsxTrial)
        t.validate_component_observations(receipts)
        missing = copy.deepcopy(receipts)
        hit = missing[-1]["document"]["occurrences"][-1]
        self.assertEqual(hit["streamId"], 42)
        hit.update(scannerReply="NO_DETECTION", signature=None)
        with self.assertRaises((ValueError, host.Error)):
            t.validate_component_observations(missing)
        misplaced = copy.deepcopy(receipts)
        misplaced[0]["calibration"] = misplaced[-1]["calibration"]
        with self.assertRaises((ValueError, host.Error)):
            t.validate_component_observations(misplaced)

    def test_exact_http_status_receipts_and_bounded_diagnostics(self):
        exact = {"staffDenied": 404, "guestDenied": 401, "extractionDenied": 404}
        self.assertTrue(host.exact_http_denial(exact))
        for bad in (
            {**exact, "staffDenied": 403},
            {**exact, "guestDenied": 404},
            {**exact, "extractionDenied": 500},
            {**exact, "guestDenied": True},
            {**exact, "staffDenied": "404"},
            {**exact, "extra": 404},
        ):
            self.assertFalse(host.exact_http_denial(bad))
        valid = b"XLSX_HTTP_STAGE:staff-download:ASSERTION:404:FILE_NOT_ACCESSIBLE\n"
        expected = "XLSX HTTP deny refused: staff-download:ASSERTION:404:FILE_NOT_ACCESSIBLE"
        self.assertEqual(host.http_failure("deny", valid), expected)
        fallback = "XLSX HTTP deny refused: no recognized diagnostic"
        for unsafe in (
            valid + b"SECRET\n",
            b"XLSX_HTTP_STAGE:staff-download:ASSERTION:404:SECRET\n",
            b"XLSX_HTTP_STAGE:guest-create:ASSERTION:404:FILE_NOT_ACCESSIBLE\n",
            b"XLSX_HTTP_STAGE:staff-download:SECRET:404:FILE_NOT_ACCESSIBLE\n",
            valid.replace(b":404:", b":999:"),
            b"\xff" * 161,
        ):
            self.assertEqual(host.http_failure("deny", unsafe), fallback)
        # Exercise the actual bounded HTTP path with a local subprocess double.
        # A nonzero child is never accepted as a receipt; only the fixed
        # vocabulary reaches the error. Stderr is always discarded.
        t = object.__new__(host.XlsxTrial)
        t.client = {}
        t.binary = "docker"
        t.service = lambda service: "owned-api"
        popen = subprocess.Popen
        for output, message in [(valid, expected), (valid + b"SECRET\n", fallback)]:
            with self.subTest(output=output):

                def child(args, output=output, **kw):
                    self.assertEqual(
                        args,
                        [
                            "docker",
                            "exec",
                            "-i",
                            "owned-api",
                            "node",
                            "/app/m46-xlsx-db-http.mjs",
                            "deny",
                        ],
                    )
                    self.assertEqual(kw["stderr"], subprocess.DEVNULL)
                    return popen(
                        [
                            sys.executable,
                            "-I",
                            "-B",
                            "-c",
                            "import sys; sys.stdout.buffer.write("
                            + repr(output)
                            + "); sys.exit(1)",
                        ],
                        **kw,
                    )

                with patch.object(host.subprocess, "Popen", side_effect=child):
                    with self.assertRaises(host.Error) as caught:
                        t.http("deny", {})
                self.assertEqual(str(caught.exception), message)

    def test_actual_http_helper_frozen_download_contract_offline(self):
        # Run the committed helper with an in-process fetch double, never a
        # server, socket, Docker daemon, DB or private source. The response
        # shapes mirror the frozen REQB-22 404 FILE_NOT_ACCESSIBLE / guest 401.
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node required for isolated HTTP helper test")
        hook = r"""
const inquiry = '11111111-1111-4111-8111-111111111111';
const document = '22222222-2222-4222-8222-222222222222';
const engineer = '46000000-0000-4000-8000-000000000022';
const requestId = '33333333-3333-4333-8333-333333333333';
const selector = process.env.TEST_CASE;
const envelope = (data, headers = {}) => Response.json({data}, {headers});
const messages = {
  FILE_NOT_ACCESSIBLE:'The file metadata is not accessible.',
  AUTH_REQUIRED:'Authentication is required.',
  NOT_FOUND:'The requested resource was not found.',
};
const error = (status, code, extra = {}, headers = {}) => Response.json(
  {code, message:messages[code] ?? 'fixed test message', requestId, ...extra}, {status,headers});
let version = 1;
globalThis.fetch = async (url, options) => {
  const u = new URL(url);
  if (u.origin !== 'http://127.0.0.1:3001') throw Error('unexpected origin');
  const p = u.pathname, m = options.method;
  if (p === '/v1/staff/auth/csrf') return envelope({token:'synthetic'});
  if (p === '/v1/staff/auth/login' && m === 'POST')
    return envelope({}, {'Set-Cookie':'session=synthetic; HttpOnly'});
  if (p === '/v1/staff/auth/me') return envelope({id:engineer});
  if (p === `/v1/staff/inquiries/${inquiry}`) return envelope({}, {etag:'"1"'});
  if (['manager','transition','engineer'].some(s => p === `/v1/staff/inquiries/${inquiry}/${s}`)) {
    if (options.headers['If-Match'] !== `"${version}"`) throw Error('bad version');
    return envelope({}, {etag:`"${++version}"`});
  }
  if (p === `/v1/staff/inquiries/${inquiry}/documents`) return envelope([{
    id:document, securityState:'SCAN_ERROR',
    detectedMimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }]);
  if (p === `/v1/staff/specifications/inquiries/${inquiry}/documents/${document}/extractions`
      && m === 'POST') {
    if (selector === 'extraction-message') return error(404,'NOT_FOUND',{message:'PRIVATE_SECRET'});
    if (selector === 'extraction-attachment')
      return error(404,'NOT_FOUND',{}, {'Content-Disposition':'attachment; filename=x'});
    if (selector === 'extraction-shape') return error(404,'NOT_FOUND',{data:'PRIVATE_SECRET'});
    return error(404,'NOT_FOUND');
  }
  if (p === `/v1/staff/specifications/inquiries/${inquiry}/extractions`) return envelope([]);
  if (p === `/v1/staff/inquiries/${inquiry}/documents/${document}/download`) {
    if (options.headers.Cookie) {
      if (selector === 'staff-not-found') return error(404,'NOT_FOUND');
      if (selector === 'staff-internal') return error(500,'INTERNAL_ERROR');
      if (selector === 'staff-unknown') return error(404,'PRIVATE_SECRET');
      if (selector === 'staff-source')
        return error(404,'FILE_NOT_ACCESSIBLE',{data:'PRIVATE_SECRET'});
      if (selector === 'staff-bytes') return new Response('PRIVATE_SECRET',{status:404});
      if (selector === 'staff-message')
        return error(404,'FILE_NOT_ACCESSIBLE',{message:'PRIVATE_SECRET'});
      if (selector === 'staff-attachment')
        return error(404,'FILE_NOT_ACCESSIBLE',{}, {'Content-Disposition':'attachment'});
      return error(404,'FILE_NOT_ACCESSIBLE');
    }
    if (selector === 'guest-swapped') return error(404,'FILE_NOT_ACCESSIBLE');
    if (selector === 'guest-message') return error(401,'AUTH_REQUIRED',{message:'PRIVATE_SECRET'});
    if (selector === 'guest-attachment')
      return error(401,'AUTH_REQUIRED',{}, {'Content-Disposition':'attachment'});
    if (selector === 'guest-shape') return error(401,'AUTH_REQUIRED',{extra:'PRIVATE_SECRET'});
    return error(401,'AUTH_REQUIRED');
  }
  if (p === '/v1/staff/auth/logout') return envelope({});
  throw Error('unexpected request');
};
"""
        with tempfile.TemporaryDirectory() as td:
            preload = Path(td) / "mock-fetch.mjs"
            preload.write_text(hook, encoding="ascii")
            cases = {
                "exact": None,
                "staff-not-found": "staff-download:ASSERTION:404:NOT_FOUND",
                "staff-internal": "staff-download:STATUS_MISMATCH:500:INTERNAL_ERROR",
                "staff-unknown": "staff-download:ASSERTION:404:NO_CODE",
                "staff-source": "staff-download:ASSERTION:404:FILE_NOT_ACCESSIBLE",
                "staff-bytes": "staff-download:ASSERTION:404:NO_CODE",
                "guest-swapped": "guest-download:STATUS_MISMATCH:404:FILE_NOT_ACCESSIBLE",
                "staff-message": "staff-download:ASSERTION:404:FILE_NOT_ACCESSIBLE",
                "staff-attachment": "staff-download:ASSERTION:404:FILE_NOT_ACCESSIBLE",
                "guest-message": "guest-download:ASSERTION:401:AUTH_REQUIRED",
                "guest-attachment": "guest-download:ASSERTION:401:AUTH_REQUIRED",
                "guest-shape": "guest-download:ASSERTION:401:AUTH_REQUIRED",
                "extraction-message": "staff-extract:ASSERTION:404:NOT_FOUND",
                "extraction-attachment": "staff-extract:ASSERTION:404:NOT_FOUND",
                "extraction-shape": "staff-extract:ASSERTION:404:NOT_FOUND",
            }
            for case, refusal in cases.items():
                with self.subTest(case=case):
                    child = subprocess.run(
                        [
                            node,
                            "--import",
                            preload.as_uri(),
                            str(ROOT / "scripts/m46-xlsx-db-http.mjs"),
                            "deny",
                        ],
                        env={
                            "M46_ISOLATED_SCAN": "v1",
                            "APP_ENV": "development",
                            "NODE_ENV": "test",
                            "M46_ENGINEER_PASSWORD": "A" * 46,
                            "TEST_CASE": case,
                        },
                        input=host.canonical(
                            {
                                "inquiryId": "11111111-1111-4111-8111-111111111111",
                                "documentId": "22222222-2222-4222-8222-222222222222",
                            }
                        ),
                        capture_output=True,
                        timeout=15,
                        check=False,
                    )
                    self.assertEqual(child.stderr, b"")
                    self.assertNotIn(b"PRIVATE_SECRET", child.stdout)
                    if refusal is None:
                        self.assertEqual(child.returncode, 0)
                        self.assertTrue(
                            host.exact_http_denial(host.parse(child.stdout.decode("ascii")))
                        )
                    else:
                        self.assertEqual(child.returncode, 1)
                        self.assertEqual(
                            child.stdout, ("XLSX_HTTP_STAGE:" + refusal + "\n").encode("ascii")
                        )
                        self.assertEqual(
                            host.http_failure("deny", child.stdout),
                            "XLSX HTTP deny refused: " + refusal,
                        )

    def test_closed_parser_and_expired_deadline(self):
        with self.assertRaises(host.Error):
            host._remaining(time.monotonic())
        for body in ('{"x":1,"x":1}', '{"x":1.0}', '{"x":NaN}'):
            with self.assertRaises((ValueError, host.Error)):
                host.parse(body)

    def test_real_readback_refuses_late_ambiguous_and_missing_commit(self):
        # Exercise the actual host readback method with bounded response doubles,
        # not a mock of the guard itself. None of these is a genuine SQL receipt.
        t = object.__new__(host.XlsxTrial)
        t.installation_run = str(uuid.uuid4())
        t.ledger = {"databaseProof": False, "receipts": [], "ownerReadback": []}
        fixture = t.expected_fixtures()[0]
        identity = {k: str(uuid.uuid4()) for k in ("documentId", "jobId", "intentId", "inquiryId")}
        receipt = dict.fromkeys(host.RECEIPT_KEYS, None)
        bound = {"claimed_ms": 1000, "deadline_ms": 181000, "now_ms": 1200}
        receipt.update(claimed_ms=1000, deadline_ms=181000, closed_at_ms=180999)
        row = {"receipt": receipt, "raw": {}, "verifier": {}, "facts": True, "observed_ms": 181000}
        # At exact equality, the final locked statement may have completed
        # earlier but committed readback does not meet the absolute deadline.
        with self.subTest(case="late"):
            t.owner_query = lambda *_a, **_k: json.dumps(row)
            with self.assertRaisesRegex(host.Error, "committed readback missed"):
                t.readback(fixture, identity, receipt, time.monotonic() + 1, bound)
        # Committed DB readback never proves success after host monotonic expiry,
        # even if a cached/delayed response claimed an earlier DB timestamp.
        with self.subTest(case="host deadline"):
            row["observed_ms"] = 180999
            with self.assertRaises((host.Error, ValueError)):
                t.readback(fixture, identity, receipt, time.monotonic() - 1, bound)
        for response in ("", "null", "[]", "{}"):
            with self.subTest(case="missing", response=response):
                t.owner_query = lambda *_a, response=response, **_k: response
                with self.assertRaises((host.Error, ValueError, TypeError, KeyError)):
                    t.readback(fixture, identity, receipt, time.monotonic() + 1, bound)

        def ambiguous(*_a, **_k):
            raise subprocess.TimeoutExpired("synthetic-owner-readback", 1)

        with self.subTest(case="ambiguous"):
            t.owner_query = ambiguous
            with self.assertRaises(subprocess.TimeoutExpired):
                t.readback(fixture, identity, receipt, time.monotonic() + 1, bound)
        self.assertEqual(t.ledger, {"databaseProof": False, "receipts": [], "ownerReadback": []})

    def test_role_acl_psql_supplies_four_fixed_server_caps_per_tcp_login(self):
        t = object.__new__(host.XlsxTrial)
        t.installation_run = str(uuid.uuid4())
        t.mode = "genuine"
        t.env = {password: "synthetic-test-secret" for _, password in host.DRY_ROLES.values()}
        t.ledger = {"roleAcl": {}}
        t.service = lambda service: "exact-owned-db"
        t.save = lambda: None
        t.observed = lambda note: None
        with patch.object(host.base, "run", return_value="t") as run:
            t.login_acl()
        self.assertEqual(run.call_count, 3)
        for args_call, (kind, (role, password)) in zip(
            run.call_args_list, host.DRY_ROLES.items(), strict=True
        ):
            argv = args_call.args[0]
            options = [argv[i + 1] for i, value in enumerate(argv) if value == "-e"]
            self.assertEqual(
                options,
                [
                    "PGPASSWORD=" + t.env[password],
                    "PGCONNECT_TIMEOUT=3",
                    "PGOPTIONS=-c lock_timeout=1500 -c statement_timeout=3500 "
                    "-c transaction_timeout=5000 -c idle_in_transaction_session_timeout=1000",
                ],
            )
            self.assertEqual(argv[argv.index("-h") + 1], "127.0.0.1")
            self.assertEqual(argv[argv.index("-U") + 1], role)
            self.assertIn("m46.xlsx_dry_identity()", args_call.kwargs["data"])
            self.assertIs(t.ledger["roleAcl"][kind], True)

    def test_exact_rendered_compose_shape_keeps_decimal_cpu_out_of_proof_parser(self):
        # Docker Compose v2.40.3 actually renders cpus as JSON number 0.5
        # for these three services, not string or integer. Reproduce the
        # normalized closed topology without invoking a daemon or downloaded binary.
        with tempfile.TemporaryDirectory() as td:
            for mode in ("genuine", "controlled"):
                with self.subTest(mode=mode):
                    t = object.__new__(host.XlsxTrial)
                    t.mode = mode
                    t.id = "f" * 32
                    t.project = "stdu-m46-" + t.id
                    t.sig = Path(td)
                    t.compose = ["docker", "compose", "-p", t.project]
                    t.list_ids = lambda *args: set()
                    t.observed = lambda note: None
                    t.expected_env = lambda name: (
                        {"HOME": "/tmp"} if name == "m46-xlsx-fixtures" else {}
                    )
                    t.expected_mounts = lambda name: {}
                    names = host.GENUINE if mode == "genuine" else host.CONTROL
                    nets = (
                        {"m46-db", "m46-cache", "m46-stream", "m46-scan", "m46-signature-egress"}
                        if mode == "genuine"
                        else {"m46-db"}
                    )
                    config = {
                        "services": {},
                        "networks": {
                            network: {
                                "internal": network != "m46-signature-egress",
                                "labels": {host.base.LABEL: t.id},
                            }
                            for network in nets
                        },
                    }
                    for name in sorted(names):
                        service = {
                            "labels": {host.base.LABEL: t.id},
                            "environment": t.expected_env(name),
                            "networks": {n: {} for n in host.NETWORKS[name]},
                        }
                        config["services"][name] = service
                        if name == "m46-xlsx-fixtures":
                            service["network_mode"] = "none"
                        if name in ("m46-xlsx-fixtures", "m46-xlsx-monitor", "m46-xlsx-raw"):
                            fixture = name == "m46-xlsx-fixtures"
                            mem = (128 if fixture else 256) * 1024**2
                            service.update(
                                user="65532:65532" if fixture else "1000:1000",
                                read_only=True,
                                cap_drop=["ALL"],
                                security_opt=["no-new-privileges:true"],
                                ipc="none",
                                mem_limit=mem,
                                memswap_limit=mem,
                                cpus=0.5,
                                pids_limit=16 if fixture else 64,
                                tmpfs=["/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777"],
                            )
                        if name in ("m46-xlsx-control", "m46-xlsx-verifier"):
                            service.update(
                                user="65532:65532",
                                platform="linux/amd64",
                                read_only=True,
                                cap_drop=["ALL"],
                                security_opt=["no-new-privileges:true"],
                                ipc="none",
                                mem_limit=512 * 1024**2,
                                memswap_limit=512 * 1024**2,
                                cpus=1,
                                pids_limit=16,
                                tmpfs=["/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777"],
                            )
                    if mode == "genuine":
                        config["networks"]["m46-scan"]["ipam"] = {
                            "config": [{"subnet": host.SCANNER_NET}]
                        }
                        config["services"]["m46-clamd"]["networks"]["m46-scan"]["ipv4_address"] = (
                            host.SCANNER_IP
                        )
                        config["services"]["m46-api"]["networks"]["m46-stream"]["aliases"] = [
                            "m46-api-stream"
                        ]
                    text = json.dumps(config, separators=(",", ":"))

                    def normalized(args, *, limit, compose_config, text=text, t=t):
                        self.assertEqual(args, t.compose[1:] + ["config", "--format", "json"])
                        self.assertIs(compose_config, True)
                        self.assertEqual(limit, 1000000)
                        return text

                    t.bounded = normalized
                    with (
                        patch.object(host.base, "SERVICES", names),
                        patch.object(host.base, "NETS", nets),
                    ):
                        t.inspect_config()
                        if mode == "genuine":
                            # Evidence still rejects finite decimals. A rounded
                            # near-match or fractional bytes must not pass topology.
                            with self.assertRaises((ValueError, host.Error)):
                                host.parse(text)
                            for corrupted in (
                                text.replace('"cpus":0.5', '"cpus":0.50000000000000001', 1),
                                text.replace('"mem_limit":134217728', '"mem_limit":134217728.5', 1),
                            ):
                                self.assertNotEqual(corrupted, text)
                                t.bounded = lambda *args, corrupted=corrupted, **kwargs: corrupted
                                with self.assertRaises(host.Error):
                                    t.inspect_config()

    def test_trusted_config_decoder_still_refuses_ambiguous_nonfinite_and_oversize(self):
        good = host.parse_compose_config('{"cpus":0.5}')
        self.assertTrue(host.quantity_equals(good["cpus"], "0.5"))
        self.assertFalse(host.quantity_equals(True, 1))
        self.assertFalse(
            host.quantity_equals(host.parse_compose_config('{"bytes":1.1}')["bytes"], 1)
        )
        for bad in (
            '{"cpus":NaN}',
            '{"cpus":Infinity}',
            '{"cpus":0.5,"cpus":1}',
            "[]",
            " " * 1000001,
        ):
            with self.subTest(kind=bad[:20]), self.assertRaises((ValueError, host.Error)):
                host.parse_compose_config(bad)

    def test_scanner_allocation_requires_exact_running_attachment(self):
        cid = "a" * 64
        nid = "b" * 64
        eid = "c" * 64
        run = "d" * 32
        project = "stdu-m46-" + run
        name = project + "_m46-scan"
        network = {
            "Id": nid,
            "Name": name,
            "Internal": True,
            "Driver": "bridge",
            "Scope": "local",
            "Labels": {
                host.base.LABEL: run,
                "com.stdu.task": host.base.TASK,
                "com.docker.compose.project": project,
                "com.docker.compose.network": "m46-scan",
            },
            "IPAM": {"Config": [{"Subnet": host.SCANNER_NET, "Gateway": "172.30.46.1"}]},
            "Containers": {},
        }
        created = {
            "Id": cid,
            "State": {
                "Status": "created",
                "Running": False,
                "Paused": False,
                "Restarting": False,
                "Dead": False,
            },
            "NetworkSettings": {
                "Networks": {
                    name: {
                        "NetworkID": "",
                        "EndpointID": "",
                        "IPAddress": "",
                        "IPAMConfig": {"IPv4Address": host.SCANNER_IP},
                    }
                }
            },
        }

        def verify(container, net, require_running=False):
            host.attest_scanner_attachment(
                container,
                net,
                container_id=cid,
                network_id=nid,
                project=project,
                run=run,
                require_running=require_running,
            )

        # Docker CREATE can expose a requested IPAddress and empty NetworkID
        # without actual endpoint allocation. Both valid created shapes pass.
        for ip in ("", host.SCANNER_IP):
            for net_id in ("", nid):
                c = copy.deepcopy(created)
                c["NetworkSettings"]["Networks"][name].update(IPAddress=ip, NetworkID=net_id)
                verify(c, network)
        running = copy.deepcopy(created)
        running["State"].update(Status="running", Running=True)
        running["NetworkSettings"]["Networks"][name].update(
            NetworkID=nid, EndpointID=eid, IPAddress=host.SCANNER_IP
        )
        live_net = copy.deepcopy(network)
        live_net["Containers"][cid] = {
            "Name": project + "-m46-clamd-1",
            "EndpointID": eid,
            "IPv4Address": host.SCANNER_IP + "/24",
        }
        verify(running, live_net, require_running=True)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(host.Error):
            verify(created, network, require_running=True)
        for initial, live, location, value in [
            (created, network, ("NetworkSettings", "Networks", name, "NetworkID"), "e" * 64),
            (created, network, ("NetworkSettings", "Networks", name, "IPAddress"), "172.30.46.11"),
            (created, network, ("NetworkSettings", "Networks", name, "IPAMConfig"), None),
            (created, network, ("State", "Status"), "exited"),
            (created, network, ("NetworkSettings", "Networks", name, "EndpointID"), eid),
            (created, network, ("State", "Restarting"), True),
            (running, live_net, ("NetworkSettings", "Networks", name, "NetworkID"), ""),
            (running, live_net, ("NetworkSettings", "Networks", name, "NetworkID"), "e" * 64),
            (running, live_net, ("NetworkSettings", "Networks", name, "IPAddress"), ""),
            (running, live_net, ("NetworkSettings", "Networks", name, "IPAddress"), "172.30.46.11"),
            (running, live_net, ("NetworkSettings", "Networks", name, "EndpointID"), ""),
            (running, live_net, ("State", "Running"), False),
            (running, live_net, ("State", "Paused"), True),
            (running, live_net, ("State", "Restarting"), True),
            (running, live_net, ("State", "Dead"), True),
        ]:
            c = copy.deepcopy(initial)
            target = c
            for key in location[:-1]:
                target = target[key]
            target[location[-1]] = value
            with (
                self.subTest(path=location, value=value),
                contextlib.redirect_stderr(io.StringIO()),
                self.assertRaises(host.Error),
            ):
                verify(c, live)
        # Created never permits a missing/wrong owned network identity. Running
        # cannot certify the address without live membership of the exact ID.
        for path, value in [
            (("Id",), "e" * 64),
            (("Labels", host.base.LABEL), "e" * 32),
            (("IPAM", "Config"), [{"Subnet": "172.30.47.0/24"}]),
            (("Containers",), {}),
            (("Internal",), False),
            (("Containers", "e" * 64), {"IPv4Address": host.SCANNER_IP + "/24"}),
            (("Containers", cid, "EndpointID"), "e" * 64),
            (("Containers", cid, "IPv4Address"), "172.30.46.11/24"),
        ]:
            net = copy.deepcopy(live_net)
            dest = net
            for key in path[:-1]:
                dest = dest[key]
            dest[path[-1]] = value
            with (
                self.subTest(net=path),
                contextlib.redirect_stderr(io.StringIO()),
                self.assertRaises(host.Error),
            ):
                verify(running, net)


if __name__ == "__main__":
    unittest.main()
