"""Linux parser-child resource and syscall isolation, independent of catalog authority.

The approach follows the already reviewed M2 parser sandbox. The new worker
uses its own isolated deployment and does not inherit M2 permissions or verdicts.
"""

import ctypes
import os
import resource
import sys

MAX_ADDRESS_SPACE = 512 * 1024 * 1024
CPU_SECONDS = 20

_SCMP_ACT_KILL_PROCESS = 0x80000000
_SCMP_ACT_ALLOW = 0x7FFF0000
_PR_SET_NO_NEW_PRIVS = 38

# Only inherited stdin/stdout/stderr pipes, memory, process bookkeeping and
# exit. No file opening, network, exec/fork/clone or arbitrary ptrace.
_SAFE = (
    "read",
    "write",
    "readv",
    "writev",
    "close",
    "fstat",
    "lseek",
    "fcntl",
    "ioctl",
    "mmap",
    "mprotect",
    "munmap",
    "mremap",
    "brk",
    "madvise",
    "futex",
    "clock_gettime",
    "clock_getres",
    "gettimeofday",
    "getrusage",
    "getpid",
    "gettid",
    "getrandom",
    "sched_yield",
    "nanosleep",
    "clock_nanosleep",
    "rt_sigaction",
    "rt_sigprocmask",
    "rt_sigreturn",
    "sigaltstack",
    "exit",
    "exit_group",
)


class SandboxUnavailable(RuntimeError):
    """Fixed diagnostic only; there is no fallback to unsandboxed parsing."""


def _hard(which: int, bound: int) -> None:
    current = resource.getrlimit(which)[1]
    hard = bound if current == resource.RLIM_INFINITY else min(current, bound)
    resource.setrlimit(which, (hard, hard))


def enter_parser_sandbox() -> None:
    if sys.platform != "linux" or os.name != "posix":
        raise SandboxUnavailable()
    try:
        lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
        libc = ctypes.CDLL(None, use_errno=True)
        libc.prctl.argtypes = [
            ctypes.c_int,
            ctypes.c_ulong,
            ctypes.c_ulong,
            ctypes.c_ulong,
            ctypes.c_ulong,
        ]
        libc.prctl.restype = ctypes.c_int
        lib.seccomp_init.argtypes = [ctypes.c_uint32]
        lib.seccomp_init.restype = ctypes.c_void_p
        lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
        lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
        lib.seccomp_rule_add.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_int,
            ctypes.c_uint,
        ]
        lib.seccomp_rule_add.restype = ctypes.c_int
        lib.seccomp_load.argtypes = [ctypes.c_void_p]
        lib.seccomp_load.restype = ctypes.c_int
        lib.seccomp_release.argtypes = [ctypes.c_void_p]
        lib.seccomp_release.restype = None

        _hard(resource.RLIMIT_AS, MAX_ADDRESS_SPACE)
        _hard(resource.RLIMIT_CPU, CPU_SECONDS)
        _hard(resource.RLIMIT_FSIZE, 0)
        _hard(resource.RLIMIT_CORE, 0)
        _hard(resource.RLIMIT_NOFILE, 8)
        _hard(resource.RLIMIT_NPROC, 0)
        if libc.prctl(_PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
            raise SandboxUnavailable()
        context = lib.seccomp_init(_SCMP_ACT_KILL_PROCESS)
        if not context:
            raise SandboxUnavailable()
        try:
            for syscall in _SAFE:
                number = lib.seccomp_syscall_resolve_name(syscall.encode("ascii"))
                if number >= 0 and lib.seccomp_rule_add(context, _SCMP_ACT_ALLOW, number, 0) != 0:
                    raise SandboxUnavailable()
            if lib.seccomp_load(context) != 0:
                raise SandboxUnavailable()
        finally:
            lib.seccomp_release(context)
    except Exception:
        raise SandboxUnavailable() from None
