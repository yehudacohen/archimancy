"""Read-only test observation; never process custody or permission to signal.
ABI: macOS SDK sys/proc_info.h proc_bsdinfo / PROC_PIDTBSDINFO (3).
Only one explicitly supplied PID is read. No scan, command line or environment.
"""
import argparse
import ctypes
import json
import os
import sys


def observe(pid):
    if sys.platform != "darwin" or not 1 <= pid <= 2147483647:
        raise RuntimeError("NEUTRAL_PROCESS_BIRTH_UNSUPPORTED")
    class BsdInfo(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint32) for name in (
            "flags", "status", "xstatus", "pid", "ppid", "uid", "gid",
            "ruid", "rgid", "svuid", "svgid", "reserved")]
        _fields_ += [("comm", ctypes.c_char * 16), ("name", ctypes.c_char * 32)]
        _fields_ += [(name, ctypes.c_uint32) for name in (
            "nfiles", "pgid", "pjobc", "tdev", "tpgid")]
        _fields_ += [("nice", ctypes.c_int32), ("seconds", ctypes.c_uint64),
                     ("microseconds", ctypes.c_uint64)]
    if ctypes.sizeof(BsdInfo) != 136:
        raise RuntimeError("NEUTRAL_PROCESS_BIRTH_ABI_UNQUALIFIED")
    lib = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    read = lib.proc_pidinfo
    read.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64,
                     ctypes.c_void_p, ctypes.c_int]
    read.restype = ctypes.c_int
    def sample():
        result = BsdInfo()
        count = read(pid, 3, 0, ctypes.byref(result), ctypes.sizeof(result))
        if count != ctypes.sizeof(result) or result.pid != pid or result.uid != os.geteuid():
            raise RuntimeError("NEUTRAL_PROCESS_BIRTH_UNAVAILABLE")
        if result.seconds < 1 or result.microseconds > 999999:
            raise RuntimeError("NEUTRAL_PROCESS_BIRTH_INVALID")
        return {"pid": result.pid, "seconds": result.seconds,
                "microseconds": result.microseconds}
    before = sample()
    if sample() != before:
        raise RuntimeError("NEUTRAL_PROCESS_BIRTH_CHANGED")
    return before


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--pid", type=int)
    mode.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    try:
        value = observe(os.getpid() if args.self_test else args.pid)
        if args.self_test and observe(os.getpid()) != value:
            raise RuntimeError("NEUTRAL_PROCESS_BIRTH_CHANGED")
        print(json.dumps(value, separators=(",", ":")))
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
