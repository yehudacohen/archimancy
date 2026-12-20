import { createHash } from 'node:crypto';
import { kubernetesSubdomainName } from '../kubernetes-naming.js';

export function objectConfig(value: unknown): Readonly<Record<string, unknown>> {
  // typecast: the runtime guard narrows unknown to a non-array object whose fields are read defensively.
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : {};
}

export function stringConfig(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function numberConfig(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function kubernetesName(value: string): string {
  return kubernetesSubdomainName(value, { maxLength: null, fallback: 'app' });
}

export function jsName(value: string): string {
  return `declaration_${createHash('sha256').update(value).digest('hex').slice(0, 12)}`;
}

export { workflowObjectEnabledEnvironment } from '@archimancy/deployment-compiler';
