"""Private finite native-tool owner; never a daemon or recovery/adoption API.

Only a NEW neutral initdb/postgres request is admitted. The original Popen is
retained before evidence I/O. Parent loss/EOF/deadline retire that live unreaped
child's OWN group; a persisted PID never becomes signal authority.
"""
from pathlib import Path
import hashlib
import json
import os
import selectors
import signal
import stat
import subprocess
import sys
import time
import threading

MAX_OUTPUT = 4 * 1024 * 1024
MAX_INPUT = 32768
MAX_TOOL = 64 * 1024 * 1024


def identity(value):
    return (value.st_dev, value.st_ino, value.st_mode, value.st_uid,
            value.st_nlink, value.st_size, value.st_mtime_ns, value.st_ctime_ns)


def read_owned(path, maximum, private=False, executable=False):
    before = path.lstat()
    assert path.resolve() == path and stat.S_ISREG(before.st_mode), 'INPUT_SHAPE'
    assert before.st_uid == os.geteuid() and before.st_nlink == 1, 'INPUT_OWNER'
    assert not before.st_mode & 0o022 and before.st_size <= maximum, 'INPUT_MODE_OR_CAPACITY'
    if private:
        assert stat.S_IMODE(before.st_mode) == 0o600, 'PRIVATE_MODE'
    if executable:
        assert before.st_mode & 0o111, 'TOOL_EXECUTABLE'
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        opened = os.fstat(fd)
        assert identity(before) == identity(opened), 'INPUT_CHANGED'
        body = bytearray()
        while len(body) <= opened.st_size:
            part = os.read(fd, min(65536, opened.st_size + 1 - len(body)))
            if not part:
                break
            body.extend(part)
        assert len(body) == opened.st_size, 'INPUT_CHANGED'
        assert identity(opened) == identity(os.fstat(fd)) == identity(path.lstat()), 'INPUT_CHANGED'
        return bytes(body)
    finally:
        os.close(fd)


def write_new(path, value):
    body = (json.dumps(value, indent=2) + '\n').encode()
    assert len(body) <= MAX_INPUT, 'RECEIPT_CAPACITY'
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        stream.write(body)
        stream.flush()
        os.fsync(stream.fileno())



def continuous_ns():
    # Darwin libuv 1.51.0 uv_hrtime and CLOCK_MONOTONIC_RAW both use
    # mach_continuous_time with the system timebase, including host sleep.
    # No process-relative Python monotonic origin, wall clock, or new loader.
    assert sys.platform == 'darwin' and hasattr(time, 'CLOCK_MONOTONIC_RAW'), 'COMMON_CLOCK_UNAVAILABLE'
    return time.clock_gettime_ns(time.CLOCK_MONOTONIC_RAW)


def monotonic():
    return continuous_ns() / 1_000_000_000


class StartedReceipt:
    """Only receipt/control I/O runs here. The original Popen never leaves
    the monitoring thread. Pending I/O cannot suspend native retirement."""
    def __init__(self, path, value, notice):
        self.done = threading.Event()
        self.failure = None
        self.thread = threading.Thread(target=self._write, args=(path, value, notice),
                                       name='v6-started-receipt', daemon=False)

    def _write(self, path, value, notice):
        try:
            write_new(path, value)
            # Notice follows successful write/sync/close. Partial writes are
            # completed here, without blocking the original-child monitor.
            offset = 0
            while offset < len(notice):
                count = os.write(1, notice[offset:])
                assert count > 0, 'CONTROL_WRITE_INCOMPLETE'
                offset += count
        except BaseException:
            self.failure = 'STARTED_RECEIPT_IO_FAILED'
        finally:
            self.done.set()

    def start(self):
        self.thread.start()

    def join(self, timeout):
        self.thread.join(timeout)


def group_absent(pid, os_api=os):
    try:
        os_api.killpg(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:
        return False
    return False


def signal_original(child, kind, os_api=os):
    """No signaling after wait/poll consumed the original child's exit."""
    if child.poll() is not None:
        return False
    assert os_api.getpgid(child.pid) == child.pid, 'OWN_GROUP_IDENTITY_LOST'
    # Recheck immediately before signaling. The original Popen remains the
    # authority; there is no signal-by-receipt or recovered PID route.
    if child.poll() is not None:
        return False
    os_api.killpg(child.pid, kind)
    return True


def request(path, expected_sha256):
    body = read_owned(path, MAX_INPUT, private=True)
    assert hashlib.sha256(body).hexdigest() == expected_sha256, 'REQUEST_CHANGED'
    value = json.loads(body)
    assert type(value) is dict and set(value) == {
        'schema', 'kind', 'root', 'parentPid', 'nonce', 'clock', 'issuedAtNs', 'deadlineNs',
        'toolPath', 'toolSha256', 'port'}, 'REQUEST_SHAPE'
    assert value['schema'] == 'archimancy.private-v6-native-owner/v1', 'REQUEST_SCHEMA'
    assert value['kind'] in ('initdb', 'postgres'), 'REQUEST_KIND'
    root = Path(value['root'])
    status = root.lstat()
    assert root.is_absolute() and root.resolve() == root and stat.S_ISDIR(status.st_mode), 'ROOT_SHAPE'
    assert status.st_uid == os.geteuid() and stat.S_IMODE(status.st_mode) == 0o700, 'ROOT_CUSTODY'
    assert path == root / (value['kind'] + '.native-request.json') and Path.cwd() == root, 'REQUEST_COORDINATES'
    assert type(value['parentPid']) is int and value['parentPid'] > 1 and value['parentPid'] == os.getppid(), 'ORIGINAL_PARENT'
    assert value['clock'] == 'darwin-mach-continuous-ns/v1', 'COMMON_CLOCK_REQUIRED'
    for key in ('issuedAtNs', 'deadlineNs'):
        assert type(value[key]) is str and 1 <= len(value[key]) <= 20 and value[key].isascii() and value[key].isdecimal(), 'FIXED_DEADLINE'
    issued, deadline = int(value['issuedAtNs']), int(value['deadlineNs'])
    assert 0 < deadline - issued <= 90_000_000_000, 'FIXED_DEADLINE'
    assert continuous_ns() >= issued, 'COMMON_CLOCK_MISMATCH'
    assert type(value['port']) is int and 1024 <= value['port'] <= 65535, 'FIXED_PORT'
    assert isinstance(value['nonce'], str) and len(value['nonce']) == 32 and all(c in '0123456789abcdef' for c in value['nonce']), 'REQUEST_NONCE'
    tool = Path(value['toolPath'])
    assert tool.name == value['kind'] and tool.is_absolute(), 'TOOL_COORDINATES'
    tool_body = read_owned(tool, MAX_TOOL, executable=True)
    assert hashlib.sha256(tool_body).hexdigest() == value['toolSha256'], 'TOOL_CHANGED'
    if value['kind'] == 'initdb':
        args = ['-D', str(root / 'postgres-data'), '--username=v6_admin',
                '--auth=scram-sha-256', '--no-locale', '--encoding=UTF8',
                '--pwfile=' + str(root / 'fixture-admin-password')]
    else:
        # Every fixture client uses password-authenticated loopback TCP.
        # An empty fixed -k disables Unix sockets (and avoids Darwin's short
        # sun_path limit in long, canonical evidence roots). No new namespace.
        args = ['-D', str(root / 'postgres-data'), '-h', '127.0.0.1',
                '-p', str(value['port']), '-k', '']
    return value, tool, args


def run(path, expected_sha256):
    began = monotonic()
    value, tool, args = request(path, expected_sha256)
    deadline = int(value['deadlineNs']) / 1_000_000_000
    root = Path(value['root'])
    base = {'schema': 'archimancy.private-v6-native-owner-result/v1',
            'kind': value['kind'], 'nonce': value['nonce'],
            'hostPid': os.getpid(), 'originalParentPid': value['parentPid']}
    child = None
    spawn_state = 'not-attempted'
    stop = None
    first_failure = None
    signals = []
    output_bytes = 0
    stdout_eof = False
    joined = False
    code = None
    started_writer = None
    started_complete = False
    selector = selectors.DefaultSelector()

    def interrupted(_kind, _frame):
        nonlocal stop
        if stop is None:
            stop = 'owner-stop'

    for kind in (signal.SIGINT, signal.SIGTERM):
        signal.signal(kind, interrupted)
    os.set_blocking(sys.stdin.fileno(), False)
    selector.register(sys.stdin.fileno(), selectors.EVENT_READ, 'owner')

    def drain(timeout):
        nonlocal stop, output_bytes, stdout_eof
        for key, _mask in selector.select(timeout):
            try:
                body = os.read(key.fd, 65536 if key.data == 'output' else 1)
            except BlockingIOError:
                continue
            if key.data == 'owner':
                stop = stop or ('owner-eof' if not body else 'owner-channel-invalid')
                selector.unregister(key.fd)
            elif not body:
                stdout_eof = True
                selector.unregister(key.fd)
            else:
                output_bytes += len(body)
                if output_bytes > MAX_OUTPUT:
                    stop = stop or 'output-capacity'

    try:
        if os.getppid() != value['parentPid']:
            stop = 'parent-loss'
        if monotonic() >= deadline:
            stop = stop or 'deadline'
        drain(0)
        if stop is None:
            spawn_state = 'unknown'
            child = subprocess.Popen([str(tool), *args], cwd=root,
                env={'PATH': str(tool.parent) + ':/usr/bin:/bin', 'LC_ALL': 'C'},
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT, start_new_session=True)
            # The real original Popen is retained BEFORE any fallible receipt.
            spawn_state = 'created'
            os.set_blocking(child.stdout.fileno(), False)
            selector.register(child.stdout.fileno(), selectors.EVENT_READ, 'output')
            started_writer = StartedReceipt(
                root / (value['kind'] + '.native-started.json'),
                {**base, 'pid': child.pid, 'processGroup': child.pid,
                 'toolSha256': value['toolSha256']},
                (json.dumps({'kind': 'native-started', 'nonce': value['nonce'],
                             'hostPid': os.getpid()}) + '\n').encode())
            started_writer.start()
            while child.poll() is None:
                if started_writer.done.is_set() and started_writer.failure is not None:
                    raise OSError('STARTED_RECEIPT_IO_FAILED')
                if os.getppid() != value['parentPid']:
                    stop = stop or 'parent-loss'
                if monotonic() >= deadline:
                    stop = stop or 'deadline'
                if stop is not None:
                    break
                drain(min(.05, max(0, deadline - monotonic())))
    except BaseException:
        first_failure = 'NATIVE_OWNER_EXECUTION_OR_RECEIPT_FAILED'
    finally:
        # Receipt/selector/output failure cannot skip retirement. No operation
        # here ever acquires authority from a persisted numeric identity.
        if child is not None:
            try:
                if child.poll() is None:
                    for kind, grace in ((signal.SIGINT, 2), (signal.SIGKILL, 3)):
                        if child.poll() is not None:
                            break
                        try:
                            if signal_original(child, kind, os_api=os):
                                signals.append(kind.name)
                        except (OSError, AssertionError):
                            first_failure = first_failure or 'OWN_GROUP_SIGNAL_UNAVAILABLE'
                            break
                        until = monotonic() + grace
                        while child.poll() is None and monotonic() < until:
                            try:
                                drain(min(.05, max(0, until - monotonic())))
                            except BaseException:
                                first_failure = first_failure or 'RETIREMENT_OUTPUT_UNAVAILABLE'
                                time.sleep(.01)
                code = child.poll()
                until = monotonic() + 5
                while True:
                    code = child.poll()
                    joined = code is not None and group_absent(child.pid, os_api=os)
                    if joined or monotonic() >= until:
                        break
                    try:
                        drain(.025)
                    except BaseException:
                        first_failure = first_failure or 'RETIREMENT_OUTPUT_UNAVAILABLE'
                        time.sleep(.025)
                # Drain bounded remaining output even after fast direct exit.
                if joined:
                    for _ in range(65):
                        if stdout_eof:
                            break
                        drain(0)
                    if not stdout_eof:
                        first_failure = first_failure or 'OUTPUT_JOIN_UNRESOLVED'
            except BaseException:
                first_failure = first_failure or 'NATIVE_RETIREMENT_UNRESOLVED'
            finally:
                try:
                    child.stdout.close()
                except BaseException:
                    first_failure = first_failure or 'OUTPUT_CLOSE_UNAVAILABLE'
        selector.close()
        # Native retirement/join happens BEFORE this bounded I/O join. An
        # unresolved non-daemon writer keeps the helper physically open and
        # terminal:false; it cannot authorize a JS fence release.
        if started_writer is not None:
            try:
                started_writer.join(5)
                started_complete = started_writer.done.is_set()
                if not started_complete:
                    first_failure = first_failure or 'STARTED_RECEIPT_JOIN_UNRESOLVED'
                elif started_writer.failure is not None:
                    first_failure = first_failure or started_writer.failure
            except BaseException:
                first_failure = first_failure or 'STARTED_RECEIPT_JOIN_UNRESOLVED'
        if output_bytes > MAX_OUTPUT:
            first_failure = first_failure or 'OUTPUT_CAPACITY'
        terminal = (spawn_state == 'not-attempted') or (
            spawn_state == 'created' and joined and stdout_eof and started_complete)
        normal = terminal and first_failure is None and code == 0 and stop is None
        stopped = terminal and first_failure is None and stop in ('owner-stop', 'owner-eof')
        result = {**base, 'spawnState': spawn_state,
                  'pid': child.pid if child is not None else None,
                  'processGroup': child.pid if child is not None else None,
                  'exitCode': code, 'joined': joined, 'stdoutJoined': stdout_eof,
                  'outputBytes': output_bytes, 'signals': signals,
                  'stopReason': stop, 'failure': first_failure,
                  'terminal': terminal, 'normalCompletion': normal,
                  'requestedStopComplete': stopped,
                  'elapsedMs': (monotonic() - began) * 1000}
        # Failure of write/sync/close MUST remain nonzero; preserve any bytes.
        write_new(root / (value['kind'] + '.native-terminal.json'), result)
    # Host exit0 means durable terminal custody, never native tool success.
    # A full JSON body followed by sync/close failure throws before this point.
    return 0 if terminal and first_failure is None else 1


if __name__ == '__main__':
    os.umask(0o077)
    assert sys.flags.isolated == 1 and sys.dont_write_bytecode, 'ISOLATED_PYTHON_REQUIRED'
    assert len(sys.argv) == 5 and sys.argv[1] == '--input' and sys.argv[3] == '--sha256', 'EXACT_INVOCATION_REQUIRED'
    assert len(sys.argv[4]) == 64 and all(c in '0123456789abcdef' for c in sys.argv[4]), 'EXACT_REQUEST_HASH'
    raise SystemExit(run(Path(sys.argv[2]), sys.argv[4]))
