import {
  type CapabilityEffectMethod,
  type DeploymentJsonObject,
  defineCapabilityMethod,
  digestApplicationDeploymentValue,
  EffectContractSchemaVersion,
} from '@archimancy/deployment-contract';
import { deploy } from 'alchemy/Deploy';
import { providers } from 'alchemy/Docker/Providers';
import { Stack } from 'alchemy/Stack';
import { ConfigError } from 'effect/Config';
import { SourceError } from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { ensureApplicationLocalPostgresNetwork } from './local-postgres-network.js';
import { applicationLocalPostgresResourceInputFromPlan, applicationLocalPostgresResourcesFromPlan } from './local-postgres-resources.js';
import type { ApplicationAlchemyOperationalMethodRuntime } from './operational-deployment-method.js';

type NativeMethod = CapabilityEffectMethod<DeploymentJsonObject, DeploymentJsonObject, ApplicationAlchemyOperationalMethodRuntime<undefined>>;

/**
 * @internal Native provider method bound to one immutable physical contribution.
 * Schema normalization belongs to the shared authoring/schema boundary. The
 * supplied input schema must describe { planDigest }; result describes the
 * transaction receipt below. This does not claim SQL readiness or safe retries.
 */
export function createApplicationLocalPostgresDeploymentMethod(options: {
  readonly application: string;
  readonly contribution: Parameters<typeof applicationLocalPostgresResourcesFromPlan>[0];
  readonly inputSchema: NativeMethod['effect']['input'];
  readonly resultSchema: NativeMethod['effect']['result'];
}): { readonly planDigest: string; readonly method: NativeMethod } {
  const contribution = structuredClone(options.contribution);
  // Complete native contract validation occurs before method admission, and the
  // resulting Effect captures the exact private file references without reading
  // their bytes until runtime admission.
  const resources = applicationLocalPostgresResourcesFromPlan(contribution).pipe(
    Effect.mapError(() => new ConfigError(new SourceError({ message: 'Native PostgreSQL artifact admission failed.' }))),
  );
  const planDigest = digestApplicationDeploymentValue(contribution);
  const inputSchema = Object.freeze({ ...options.inputSchema });
  const validateInput = inputSchema.validate.bind(inputSchema);
  const method: NativeMethod = defineCapabilityMethod({
    effect: {
      apiVersion: EffectContractSchemaVersion,
      identity: { application: options.application, capability: 'NativePostgresDeployment', method: 'apply', revision: 'v1' },
      input: {
        ...inputSchema,
        validate(value) {
          const checked = validateInput(value);
          if (!checked.ok) return checked;
          if (checked.value.planDigest !== planDigest || Object.keys(checked.value).length !== 1) {
            return { ok: false, error: { code: 'SCHEMA_INVALID', message: 'Native deployment input does not identify its admitted physical plan.', severity: 'error', context: {} } };
          }
          return checked;
        },
      },
      result: Object.freeze({ ...options.resultSchema }),
      guarantees: ['unfencedExternal'],
      authority: { operationId: 'deployment.apply', reauthorizeOnRetry: true },
      idempotency: { mode: 'none' }, fencing: { mode: 'none' },
      receipt: { authority: 'framework', observation: 'unsupported' },
      retry: { mode: 'never', maximumAttempts: 1 }, cancellation: { mode: 'unsupported' },
    },
    async invoke(input, runtime) {
      if (input.planDigest !== planDigest || Object.keys(input).length !== 1) {
        throw new Error('Native deployment invocation does not identify its admitted physical plan.');
      }
      await runtime.assertCurrent();
      const applied = await runtime.run(deploy({
        stack: Stack(runtime.stackKey, { providers: providers(), state: runtime.state }, resources),
        stage: 'resources', force: true,
      }));
      await runtime.assertCurrent();
      const physical = applicationLocalPostgresResourceInputFromPlan(contribution);
      await ensureApplicationLocalPostgresNetwork({
        ...physical, containerId: applied.container.id,
      }, undefined, runtime.assertCurrent);
      return { planDigest, transaction: 'applied' };
    },
  });
  return Object.freeze({ planDigest, method });
}
