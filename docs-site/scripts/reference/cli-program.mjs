// Child process for the CLI reference: loads the built archimancy CLI, captures the Commander program it builds,
// and prints its commands, arguments and options as JSON. It runs with stdout piped, so help text is always
// wrapped at Commander's default width of 80 columns.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const [cliModule, ...explainTargets] = process.argv.slice(2);
const require = createRequire(cliModule);
const { Command } = require('commander');

let program;
let capture = true;
const originalParse = Command.prototype.parseAsync;
Command.prototype.parseAsync = function parseOrCapture(...args) {
  if (!capture) return originalParse.apply(this, args);
  program = this;
  return Promise.resolve(this);
};
const { runCli } = await import(pathToFileURL(cliModule).href);
await runCli(['--help'], { cwd: process.cwd(), stdout() {}, stderr() {} });
if (!program) throw new Error('The archimancy CLI did not build a Commander program.');

// Only what `--help` shows: options and commands the CLI marks hidden are internal and stay off the page.
function describe(command, path) {
  const help = command.createHelp();
  return {
    path,
    usage: command.usage(),
    description: command.description(),
    arguments: command.registeredArguments.map(argument => ({
      name: argument.name(),
      description: argument.description,
      required: argument.required,
      variadic: argument.variadic,
    })),
    options: help.visibleOptions(command).map(option => ({
      flags: option.flags,
      long: option.long,
      description: option.description,
      mandatory: option.mandatory,
      defaultValue: option.defaultValue,
    })),
    commands: help.visibleCommands(command)
      .filter(child => child.name() !== 'help')
      .map(child => describe(child, [...path, child.name()])),
  };
}

const output = { help: program.helpInformation(), tree: describe(program, []), explain: {} };

// Real output of `archimancy explain <code>`, so the page can show what the command prints.
capture = false;
for (const target of explainTargets) {
  const lines = [];
  const status = await runCli(['explain', target], {
    cwd: process.cwd(),
    stdout: message => lines.push(message),
    stderr: message => lines.push(message),
  });
  output.explain[target] = { status, output: lines.join('\n') };
}

process.stdout.write(JSON.stringify(output));
process.exit(0);
