import { assertLocalRuntimeEntrypointInParser } from './local-runtime-preflight-core.js';
import {
  isLocalRuntimePreflightRefusalCode,
  type LocalRuntimePreflightProcessReply,
  PREFLIGHT_PROTOCOL_VERSION,
  readLocalRuntimePreflightProcessRequest,
} from './local-runtime-preflight-process.js';

// Supplier-owned one-request parser. Application/dependency modules are bytes
// passed to parsers/resolvers; they are never imported or evaluated here.
function retireOwnGroup(): void {
  try { process.kill(-process.pid, 'SIGTERM'); }
  catch { process.exit(1); }
}

if (!process.connected || !process.send) {
  process.exitCode = 1;
} else {
  // A parent death closes IPC. The detached parser also owns the esbuild service
  // process group, so child-side retirement must include that helper.
  process.once('disconnect', retireOwnGroup);
  process.once('message', async value => {
    const request = readLocalRuntimePreflightProcessRequest(value);
    if (!request) { retireOwnGroup(); return; }
    let reply: LocalRuntimePreflightProcessReply;
    try {
      await assertLocalRuntimeEntrypointInParser(request.input);
      reply = { apiVersion: PREFLIGHT_PROTOCOL_VERSION, nonce: request.nonce, binding: request.binding, ok: true };
    } catch (cause) {
      const match = cause instanceof Error
        ? /^(LOCAL_RUNTIME_ENTRYPOINT_[A-Z_]+): workload=[A-Za-z0-9._:/?-]*(?: specifier=([A-Za-z0-9._:/@+?-]{0,256}))?$/u.exec(cause.message)
        : undefined;
      const code = match && isLocalRuntimePreflightRefusalCode(match[1]) ? match[1] : 'LOCAL_RUNTIME_ENTRYPOINT_INVALID';
      reply = { apiVersion: PREFLIGHT_PROTOCOL_VERSION, nonce: request.nonce, binding: request.binding, ok: false, code,
        ...(match?.[2] === undefined ? {} : { specifier: match[2] }) };
    }
    // No parser text, absolute source path, stack or captured bytes cross IPC.
    process.send?.(reply, error => {
      if (error) { retireOwnGroup(); return; }
      process.disconnect();
    });
  });
}
