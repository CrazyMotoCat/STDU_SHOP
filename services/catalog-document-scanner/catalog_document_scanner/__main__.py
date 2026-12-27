"""Only supported external interface: bounded exact stdin, no paths."""
import argparse
import json
import os
import re
import select
import sys
import time

from .common import MAX_INPUT, WORKER_SECONDS
from .worker import scan_document,error_result
from .av import readiness


class Arguments(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError("Invalid worker arguments")


def read_input(deadline):
    buf=bytearray()
    while len(buf)<=MAX_INPUT:
        left=deadline-time.monotonic()
        if left<=0:
            raise TimeoutError()
        ready,_,_=select.select([sys.stdin.fileno()],[],[],left)
        if not ready:
            raise TimeoutError()
        chunk=os.read(sys.stdin.fileno(),min(65536,MAX_INPUT+1-len(buf)))
        if not chunk:
            return bytes(buf)
        buf.extend(chunk)
    raise ValueError("Input bound exceeded")


def main():
    raw=sys.argv[1:]
    if raw and raw[0]=="readiness":
        result={"signatureSetFingerprint":None,"signatureDbDate":None}
        status=1
        try:
            if len(raw)!=3 or raw[1]!="--clamd-port" or not re.fullmatch(r"[1-9][0-9]{0,4}",raw[2]):
                raise ValueError()
            version=readiness(int(raw[2]))
            result={"signatureSetFingerprint":version.fingerprint,"signatureDbDate":version.date_iso}
            status=0
        except Exception:
            pass
        sys.stdout.write(json.dumps(result,separators=(",",":"),ensure_ascii=True)+"\n")
        sys.stdout.flush()
        return status
    stop=time.monotonic()+WORKER_SECONDS
    result=error_result("BYTE_INTEGRITY_MISMATCH")
    try:
        if len(raw)!=7 or raw[0]!="scan" or set(raw[1::2])!={"--size","--sha256","--clamd-port"}:
            raise ValueError()
        parser=Arguments(add_help=False,allow_abbrev=False)
        parser.add_argument("command",choices=["scan"])
        parser.add_argument("--size",required=True)
        parser.add_argument("--sha256",required=True)
        parser.add_argument("--clamd-port",required=True)
        args=parser.parse_args()
        if not re.fullmatch(r"[1-9][0-9]{0,7}",args.size) or not re.fullmatch(r"[1-9][0-9]{0,4}",args.clamd_port):
            raise ValueError()
        size,port=int(args.size),int(args.clamd_port)
        if not 1<=size<=MAX_INPUT or not 1<=port<=65535 or not re.fullmatch(r"[a-f0-9]{64}",args.sha256):
            raise ValueError()
        data=read_input(stop)
        result=scan_document(data,size,args.sha256,port,deadline=stop)
    except (ValueError,TimeoutError,OSError):
        pass
    except MemoryError:
        result=error_result("PARSER_RESOURCE_LIMIT")
    except Exception:
        result=error_result("PARSER_UNAVAILABLE")
    sys.stdout.write(json.dumps(result,separators=(",",":"),ensure_ascii=True)+"\n")
    sys.stdout.flush()
    return 0


if __name__=="__main__":
    sys.exit(main())
