"""Bounded immutable input, isolated parser execution and combined result."""
from __future__ import annotations

import hashlib
import json
import os
import re
import selectors
import signal
import subprocess
import sys
import time

from .av import scan_av
from .common import (
    AV_VERSION, MAX_INPUT, PARSER_SECONDS, PARSER_VERSION, QPDF_VERSION,
    WORKER_SECONDS, NonEligible,
)

MAX_OUTPUT = 2048
_FIELDS = {"verdict", "reason", "parserVersion", "qpdfVersion"}
_PARSER_REJECTIONS = {"STRUCTURE_INVALID", "UNSUPPORTED_FEATURE", "ENCRYPTED"}
_PARSER_ERRORS = {"PARSER_UNAVAILABLE", "PARSER_RESOURCE_LIMIT", "BYTE_INTEGRITY_MISMATCH"}


def _parser_result(data: bytes, deadline: float):
    stop = min(deadline, time.monotonic() + PARSER_SECONDS)
    env = {"PYTHONNOUSERSITE":"1", "PYTHONDONTWRITEBYTECODE":"1", "LANG":"C.UTF-8", "TZ":"UTC"}
    if "PYTHONPATH" in os.environ:  # trusted installation only, no request-provided path
        env["PYTHONPATH"] = os.environ["PYTHONPATH"]
    try:
        proc = subprocess.Popen(
            [sys.executable, "-m", "catalog_document_scanner._parser_child"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            close_fds=True, env=env, cwd="/", start_new_session=True,
        )
    except OSError:
        raise NonEligible("ERROR","PARSER_UNAVAILABLE")
    output = bytearray()
    sent = 0
    timed = False
    failed = False
    try:
        assert proc.stdin is not None and proc.stdout is not None
        os.set_blocking(proc.stdin.fileno(), False)
        os.set_blocking(proc.stdout.fileno(), False)
        with selectors.DefaultSelector() as sel:
            sel.register(proc.stdin, selectors.EVENT_WRITE)
            sel.register(proc.stdout, selectors.EVENT_READ)
            while sel.get_map():
                remaining = stop - time.monotonic()
                if remaining <= 0:
                    timed = True
                    break
                events = sel.select(remaining)
                if not events:
                    timed = True
                    break
                for item, _ in events:
                    if item.fileobj is proc.stdin:
                        try:
                            n = os.write(proc.stdin.fileno(), data[sent:sent + 65536])
                        except BlockingIOError:
                            continue
                        except BrokenPipeError:
                            sel.unregister(proc.stdin)
                            proc.stdin.close()
                            continue
                        sent += n
                        if sent == len(data):
                            sel.unregister(proc.stdin)
                            proc.stdin.close()
                    else:
                        try:
                            chunk = os.read(proc.stdout.fileno(), 4096)
                        except BlockingIOError:
                            continue
                        if not chunk:
                            sel.unregister(proc.stdout)
                            proc.stdout.close()
                        else:
                            output.extend(chunk)
                            if len(output) > MAX_OUTPUT:
                                failed = True
                                break
                if failed:
                    break
        if not timed and not failed:
            try:
                proc.wait(timeout=max(0.001, stop - time.monotonic()))
            except subprocess.TimeoutExpired:
                timed = True
    except Exception:
        failed = True
    finally:
        if proc.poll() is None:
            proc.kill()  # exact owned child; sandbox prevents descendants
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            failed = True
        if proc.stdin is not None:
            proc.stdin.close()
        if proc.stdout is not None:
            proc.stdout.close()
    if timed or proc.returncode in (-signal.SIGKILL, -signal.SIGXCPU):
        raise NonEligible("ERROR", "PARSER_RESOURCE_LIMIT")
    if failed or proc.returncode != 0 or sent != len(data):
        raise NonEligible("ERROR", "PARSER_UNAVAILABLE")
    try:
        if not output.endswith(b"\n") or output.count(b"\n")!=1:
            raise ValueError()
        def pairs(items):
            result={}
            for key,val in items:
                if key in result: raise ValueError()
                result[key]=val
            return result
        q = json.loads(output.decode("ascii"),object_pairs_hook=pairs)
        if not isinstance(q, dict) or set(q) != _FIELDS:
            raise ValueError()
        if q["verdict"] == "STRUCTURE_OK":
            if q != {"verdict":"STRUCTURE_OK","reason":None,"parserVersion":PARSER_VERSION,"qpdfVersion":QPDF_VERSION}:
                raise ValueError()
        elif q["verdict"] == "REJECTED":
            if q["reason"] not in _PARSER_REJECTIONS:
                raise ValueError()
        elif q["verdict"] == "ERROR":
            if q["reason"] not in _PARSER_ERRORS:
                raise ValueError()
        else:
            raise ValueError()
        if q["parserVersion"] not in (None,PARSER_VERSION) or q["qpdfVersion"] not in (None,QPDF_VERSION):
            raise ValueError()
        return q
    except (ValueError, UnicodeError, TypeError, KeyError):
        raise NonEligible("ERROR","PARSER_UNAVAILABLE") from None


def error_result(reason: str, verdict: str = "ERROR") -> dict:
    return {
        "verdict": verdict, "reason": reason,
        "parserVersion": None, "qpdfVersion": None, "avVersion": None,
        "signatureSetFingerprint": None, "signatureDbDate": None,
    }


def scan_document(data: bytes, expected_size: int, expected_sha256: str, port: int, *, deadline: float | None = None) -> dict:
    result = error_result("BYTE_INTEGRITY_MISMATCH")
    if type(data) is not bytes or type(expected_size) is not int or not 1 <= expected_size <= MAX_INPUT or len(data)!=expected_size or not isinstance(expected_sha256,str) or not re.fullmatch(r"[a-f0-9]{64}",expected_sha256) or hashlib.sha256(data).hexdigest()!=expected_sha256:
        return result
    stop = min(deadline if deadline is not None else time.monotonic()+WORKER_SECONDS,time.monotonic()+WORKER_SECONDS)
    result = error_result("PARSER_UNAVAILABLE")
    try:
        q = _parser_result(data, stop)
        result["parserVersion"],result["qpdfVersion"] = q["parserVersion"],q["qpdfVersion"]
        if hashlib.sha256(data).hexdigest()!=expected_sha256 or len(data)!=expected_size:
            raise NonEligible("ERROR","BYTE_INTEGRITY_MISMATCH")
        if q["verdict"]!="STRUCTURE_OK":
            result["verdict"],result["reason"]=q["verdict"],q["reason"]
            return result
        result["reason"]="AV_UNAVAILABLE"
        av = scan_av(data,port,expected_sha256,deadline=stop)
        if hashlib.sha256(data).hexdigest()!=expected_sha256 or len(data)!=expected_size:
            raise NonEligible("ERROR","BYTE_INTEGRITY_MISMATCH")
        if av.avVersion!=AV_VERSION:
            raise NonEligible("ERROR","AV_UNAVAILABLE")
        if (av.verdict,av.reason)==("AV_OK","AV_OK"):
            verdict,reason="ELIGIBLE","STRUCTURAL_AND_AV_OK"
        elif (av.verdict,av.reason)==("REJECTED","MALWARE_FOUND"):
            verdict,reason=av.verdict,av.reason
        else:
            raise NonEligible("ERROR","AV_INCOMPLETE")
        result.update(
            verdict=verdict,reason=reason,avVersion=av.avVersion,
            signatureSetFingerprint=av.signatureSetFingerprint,signatureDbDate=av.signatureDbDate,
        )
        return result
    except NonEligible as err:
        result["verdict"],result["reason"]=err.verdict,err.reason
        return result
    except MemoryError:
        result["reason"]="PARSER_RESOURCE_LIMIT"
        return result
    except Exception:
        return result
