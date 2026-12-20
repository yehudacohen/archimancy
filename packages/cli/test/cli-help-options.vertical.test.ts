import { Command } from 'commander';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';

const originalParse = Command.prototype.parseAsync;

/** The Commander program the CLI builds, captured before it parses anything. */
async function cliProgram(): Promise<Command> {
  let program: Command | undefined;
  Command.prototype.parseAsync = function capture(this: Command) {
    program = this;
    return Promise.resolve(this);
  };
  await runCli(['--help'], { cwd: '/directory-that-must-not-be-read', stdout() {}, stderr() {} });
  if (!program) throw new Error('The CLI built no Commander program.');
  return program;
}

function commands(command: Command): Command[] {
  return [command, ...command.commands.flatMap(commands)];
}

function path(command: Command): string {
  const names: string[] = [];
  for (let current: Command | null = command; current?.parent; current = current.parent) names.unshift(current.name());
  return names.join(' ');
}

describe('archimancy --help', () => {
  afterEach(() => {
    Command.prototype.parseAsync = originalParse;
  });

  it('describes every command and every option it shows', async () => {
    const program = await cliProgram();
    for (const command of commands(program)) {
      const help = command.createHelp();
      expect(command.description(), `archimancy ${path(command)}`).not.toBe('');
      for (const option of help.visibleOptions(command)) {
        expect(option.description, `archimancy ${path(command)} ${option.flags}`).not.toBe('');
      }
    }
  });

  it('does not show options the CLI only passes to itself or always refuses', async () => {
    const program = await cliProgram();
    const visible = (name: string) => {
      const command = commands(program).find(candidate => path(candidate) === name);
      if (!command) throw new Error(`No command ${name}.`);
      return command.createHelp().visibleOptions(command).map(option => option.long);
    };
    expect(visible('deploy')).not.toContain('--runtime-entrypoint');
    expect(visible('deploy')).not.toContain('--plan-format');
    expect(visible('dev')).not.toContain('--retain-only-transition');
    expect(visible('plan')).not.toContain('--target');
  });
});
