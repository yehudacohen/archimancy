import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { digestApplicationParameterDocument, readApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import type { ApplicationDeploymentCommandIo } from './application-deployment-command-contract.js';

export interface ApplicationPlatformOutputsFetchOptions {
  /** `arn:aws:ssm:<region>:<account>:parameter/<name>`: the platform's outputs parameter. */
  readonly parameterArn: string;
  /** The pointer version to read; the current one when omitted. */
  readonly version?: number;
  readonly awsProfile: string;
  /** Where the verified outputs document is written. */
  readonly out: string;
}

export type ApplicationPlatformOutputsRead = (input: {
  readonly accountId: string;
  readonly region: string;
  readonly awsProfile: string;
  readonly name: string;
  readonly version?: number;
}) => Promise<{ readonly version: number; readonly document: string }>;

const parameterArnPattern = /^arn:aws[a-z-]*:ssm:([a-z0-9-]+):(\d{12}):parameter(\/[A-Za-z0-9_.\-/]+)$/u;

/**
 * `archimancy platform-outputs <parameter-arn>`: reads a shared platform's
 * published outputs (resolving and digest-verifying a document published as
 * parts), validates them as platform outputs and writes the document to a file
 * for `archimancy deploy --platform-outputs`. Prints the pointer version read.
 */
export async function runApplicationPlatformOutputsFetch(
  options: ApplicationPlatformOutputsFetchOptions,
  io: ApplicationDeploymentCommandIo,
  read: ApplicationPlatformOutputsRead = readWithDeploymentAlchemy,
): Promise<number> {
  const match = parameterArnPattern.exec(options.parameterArn);
  if (!match?.[1] || !match[2] || !match[3]) {
    io.stderr('PLATFORM_OUTPUTS_PARAMETER_INVALID: give the outputs parameter as arn:aws:ssm:<region>:<account>:parameter/<name>.');
    return 2;
  }
  const { version, document } = await read({
    accountId: match[2], region: match[1], awsProfile: options.awsProfile, name: match[3],
    ...(options.version !== undefined ? { version: options.version } : {}),
  });
  readApplicationAwsPlatformOutputs(document);
  await mkdir(dirname(options.out), { recursive: true });
  const staged = `${options.out}.partial`;
  await writeFile(staged, document, { mode: 0o600 });
  await rename(staged, options.out);
  io.stderr(`Wrote ${options.out}: ${match[3]} version ${version}, ${digestApplicationParameterDocument(document)}.`);
  io.stdout(String(version));
  return 0;
}

async function readWithDeploymentAlchemy(input: Parameters<ApplicationPlatformOutputsRead>[0]) {
  // static-import-exception: only this command reads a parameter from AWS.
  const { readApplicationAwsParameterDocument } = await import('@archimancy/deployment-alchemy');
  return readApplicationAwsParameterDocument(input);
}
