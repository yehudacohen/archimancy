import { spawn } from 'node:child_process';

// Command arguments, stdin and process output can all contain credentials. Keep
// failures structural: filtering known environment flags misses echoed stdin,
// encoded values and provider-specific diagnostics. Successful stdout is returned
// only to the owning driver, which applies its binding sensitivity contract.
export async function runLocalCommand(command: string, args: readonly string[], cwd: string, ignoreFailure = false, input?: Buffer): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, [...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      reject(new Error('Local command could not start.'));
      return;
    }
    child.on('error', () => reject(new Error('Local command could not start.')));
    child.stdin?.on('error', () => reject(new Error('Local command input failed.')));
    child.stdin?.end(input);
    const stdout: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
    // Drain stderr without retaining or propagating potentially sensitive data.
    child.stderr?.resume();
    child.on('close', (code, signal) => {
      if (code === 0 || ignoreFailure) resolveOutput(Buffer.concat(stdout).toString('utf8'));
      else reject(new Error(code === null
        ? `Local command terminated${signal ? ` by ${signal}` : ''}.`
        : `Local command failed with exit code ${code}.`));
    });
  });
}
