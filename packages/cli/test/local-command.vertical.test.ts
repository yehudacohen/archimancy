import { describe, expect, it } from 'vitest';
import { runLocalCommand } from '../src/local-command.js';

describe('local supervisor command failure privacy', () => {
  it('omits arguments, echoed environment values, stdin and output from failures', async () => {
    const secret = 'fixture-private-command-value';
    const source = 'process.stdin.resume(); process.stdin.on("data", x => process.stderr.write(x)); process.stdin.on("end", () => { process.stderr.write(process.argv.slice(1).join(" ")); process.stdout.write("private stdout"); process.exitCode = 17; });';
    const failure = await runLocalCommand(process.execPath, ['-e', source, '--', '--env', `PASSWORD=${secret}`], process.cwd(), false, Buffer.from('private stdin'))
      .then(() => { throw new Error('Expected failure'); }, error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toBe('Local command failed with exit code 17.');
    const rendered = `${failure.stack} ${JSON.stringify(failure)}`;
    for (const value of [secret, 'private stdin', 'private stdout', source, 'PASSWORD=']) expect(rendered).not.toContain(value);
  });

  it('does not propagate spawn error arguments or executable paths', async () => {
    const failure = await runLocalCommand('/nonexistent/private-command-name', ['private-argument'], process.cwd())
      .then(() => { throw new Error('Expected failure'); }, error => error);
    expect(failure.message).toBe('Local command could not start.');
    expect(`${failure.stack} ${JSON.stringify(failure)}`).not.toMatch(/private-command-name|private-argument/);
  });

  it('preserves exact successful stdout for driver binding resolution', async () => {
    await expect(runLocalCommand(process.execPath, ['-e', 'process.stdout.write("binding-value\\n")'], process.cwd()))
      .resolves.toBe('binding-value\n');
  });

  it('preserves explicit ignored-failure stdout semantics', async () => {
    await expect(runLocalCommand(process.execPath, ['-e', 'process.stdout.write("probe-result"); process.stderr.write("private diagnostic"); process.exitCode=3'], process.cwd(), true))
      .resolves.toBe('probe-result');
  });
});
