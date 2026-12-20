"""Inert source controls. NO native Popen, OS signal, PG or network executes."""
from pathlib import Path
import hashlib
import importlib.util
import json
import os
import signal
import tempfile
import threading
import types
import unittest
from unittest.mock import patch

PATH = Path(__file__).with_name('retained-v6-native-process-host.py')
spec = importlib.util.spec_from_file_location('private_v6_owner_inert_module', PATH)
owner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(owner)  # definitions only; __main__ is not selected


class State:
    def __init__(self):
        self.code = 0
        self.pid = 910001
        self.child = None
        self.signals = []
        self.parent = os.getppid()
        self.parent_calls = 0
        self.parent_loss = False
        self.eof = False
        self.eof_after_spawn = False
        self.denied = False
        self.wrong_group = False
        self.group_present = False
        self.chunks = [b'']
        self.now = 0
        self.protocol = b''
        self.stdout_closed = False
        self.argv = None
        self.retired = threading.Event()


class FakeOS:
    def __init__(self, state):
        self.state = state

    def __getattr__(self, name):
        return getattr(os, name)

    def getppid(self):
        self.state.parent_calls += 1
        return self.state.parent + (1 if self.state.parent_loss and self.state.parent_calls >= 3 else 0)

    def getpgid(self, _pid):
        return self.state.pid + (1 if self.state.wrong_group else 0)

    def killpg(self, pid, kind):
        assert pid == self.state.pid, 'INERT_UNKNOWN_SIGNAL_IDENTITY'
        if kind == 0:
            if self.state.denied:
                raise PermissionError()
            if self.state.code is not None and not self.state.group_present:
                raise ProcessLookupError()
            return
        self.state.signals.append(kind)
        if self.state.denied:
            raise PermissionError()
        self.state.code = -int(kind)
        self.state.retired.set()

    def set_blocking(self, fd, value):
        if fd not in (42, 999):
            os.set_blocking(fd, value)

    def read(self, fd, count):
        if fd == 42:
            if self.state.eof:
                return b''
            raise BlockingIOError()
        if fd == 999:
            return self.state.chunks.pop(0) if self.state.chunks else b''
        return os.read(fd, count)

    def write(self, fd, body):
        if fd == 1:
            self.state.protocol += body
            return len(body)
        return os.write(fd, body)


class FakeTime:
    def __init__(self, state):
        self.state = state

    def monotonic(self):
        self.state.now += .01
        return self.state.now

    CLOCK_MONOTONIC_RAW = 4

    def clock_gettime_ns(self, clock):
        assert clock == self.CLOCK_MONOTONIC_RAW
        return round(self.monotonic() * 1_000_000_000)

    def sleep(self, seconds):
        self.state.now += seconds


class FakeSelector:
    def __init__(self, state):
        self.state = state
        self.rows = {}

    def register(self, fd, _events, data):
        self.rows[fd] = types.SimpleNamespace(fd=fd, data=data)

    def unregister(self, fd):
        del self.rows[fd]

    def select(self, timeout):
        self.state.now += timeout
        rows = []
        if self.state.eof and 42 in self.rows:
            rows.append((self.rows[42], 1))
        if 999 in self.rows:
            rows.append((self.rows[999], 1))
        return rows

    def close(self):
        self.rows.clear()


class ImmediateStartedReceipt:
    def __init__(self, path, value, notice):
        self.done = threading.Event()
        self.failure = None
        self.path, self.value, self.notice = path, value, notice

    def start(self):
        try:
            owner.write_new(self.path, self.value)
            owner.os.write(1, self.notice)
        except BaseException:
            self.failure = 'STARTED_RECEIPT_IO_FAILED'
        finally:
            self.done.set()

    def join(self, _timeout):
        pass


class InertOwnerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='archimancy-v6-native-inert-')
        self.root = Path(self.temp.name).resolve()
        self.root.chmod(0o700)
        self.original_cwd = Path.cwd()
        os.chdir(self.root)
        self.tool = self.root / 'postgres'
        self.tool.write_bytes(b'INERT; NEVER EXECUTED\n')
        self.tool.chmod(0o700)
        self.state = State()
        self.fake_os = FakeOS(self.state)
        self.input = self.root / 'postgres.native-request.json'
        self.body = (json.dumps({
            'schema': 'archimancy.private-v6-native-owner/v1', 'kind': 'postgres',
            'root': str(self.root), 'parentPid': self.state.parent,
            'nonce': 'a' * 32, 'clock': 'darwin-mach-continuous-ns/v1',
            'issuedAtNs': '1', 'deadlineNs': '100000000',
            'toolPath': str(self.tool),
            'toolSha256': hashlib.sha256(self.tool.read_bytes()).hexdigest(),
            'port': 55431,
        }) + '\n').encode()
        self.input.write_bytes(self.body)
        self.input.chmod(0o600)
        self.digest = hashlib.sha256(self.body).hexdigest()

    def tearDown(self):
        # All process ports are inert; no physical resource is being removed.
        os.chdir(self.original_cwd)
        self.temp.cleanup()

    def popen(self, argv, **kwargs):
        self.assertEqual(argv[0], str(self.tool))
        self.state.argv = list(argv)
        self.assertTrue(kwargs['start_new_session'])
        self.assertEqual(set(kwargs['env']), {'PATH', 'LC_ALL'})
        self.state.eof = self.state.eof_after_spawn
        state = self.state

        class Child:
            pid = state.pid
            stdout = types.SimpleNamespace(fileno=lambda: 999,
                close=lambda: setattr(state, 'stdout_closed', True))

            def poll(self):
                return state.code

        self.state.child = Child()
        return self.state.child

    def run_owner(self, writer=None, receipt_type=ImmediateStartedReceipt):
        with patch.object(owner, 'os', self.fake_os), \
             patch.object(owner, 'time', FakeTime(self.state)), \
             patch.object(owner, 'sys', types.SimpleNamespace(platform='darwin', stdin=types.SimpleNamespace(fileno=lambda: 42))), \
             patch.object(owner, 'StartedReceipt', receipt_type), \
             patch.object(owner, 'subprocess', types.SimpleNamespace(
                 Popen=self.popen, DEVNULL=-3, PIPE=-1, STDOUT=-2)), \
             patch.object(owner.selectors, 'DefaultSelector', lambda: FakeSelector(self.state)), \
             patch.object(owner.signal, 'signal', lambda *_args: None):
            if writer is None:
                return owner.run(self.input, self.digest)
            with patch.object(owner, 'write_new', writer):
                return owner.run(self.input, self.digest)

    def terminal(self):
        return json.loads((self.root / 'postgres.native-terminal.json').read_bytes())

    def test_normal_exit_is_durable_custody_and_native_success(self):
        self.assertEqual(self.run_owner(), 0)
        self.assertTrue(self.terminal()['normalCompletion'])
        self.assertTrue(self.terminal()['joined'])
        self.assertTrue(self.state.stdout_closed)

    def test_exact_native_arguments_use_only_selected_loopback_tcp(self):
        self.assertEqual(self.run_owner(), 0)
        self.assertEqual(self.state.argv, [str(self.tool), '-D',
            str(self.root / 'postgres-data'), '-h', '127.0.0.1',
            '-p', '55431', '-k', ''])
        self.assertNotIn(str(self.root / 'postgres-socket'), self.state.argv)

    def test_nonzero_native_exit_is_not_runtime_success_even_when_custody_closes(self):
        self.state.code = 7
        self.assertEqual(self.run_owner(), 0)
        self.assertFalse(self.terminal()['normalCompletion'])
        self.assertEqual(self.terminal()['exitCode'], 7)

    def test_parent_loss_retires_original_child_independently(self):
        self.state.code = None
        self.state.parent_loss = True
        self.assertEqual(self.run_owner(), 0)
        self.assertEqual(self.terminal()['stopReason'], 'parent-loss')
        self.assertEqual(self.state.signals, [signal.SIGINT])
        self.assertFalse(self.terminal()['normalCompletion'])

    def test_fixed_deadline_retires_original_child_independently(self):
        self.state.code = None
        self.assertEqual(self.run_owner(), 0)
        self.assertEqual(self.terminal()['stopReason'], 'deadline')
        self.assertTrue(self.terminal()['joined'])

    def test_owner_eof_is_only_a_stop_request(self):
        self.state.code = None
        self.state.eof_after_spawn = True
        self.assertEqual(self.run_owner(), 0)
        self.assertTrue(self.terminal()['requestedStopComplete'])
        self.assertFalse(self.terminal()['normalCompletion'])

    def test_started_receipt_failure_still_retires_original_created_identity(self):
        self.state.code = None
        actual = owner.write_new

        def fail_started(path, value):
            if path.name.endswith('.native-started.json'):
                self.assertIsNotNone(self.state.child)
                raise OSError('inert-started-write')
            actual(path, value)

        self.assertEqual(self.run_owner(fail_started), 1)
        self.assertEqual(self.state.signals, [signal.SIGINT])
        self.assertTrue(self.terminal()['terminal'])
        self.assertIsNotNone(self.terminal()['failure'])

    def test_terminal_full_write_then_sync_failure_cannot_return_zero(self):
        actual = owner.write_new

        def fail_terminal(path, value):
            actual(path, value)
            if path.name.endswith('.native-terminal.json'):
                raise OSError('inert-full-write-then-sync-failure')

        with self.assertRaises(OSError):
            self.run_owner(fail_terminal)
        self.assertTrue(self.terminal()['terminal'])

    def test_terminal_full_write_then_close_failure_cannot_return_zero(self):
        actual = owner.write_new

        def fail_terminal(path, value):
            actual(path, value)
            if path.name.endswith('.native-terminal.json'):
                raise OSError('inert-close-failure')

        with self.assertRaises(OSError):
            self.run_owner(fail_terminal)

    def test_fast_exit_does_not_bypass_final_output_capacity(self):
        self.state.chunks = [b'x' * 65536] * 64 + [b'x', b'']
        self.assertEqual(self.run_owner(), 1)
        self.assertGreater(self.terminal()['outputBytes'], owner.MAX_OUTPUT)
        self.assertFalse(self.terminal()['normalCompletion'])

    def test_denied_signal_and_group_never_become_closed_custody(self):
        self.state.code = None
        self.state.denied = True
        self.assertEqual(self.run_owner(), 1)
        self.assertFalse(self.terminal()['terminal'])
        self.assertIsNotNone(self.terminal()['failure'])

    def test_wrong_live_group_is_never_signalled(self):
        self.state.code = None
        self.state.wrong_group = True
        self.assertEqual(self.run_owner(), 1)
        self.assertEqual(self.state.signals, [])
        self.assertFalse(self.terminal()['terminal'])

    def test_no_signal_after_original_exit(self):
        self.state.code = 0
        child = types.SimpleNamespace(pid=self.state.pid, poll=lambda: self.state.code)
        self.assertFalse(owner.signal_original(child, signal.SIGKILL, os_api=self.fake_os))
        self.assertEqual(self.state.signals, [])

    def test_live_original_is_rechecked_before_signal(self):
        calls = iter([None, 0])
        child = types.SimpleNamespace(pid=self.state.pid, poll=lambda: next(calls))
        self.assertFalse(owner.signal_original(child, signal.SIGINT, os_api=self.fake_os))
        self.assertEqual(self.state.signals, [])

    def test_expired_original_deadline_is_not_restarted_at_host_startup(self):
        self.state.now = 1
        self.assertEqual(self.run_owner(), 0)
        self.assertIsNone(self.state.child)
        self.assertEqual(self.terminal()['stopReason'], 'deadline')
        self.assertEqual(self.terminal()['spawnState'], 'not-attempted')
        self.assertFalse(self.terminal()['normalCompletion'])

    def test_pending_real_started_writer_cannot_suspend_original_retirement(self):
        self.state.code = None
        actual_write = owner.write_new
        actual_receipt_type = owner.StartedReceipt
        entered = threading.Event()

        def deferred_started(path, value):
            if path.name.endswith('.native-started.json'):
                entered.set()
                # All process/kernel ports are fake. This real receipt thread
                # cannot finish until the original monitor retires fake PG.
                self.assertTrue(self.state.retired.wait(2))
            actual_write(path, value)

        class ObservedReceipt(actual_receipt_type):
            def start(inner):
                super().start()
                self.assertTrue(entered.wait(2))

        self.assertEqual(self.run_owner(deferred_started, ObservedReceipt), 0)
        self.assertEqual(self.state.signals, [signal.SIGINT])
        self.assertEqual(self.terminal()['stopReason'], 'deadline')
        self.assertTrue(self.terminal()['terminal'])
        self.assertFalse(self.terminal()['normalCompletion'])

    def test_unresolved_started_writer_prevents_closed_terminal(self):
        self.state.code = None

        class PendingReceipt(ImmediateStartedReceipt):
            def start(inner):
                pass  # Inert, deliberately pending, no physical thread.

        self.assertEqual(self.run_owner(receipt_type=PendingReceipt), 1)
        self.assertTrue(self.state.retired.is_set())
        self.assertFalse(self.terminal()['terminal'])
        self.assertEqual(self.terminal()['failure'], 'STARTED_RECEIPT_JOIN_UNRESOLVED')
        self.assertFalse(self.terminal()['normalCompletion'])

    def test_changed_request_refuses_before_native_constructor(self):
        self.digest = 'f' * 64
        with self.assertRaises(AssertionError):
            self.run_owner()
        self.assertIsNone(self.state.child)


if __name__ == '__main__':
    unittest.main()
