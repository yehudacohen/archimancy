import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';

/** @internal Operational state identity, independent of provider/profile selection. */
export interface ApplicationAlchemyOperationalIdentity {
  readonly version: 'archimancy.operationalIdentity/v1alpha1';
  readonly application: string;
  readonly name: string;
  readonly key: string;
  readonly digest: string;
  readonly canonical: string;
}

/**
 * @internal Names are already resolved by the CLI/project boundary. This does not
 * choose a profile, default a deployment name, or authorize legacy state adoption.
 * Provider/configuration changes belong in the plan and migration receipts, not
 * in the identity used to serialize writers for one deployment.
 */
export function applicationAlchemyOperationalIdentity(input: {
  readonly application: string;
  readonly name: string;
}): ApplicationAlchemyOperationalIdentity {
  for (const value of [input.application, input.name]) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: canonical names explicitly reject control characters.
    if (typeof value !== 'string' || !value || value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) {
      throw new Error('Deployment application and name require non-empty canonical names without control characters.');
    }
  }
  const version = 'archimancy.operationalIdentity/v1alpha1';
  const canonical = [version, input.application, input.name]
    .map(value => `${new TextEncoder().encode(value).length}:${value}`).join('|');
  const digest = digestApplicationDeploymentValue({ canonical });
  // A distinct key domain prevents accidental collision/adoption with legacy
  // installation-shaped state. Moving existing state needs the migration codec.
  const key = `archimancy-deployment-${digest.slice(7)}`;
  return Object.freeze({ version, application: input.application, name: input.name, key, digest, canonical });
}
