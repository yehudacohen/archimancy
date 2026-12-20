#!/usr/bin/env node

const bunRuntime = typeof process.versions.bun === 'string';
/** How long a finished command waits for its event loop to drain before it exits anyway. */
const commandExitGraceMs = 10_000;
const command = process.argv[2];
const nodeOnlyCommands = new Set([
  'build',
  'dev',
  'plan',
  'deploy',
  'status',
  'destroy',
  'delete',
]);

if (bunRuntime && command && nodeOnlyCommands.has(command) && process.env.ARCHIMANCY_NODE_CLI_HANDOFF_ATTEMPT === '1') {
  // This check intentionally precedes the disable flag. The first handoff
  // sets that flag for a real Node child, but a PATH-resolved Bun child must
  // not use it to bypass the one-attempt recursion guard.
  console.error('Archimancy CLI requires Node for this command, but the node handoff resolved to Bun. Configure PATH so node names a Node runtime.');
  process.exitCode = 1;
} else if (
  bunRuntime
  && command
  && nodeOnlyCommands.has(command)
  && process.env.ARCHIMANCY_DISABLE_NODE_CLI_HANDOFF !== '1'
) {
  // Compilation, local API authority, planning, and deployment load Kubernetes/AWS SDKs, TypeKro,
  // Alchemy, and worker-thread compiler paths that rely on Node internals Bun does not
  // implement (notably tcp_wrap). Hand off before application/profile
  // discovery so one command executes once under one runtime and preserves
  // every CLI option verbatim.
  const [{ spawn }, { fileURLToPath }, { installGracefulStopSignals }] = await Promise.all([
    // static-import-exception: Load Node-only modules only after deciding that
    // this Bun invocation must hand off; browser-safe CLI imports stay inert.
    import('node:child_process'), // static-import-exception: conditional Node handoff
    // static-import-exception: This is paired with the conditional Node handoff
    // above and must not enter non-handoff Bun/browser module initialization.
    import('node:url'), // static-import-exception: conditional Node handoff
    import('./graceful-stop-signals.js'), // static-import-exception: conditional Node handoff
  ]);
  const registerTypescript = new URL('./node-register-typescript.mjs', import.meta.url).href;
  const code = await new Promise<number>((resolve) => {
    const child = spawn('node', [
      '--enable-source-maps',
      '--import', registerTypescript,
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
    ], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: {
        ...process.env,
        ARCHIMANCY_DISABLE_NODE_CLI_HANDOFF: '1',
        ARCHIMANCY_DISABLE_NODE_DEPLOY_HANDOFF: '1',
        ARCHIMANCY_DISABLE_NODE_DELETE_HANDOFF: '1',
        ARCHIMANCY_DISABLE_NODE_STATUS_HANDOFF: '1',
        ARCHIMANCY_NODE_CLI_HANDOFF_ATTEMPT: '1',
      },
    });
    let settled = false;
    let forwardedSignal: 'SIGINT' | 'SIGTERM' | undefined;
    let forcedShutdown: ReturnType<typeof setTimeout> | undefined;
    // A repeat of the forwarded signal inside the runner's duplicate window is the same request, not a demand to kill.
    const stopSignals = installGracefulStopSignals({
      stop(signal) {
        if (settled) return;
        forwardedSignal = signal;
        child.kill(signal);
        forcedShutdown = setTimeout(() => child.kill('SIGKILL'), 30_000);
      },
      forceExit() { if (!settled) child.kill('SIGKILL'); },
    });
    const finish = (status: number | null) => {
      if (settled) return;
      settled = true;
      stopSignals.release();
      if (forcedShutdown) clearTimeout(forcedShutdown);
      if (forwardedSignal === 'SIGINT') { resolve(130); return; }
      if (forwardedSignal === 'SIGTERM') { resolve(143); return; }
      if (status !== null) { resolve(status); return; }
      resolve(1);
    };
    child.once('close', finish);
    child.once('error', () => finish(1));
  });
  process.exitCode = code;
} else {
  if (!bunRuntime) {
  // The installed executable starts under Node directly, so it must register
  // the same authored-TypeScript resolver used by the Bun-to-Node handoff.
  // static-import-exception: Bun must not evaluate Node's module-hook registration path.
    await import(new URL('./node-register-typescript.mjs', import.meta.url).href);
  }

  // TypeKro's level for this process, applied before any command loads TypeKro.
  // static-import-exception: resolved after the authored-TypeScript loader, like the CLI itself.
  const { cliProcessTypeKroLogLevel } = await import('./application-build-log-policy.js');
  const typeKroLogLevel = cliProcessTypeKroLogLevel(process.argv.slice(2), process.env);
  if (typeKroLogLevel !== undefined) process.env.TYPEKRO_LOG_LEVEL = typeKroLogLevel;

  // static-import-exception: register authored-TypeScript resolution before the CLI can load an application entrypoint.
  const { runCli } = await import('./cli.js');
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
  // A finished command ends its process. Normally the event loop drains at once; a handle that
  // something leaked (a child service, a socket, a timer) must not keep a failed or completed
  // command alive and hold whatever waits on it. Late retirement gets a short grace first.
  const grace = setTimeout(() => {
    const active = typeof process.getActiveResourcesInfo === 'function' ? process.getActiveResourcesInfo() : [];
    const holding = [...new Set(active)].filter(kind => kind !== 'TTYWrap').join(', ');
    console.error(`archimancy: the command finished, but ${holding || 'open handles'} kept the process alive for ${commandExitGraceMs / 1000} s; exiting.`);
    process.exit(code);
  }, commandExitGraceMs);
  grace.unref();
}
