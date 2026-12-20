import { realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** @internal The producer writes application relative to the Vite project root,
 * including for the maintained legacy manifest alias. */
export function applicationArtifactRoot(manifestPath: string): string {
  const directory = dirname(manifestPath);
  return directory.endsWith(join('.archimancy', 'web-artifacts'))
    ? dirname(dirname(directory)) : dirname(directory);
}

/** Bind the declared producer input before inference, executable reads or output
 * mutation. Same physical file aliases are compatible; a nearby different app
 * is not. This is input matching, never an executable/currentness grant. */
export async function assertWebArtifactApplication(application: unknown, manifestPath: string, entrypoint: string,
  authoredWorkspace?: string): Promise<void> {
  if (typeof application !== 'string' || !application.trim() || /[\0\r\n]/u.test(application)) {
    throw Object.assign(new Error('APPLICATION_WEB_ARTIFACT_APPLICATION_INVALID'), { code: 'APPLICATION_WEB_ARTIFACT_APPLICATION_INVALID' });
  }
  const declared = resolve(authoredWorkspace ?? applicationArtifactRoot(manifestPath), application);
  const selected = resolve(entrypoint);
  if (declared === selected) return;
  let failure: unknown;
  try {
    const [physicalDeclared, physicalSelected] = await Promise.all([realpath(declared), realpath(selected)]);
    if (physicalDeclared === physicalSelected) return;
  } catch (cause) { failure = cause; }
  // Preserve an actual failed identity lookup privately without exposing paths.
  throw Object.assign(new Error('APPLICATION_WEB_ARTIFACT_APPLICATION_MISMATCH',
    failure === undefined ? undefined : { cause: failure }), { code: 'APPLICATION_WEB_ARTIFACT_APPLICATION_MISMATCH' });
}
