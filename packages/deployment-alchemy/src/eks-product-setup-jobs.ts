import type { ApplicationArtifactDeploymentNode, ApplicationAwsPlanResource, DeploymentJsonObject, DeploymentJsonValue } from '@archimancy/deployment-contract';

function object(value: DeploymentJsonValue | undefined): DeploymentJsonObject | undefined {
  // typecast: a non-array object of the plan's JSON configuration, read field by field.
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DeploymentJsonObject : undefined;
}

/**
 * Binds each setup Job that names a compiled artifact by its logical reference to that artifact's built image
 * output, and to the artifact's source digest, which names the Job: a rebuilt image from changed sources is a new
 * Job, while the same sources keep the finished one. Jobs that pin an image reference are returned unchanged.
 */
export function bindEksProductSetupJobArtifacts(
  resource: ApplicationAwsPlanResource,
  artifacts: readonly ApplicationArtifactDeploymentNode[],
): ApplicationAwsPlanResource {
  const spec = object(resource.configuration.spec);
  const jobs = spec?.jobs;
  if (!spec || !Array.isArray(jobs)) return resource;
  const bound = jobs.map((entry): DeploymentJsonValue => {
    const job = object(entry);
    const logical = object(job?.image)?.artifact;
    if (!job || typeof logical !== 'string') return entry;
    const matches = artifacts.filter((node) => node.spec.artifactType !== 'wasmComponent' && node.spec.sourceDescriptor.logicalReference === logical);
    const [artifact] = matches;
    const sourceDigest = artifact?.spec.sourceDescriptor.sourceDigest;
    if (matches.length !== 1 || !artifact || typeof sourceDigest !== 'string') {
      throw new Error(`PRODUCT_SETUP_JOB_ARTIFACT_UNKNOWN: setup job ${String(job.id)} names image artifact ${logical}, which the application's compile builds ${matches.length === 0 ? 'nowhere' : 'more than once'}.`);
    }
    return { ...job, image: { output: `output://${artifact.id}/immutableReference`, identity: sourceDigest } };
  });
  return { ...resource, configuration: { ...resource.configuration, spec: { ...spec, jobs: bound } } };
}
