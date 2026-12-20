import { expect, test } from 'vitest';
import {
  localNativeHostPortProbeArguments,
  observeLocalNativeHostPort,
  parseLocalNativeHostPortObservation,
  runLocalNativeHostPortProbe,
} from '../src/local-native-host-port-observation.js';

const port = 28080;
const row = (name: string, state = 'ESTABLISHED', fd = 3) =>
  `f${fd}\nPTCP\nn${name}\nTST=${state}\n`;
const output = (name: string, state = 'ESTABLISHED') => `p101\n${row(name, state)}`;
const unavailable = 'LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_OBSERVATION_UNAVAILABLE';

test.each([
  '192.0.2.10:28080->198.51.100.20:443',
  '[2001:db8::1]:28080->[2001:db8::2]:443',
  '[::ffff:192.0.2.10]:28080->[::ffff:198.51.100.20]:443',
  '127.0.0.1:40000->127.0.0.1:28080',
  '[::1]:40000->[::1]:28080',
  '192.0.2.10:40000->198.51.100.20:28080',
])('does not confuse unrelated established endpoints with a selected local binding: %s', name => {
  expect(parseLocalNativeHostPortObservation(port, output(name), 'loopback')).toBe('absent');
});

test.each([
  '*:28080', '0.0.0.0:28080', '127.0.0.1:28080', '127.12.0.4:28080',
  '[::]:28080', '[::1]:28080', '[0:0:0:0:0:0:0:1]:28080',
  '[::ffff:127.0.0.1]:28080', '[::ffff:7f00:1]:28080',
  '192.0.2.10:28080', '[2001:db8::1]:28080',
])('retains every selected local listener as a conservative conflict: %s', name => {
  expect(parseLocalNativeHostPortObservation(port, output(name, 'LISTEN'))).toBe('present');
});

test.each([
  '127.0.0.1:28080->192.0.2.20:443',
  '127.12.0.4:28080->192.0.2.20:443',
  '[::1]:28080->[2001:db8::1]:443',
  '[::ffff:127.0.0.1]:28080->[2001:db8::1]:443',
  '*:28080->192.0.2.20:443',
  '0.0.0.0:28080->192.0.2.20:443',
  '[::]:28080->[2001:db8::1]:443',
])('retains selected loopback/wildcard occupancy even outside LISTEN: %s', name => {
  expect(parseLocalNativeHostPortObservation(port, output(name), 'loopback')).toBe('present');
});

test('consumes every process/socket row before reporting present or absent', () => {
  const unrelated = row('192.0.2.10:28080->198.51.100.20:443');
  const listener = row('127.0.0.1:28080', 'LISTEN', 4);
  expect(parseLocalNativeHostPortObservation(port, `p101\n${unrelated}${listener}`)).toBe('present');
  expect(parseLocalNativeHostPortObservation(port, `p101\n${unrelated}p102\n${listener}`)).toBe('present');
  expect(() => parseLocalNativeHostPortObservation(port,
    `p101\n${listener}f5\nPTCP\n`)).toThrow(unavailable);
});

test.each([
  '', 'p101\n', 'p101\nf3\nPTCP\n', 'f3\nPTCP\nn127.0.0.1:28080\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nnlocalhost:28080\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nn127.0.0.1:28080\nTST=UNRECOGNIZED\n',
  'p101\nf3\nPUDP\nn127.0.0.1:28080\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nn127.0.0.1:28081\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nn192.0.2.10:28080\nTST=ESTABLISHED\n',
  'p101\nf3\nPTCP\nn127.0.0.1:28080->192.0.2.20:443\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nn127.0.0.1:28080\nn192.0.2.1:28080\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nn[fe80::1%en0]:28080\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nn127.0.0.1:*\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nn127.0.0.1:65536\nTST=LISTEN\n',
  'p101\nf3\nPTCP\nn127.0.0.1:28080\nTST=LISTEN',
  'p101\nf3\nPTCP\nn127.0.0.1:28080\nTST=LISTEN\n\n',
  'p101\nf3\nPTCP\nn127.0.0.1:28080\nTST=LISTEN\nwarning\n',
])('fails closed on incomplete, conflicting or unfamiliar machine output %#', value => {
  expect(() => parseLocalNativeHostPortObservation(port, value)).toThrow(unavailable);
});

test('bounds complete machine output and socket count without returning a partial result', () => {
  expect(() => parseLocalNativeHostPortObservation(port, 'p1\n' + 'x'.repeat(1024 * 1024) + '\n'))
    .toThrow(unavailable);
  const many = 'p1\n' + Array.from({ length: 4097 }, (_, fd) =>
    row('192.0.2.10:28080->198.51.100.20:443', 'ESTABLISHED', fd)).join('');
  expect(() => parseLocalNativeHostPortObservation(port, many)).toThrow(unavailable);
});

test('default adapter fixes the numeric field/state flags and rejects invalid selected ports before probing', async () => {
  const calls: (readonly string[])[] = [];
  const probe = async (args: readonly string[]) => {
    calls.push(args);
    return { stdout: output('192.0.2.10:28080->198.51.100.20:443'), stderr: '' };
  };
  expect(await observeLocalNativeHostPort(port, probe, 'loopback')).toBe('absent');
  expect(calls).toEqual([['-nP', '-FpfPnT', '-Ts', '-iTCP:28080']]);
  const selected = localNativeHostPortProbeArguments(port);
  // Apple lsof's field table ORs TCPTPI_ALL when -F selects T; its -T
  // option resets that mask before selecting s. State-only must come last.
  expect(selected.indexOf('-Ts')).toBeGreaterThan(selected.indexOf('-FpfPnT'));
  for (const invalid of [0, -1, 65536, 1.5, Number.NaN]) {
    expect(() => localNativeHostPortProbeArguments(invalid)).toThrow(unavailable);
    await expect(observeLocalNativeHostPort(invalid, probe)).rejects.toThrow(unavailable);
  }
  expect(calls).toHaveLength(1);
});

test('admits only a completely silent actual no-match status and preserves inspection diagnostics', async () => {
  expect(await observeLocalNativeHostPort(port, async () => {
    throw Object.assign(new Error('no match'), { code: 1, killed: false, signal: null, stdout: '', stderr: '' });
  })).toBe('absent');
  for (const failure of [
    Object.assign(new Error('diagnostic'), { code: 1, stdout: '', stderr: 'inspection unavailable' }),
    Object.assign(new Error('partial'), { code: 1, stdout: output('127.0.0.1:28080', 'LISTEN'), stderr: '' }),
    Object.assign(new Error('missing'), { code: 1 }),
    Object.assign(new Error('timeout'), { code: 'ETIMEDOUT', stdout: '', stderr: '' }),
    Object.assign(new Error('signal'), { code: null, signal: 'SIGTERM', stdout: '', stderr: '' }),
  ]) await expect(observeLocalNativeHostPort(port, async () => { throw failure; })).rejects.toThrow(unavailable);
  await expect(observeLocalNativeHostPort(port, async () => ({
    stdout: output('127.0.0.1:28080', 'LISTEN'), stderr: 'warning',
  }))).rejects.toThrow(unavailable);
  await expect(observeLocalNativeHostPort(port, async () => ({ stdout: '', stderr: '' })))
    .rejects.toThrow(unavailable);
});


test.each([
  '192.0.2.10:28080->198.51.100.20:443',
  '[2001:db8::1]:28080->[2001:db8::2]:443',
  '[::ffff:192.0.2.10]:28080->[::ffff:198.51.100.20]:443',
])('default and explicit host-wide mode retain non-loopback local occupancy: %s', name => {
  expect(parseLocalNativeHostPortObservation(port, output(name))).toBe('present');
  expect(parseLocalNativeHostPortObservation(port, output(name), 'host')).toBe('present');
  expect(parseLocalNativeHostPortObservation(port, output(name), 'loopback')).toBe('absent');
});

test('remote-only matches are unrelated even to a host-wide binding', async () => {
  const stdout = output('192.0.2.10:40000->198.51.100.20:28080');
  expect(parseLocalNativeHostPortObservation(port, stdout)).toBe('absent');
  expect(await observeLocalNativeHostPort(port, async () => ({ stdout, stderr: '' }))).toBe('absent');
});


test('numeric exit one never hides killed, signalled, aborted or incomplete command outcomes', async () => {
  const ordinary = { code: 1, killed: false, signal: null, stdout: '', stderr: '' };
  const incompleteKilled = { code: 1, signal: null, stdout: '', stderr: '' };
  const incompleteSignal = { code: 1, killed: false, stdout: '', stderr: '' };
  for (const fields of [
    { ...ordinary, killed: true },
    { ...ordinary, signal: 'SIGTERM' },
    { ...ordinary, killed: true, signal: 'SIGKILL' },
    { ...ordinary, killed: 'false' },
    { ...ordinary, signal: undefined },
    incompleteKilled,
    incompleteSignal,
  ]) await expect(observeLocalNativeHostPort(port, async () => {
    throw Object.assign(new Error('inert command result'), fields);
  })).rejects.toThrow(unavailable);
  await expect(observeLocalNativeHostPort(port, async () => {
    throw Object.assign(new Error('aborted'), ordinary, { name: 'AbortError' });
  })).rejects.toThrow(unavailable);
  await expect(observeLocalNativeHostPort(port, async () => { throw ordinary; }))
    .rejects.toThrow(unavailable);
});


test('the owning execution boundary checks both successful and failed deadline/termination overlap', async () => {
  const payload = { stdout: output('192.0.2.10:28080->198.51.100.20:443'), stderr: '' };
  const noMatch = Object.assign(new Error('no match'), {
    code: 1, killed: false, signal: null, stdout: '', stderr: '',
  });
  for (const failed of [false, true]) {
    const complete = { exitCode: failed ? 1 : 0, signalCode: null, killed: false };
    const execute = () => Object.assign(failed ? Promise.reject(noMatch) : Promise.resolve(payload), { child: complete });
    const calls: (readonly string[])[] = [];
    const probe = (args: readonly string[]) => {
      calls.push(args);
      return runLocalNativeHostPortProbe(args, execute, () => 100);
    };
    expect(await observeLocalNativeHostPort(port, probe, 'loopback')).toBe('absent');
    expect(calls).toHaveLength(1);
    for (const child of [
      { ...complete, killed: true },
      { ...complete, signalCode: 'SIGTERM' },
      { ...complete, exitCode: null },
      { ...complete, exitCode: failed ? 0 : 1 },
    ]) {
      await expect(observeLocalNativeHostPort(port, args => runLocalNativeHostPortProbe(
        args, () => Object.assign(failed ? Promise.reject(noMatch) : Promise.resolve(payload), { child }),
        () => 100,
      ), 'loopback')).rejects.toThrow(unavailable);
    }
    for (const elapsed of [10_000, 10_001, -1, Number.NaN]) {
      let reads = 0;
      await expect(observeLocalNativeHostPort(port, args => runLocalNativeHostPortProbe(
        args, execute, () => reads++ === 0 ? 100 : 100 + elapsed,
      ), 'loopback')).rejects.toThrow(unavailable);
    }
  }
});


test('retains closed probe and parser checks without projecting raw tool diagnostics', async () => {
  const secret = 'private tool path or endpoint must not be projected';
  for (const [code, check] of [
    ['ENOENT', 'probe-executable-missing'],
    ['EACCES', 'probe-executable-access'],
    ['EPERM', 'probe-executable-access'],
    ['ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'probe-output-capacity'],
    ['unrecognized-private-code', 'probe-failed'],
  ] as const) {
    await expect(observeLocalNativeHostPort(port, async () => {
      throw Object.assign(new Error(secret), { code, stdout: secret, stderr: secret });
    })).rejects.toThrow(`${unavailable}: check=${check}`);
  }
  for (const [stdout, stderr, check] of [
    ['', '', 'output-shape'],
    [output('localhost:28080', 'LISTEN'), '', 'endpoint-shape'],
    [output('127.0.0.1:28080', 'UNKNOWN'), '', 'socket-state'],
    [output('127.0.0.1:28080', 'LISTEN'), secret, 'probe-stderr'],
  ] as const) {
    try {
      await observeLocalNativeHostPort(port, async () => ({ stdout, stderr }));
      throw new Error('expected refusal');
    } catch (cause) {
      expect(cause).toBeInstanceOf(Error);
      if (!(cause instanceof Error)) throw cause;
      expect(cause.message).toBe(`${unavailable}: check=${check}`);
      expect(cause.message).not.toContain(secret);
    }
  }
});

test('does not trust a lookalike parser diagnostic or a code accessor as an issued check', async () => {
  await expect(observeLocalNativeHostPort(port, async () => {
    throw new Error(`${unavailable}: check=endpoint-shape; private-data`);
  })).rejects.toThrow(`${unavailable}: check=probe-failed`);
  let reads = 0;
  const cause = Object.defineProperty(new Error('private'), 'code', {
    get() { reads += 1; return 'ENOENT'; },
  });
  // The existing no-match classifier reads code once; the diagnostic classifier
  // itself must not invoke an accessor or turn it into a verified launch reason.
  await expect(observeLocalNativeHostPort(port, async () => { throw cause; }))
    .rejects.toThrow(`${unavailable}: check=probe-failed`);
  expect(reads).toBe(1);
});

test('distinguishes a missed deadline from an abnormal completion while retaining refusal', async () => {
  const payload = { stdout: output('127.0.0.1:28080', 'LISTEN'), stderr: '' };
  const complete = { exitCode: 0, signalCode: null, killed: false };
  let reads = 0;
  await expect(runLocalNativeHostPortProbe([], () => Object.assign(Promise.resolve(payload), {
    child: complete,
  }), () => reads++ === 0 ? 0 : 10_000))
    .rejects.toThrow(`${unavailable}: check=probe-deadline`);
  await expect(runLocalNativeHostPortProbe([], () => Object.assign(Promise.resolve(payload), {
    child: { ...complete, killed: true },
  }), () => 0)).rejects.toThrow(`${unavailable}: check=probe-completion`);
});


test('retains real-shaped launch failure checks through the production completion wrapper', async () => {
  for (const [code, exitCode, check] of [
    ['ENOENT', -2, 'probe-executable-missing'],
    ['EACCES', -13, 'probe-executable-access'],
  ] as const) {
    const failure = Object.assign(new Error('private executable path'), { code });
    await expect(observeLocalNativeHostPort(port, args => runLocalNativeHostPortProbe(args,
      () => Object.assign(Promise.reject(failure), {
        child: { killed: false, signalCode: null, exitCode },
      }), () => 0))).rejects.toThrow(`${unavailable}: check=${check}`);
  }
});


test.each(['TQR=0', 'TQS=0', 'TSO=KEEPALIVE', 'TSS=ISCONNECTED', 'TTF=MSS=512', 'TWR=0', 'TWW=0'])(
  'keeps extra TCP information fail-closed instead of ignoring it: %s', extra => {
    const selected = output('127.0.0.1:28080', 'LISTEN');
    expect(() => parseLocalNativeHostPortObservation(port, `${selected}${extra}\n`, 'loopback')).toThrow(unavailable);
    expect(() => parseLocalNativeHostPortObservation(port,
      `p101\nf3\nPTCP\n${extra}\nn127.0.0.1:28080\nTST=LISTEN\n`, 'loopback')).toThrow(unavailable);
  },
);
