"""Linux-only parser sandbox, default-deny OS enforcement.

Imports are completed before entering the sandbox; untrusted bytes are read
only after hard CPU/address-space bounds and seccomp allowlist are installed.
No open/socket/connect/exec/fork/clone or arbitrary file access is possible
inside the parser. If libseccomp is missing or any syscall is unsupported,
the worker fails closed.
"""
import ctypes
import os
import resource
import sys

from .common import MAX_RSS, PARSER_CPU_SECONDS, dependency

SCMP_ACT_KILL_PROCESS = 0x80000000
SCMP_ACT_ALLOW = 0x7FFF0000
PR_SET_NO_NEW_PRIVS = 38

# Nothing here can open a file, socket, spawn/exec a process or attach another
# process. read/write/seek operate only on the inherited stdio pipes/memory.
_SAFE = (
    "read","write","readv","writev","close","fstat","lseek","fcntl","ioctl",
    "mmap","mprotect","munmap","mremap","brk","madvise",
    "futex","clock_gettime","clock_getres","gettimeofday","getrusage",
    "getpid","gettid","getrandom","sched_yield","nanosleep","clock_nanosleep",
    "rt_sigaction","rt_sigprocmask","rt_sigreturn","sigaltstack",
    "exit","exit_group",
)


def _hard(which, bound):
    current = resource.getrlimit(which)[1]
    hard = bound if current == resource.RLIM_INFINITY else min(current, bound)
    resource.setrlimit(which, (hard, hard))


def enter_parser_sandbox():
    if sys.platform != "linux" or os.name != "posix":
        dependency()
    try:
        lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
        libc = ctypes.CDLL(None, use_errno=True)
        libc.prctl.argtypes = [ctypes.c_int, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong]
        libc.prctl.restype = ctypes.c_int
        lib.seccomp_init.argtypes = [ctypes.c_uint32]
        lib.seccomp_init.restype = ctypes.c_void_p
        lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
        lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
        lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
        lib.seccomp_rule_add.restype = ctypes.c_int
        lib.seccomp_load.argtypes = [ctypes.c_void_p]
        lib.seccomp_load.restype = ctypes.c_int
        lib.seccomp_release.argtypes = [ctypes.c_void_p]
        lib.seccomp_release.restype = None

        # Hard limits before any untrusted input allocation.
        _hard(resource.RLIMIT_AS, MAX_RSS)
        _hard(resource.RLIMIT_CPU, PARSER_CPU_SECONDS)
        _hard(resource.RLIMIT_FSIZE, 0)
        _hard(resource.RLIMIT_CORE, 0)
        _hard(resource.RLIMIT_NOFILE, 8)
        _hard(resource.RLIMIT_NPROC, 0)
        if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:
            dependency()

        ctx = lib.seccomp_init(SCMP_ACT_KILL_PROCESS)
        if not ctx:
            dependency()
        try:
            for syscall in _SAFE:
                no = lib.seccomp_syscall_resolve_name(syscall.encode("ascii"))
                if no >= 0 and lib.seccomp_rule_add(ctx, SCMP_ACT_ALLOW, no, 0) != 0:
                    dependency()
            if lib.seccomp_load(ctx) != 0:
                dependency()
        finally:
            lib.seccomp_release(ctx)
    except Exception:
        dependency()
