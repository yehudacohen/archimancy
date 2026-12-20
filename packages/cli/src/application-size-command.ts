// typecast-file-boundary: kubectl JSON output and CLI flags cross external boundaries and are validated before sizing computation.
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  type ApplicationWorkloadSizingFile,
  computeWorkloadSizingFromMetrics,
  DEFAULT_APPLICATION_WORKLOAD_SIZING_FILE,
  type PodMetricsList,
  recommendationOnlyVerticalPodAutoscaler,
  type VerticalPodAutoscalerList,
} from '@archimancy/compiler';
import { stringify as stringifyYaml } from 'yaml';
import type { ApplicationDeploymentCommandIo } from './application-deployment-command-contract.js';
import { readApplicationProjectConfiguration, resolveApplicationContext } from './application-project-config.js';

const execFileAsync = promisify(execFile);

export interface ApplicationSizeCommandOptions {
  readonly namespace?: string;
  readonly context?: string;
  readonly out?: string;
  readonly source?: 'auto' | 'metrics-server' | 'vpa';
  readonly metricsFile?: string;
  readonly vpaFile?: string;
  readonly emitVpa?: string;
  readonly dryRun?: boolean;
  readonly json?: boolean;
}

export interface ApplicationSizeCommandDependencies {
  readonly fetchKubernetesJson?: (context: string, rawPath: string) => Promise<unknown>;
  readonly readText?: (path: string) => Promise<string>;
  readonly writeText?: (path: string, content: string) => Promise<void>;
  readonly now?: () => string;
}

async function defaultFetchKubernetesJson(context: string, rawPath: string): Promise<unknown> {
  const { stdout } = await execFileAsync('kubectl', ['--context', context, 'get', '--raw', rawPath], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

async function defaultWriteText(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parsePodMetricsList(value: unknown): PodMetricsList {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new Error('METRICS_SERVER_RESPONSE_INVALID: expected a Kubernetes PodMetricsList with an items array.');
  }
  return value as unknown as PodMetricsList;
}

function parseVpaList(value: unknown): VerticalPodAutoscalerList {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    throw new Error('VPA_RESPONSE_INVALID: expected a Kubernetes VerticalPodAutoscalerList with an items array.');
  }
  return value as unknown as VerticalPodAutoscalerList;
}

function formatSizingSummaryTable(document: ApplicationWorkloadSizingFile): string {
  const names = Object.keys(document.workloads).sort((left, right) => left.localeCompare(right));
  if (names.length === 0) {
    return 'No workload metrics or recommendations found.';
  }
  const lines = [
    `Workload sizing (${document.source}${document.namespace ? `, namespace=${document.namespace}` : ''}):`,
    'WORKLOAD\tREQ_CPU\tLIM_CPU\tREQ_MEM\tLIM_MEM\tSOURCE',
  ];
  for (const name of names) {
    const entry = document.workloads[name]!;
    lines.push([
      name,
      entry.requests?.cpu ?? '-',
      entry.limits?.cpu ?? '-',
      entry.requests?.memory ?? '-',
      entry.limits?.memory ?? '-',
      entry.observed?.source ?? document.source,
    ].join('\t'));
  }
  return lines.join('\n');
}

/**
 * `archimancy size` reads live pod usage from `metrics-server` and/or
 * recommendation-only VPA objects (`updateMode: "Off"`, never auto/evict mode)
 * and writes a reviewable, committed sizing file (`archimancy.sizing.json`)
 * consumed by the compiler.
 */
export async function runApplicationSizeCommand(
  options: ApplicationSizeCommandOptions,
  io: ApplicationDeploymentCommandIo,
  dependencies: ApplicationSizeCommandDependencies = {},
): Promise<number> {
  const source = options.source ?? 'auto';
  if (source !== 'auto' && source !== 'metrics-server' && source !== 'vpa') {
    io.stderr(`SIZE_SOURCE_INVALID: --source must be auto, metrics-server, or vpa (received ${JSON.stringify(source)}).`);
    return 2;
  }
  const readText = dependencies.readText ?? ((path: string) => readFile(path, 'utf8'));
  const writeText = dependencies.writeText ?? defaultWriteText;
  const fetchJson = dependencies.fetchKubernetesJson ?? defaultFetchKubernetesJson;
  const configuration = await readApplicationProjectConfiguration(io.cwd);

  const offline = Boolean(options.metricsFile || options.vpaFile);
  let context: string | undefined;
  if (!offline) {
    if (!options.namespace?.trim()) {
      io.stderr('SIZE_NAMESPACE_REQUIRED: pass --namespace <namespace> when reading live cluster metrics or VPA recommendations.');
      return 2;
    }
    context = resolveApplicationContext(options.context, configuration);
  }

  let podMetrics: PodMetricsList | undefined;
  let vpaList: VerticalPodAutoscalerList | undefined;

  if (source === 'auto' || source === 'metrics-server') {
    if (options.metricsFile) {
      podMetrics = parsePodMetricsList(JSON.parse(await readText(resolve(io.cwd, options.metricsFile))));
    } else if (context && options.namespace) {
      const rawPath = `/apis/metrics.k8s.io/v1beta1/namespaces/${encodeURIComponent(options.namespace)}/pods`;
      try {
        podMetrics = parsePodMetricsList(await fetchJson(context, rawPath));
      } catch (cause) {
        if (source === 'metrics-server') {
          io.stderr(`METRICS_SERVER_UNAVAILABLE: failed to read ${rawPath}: ${cause instanceof Error ? cause.message : String(cause)}`);
          return 1;
        }
      }
    }
  }

  if (source === 'auto' || source === 'vpa') {
    if (options.vpaFile) {
      vpaList = parseVpaList(JSON.parse(await readText(resolve(io.cwd, options.vpaFile))));
    } else if (context && options.namespace) {
      const rawPath = `/apis/autoscaling.k8s.io/v1/namespaces/${encodeURIComponent(options.namespace)}/verticalpodautoscalers`;
      try {
        vpaList = parseVpaList(await fetchJson(context, rawPath));
      } catch (cause) {
        if (source === 'vpa') {
          io.stderr(`VPA_RECOMMENDATIONS_UNAVAILABLE: failed to read ${rawPath}: ${cause instanceof Error ? cause.message : String(cause)}`);
          return 1;
        }
      }
    }
  }

  if (!podMetrics && !vpaList) {
    io.stderr('SIZE_METRICS_UNAVAILABLE: neither metrics-server pod metrics nor recommendation-only VPA objects could be read.');
    return 1;
  }

  const document = computeWorkloadSizingFromMetrics({
    ...(options.namespace ? { namespace: options.namespace } : {}),
    ...(podMetrics ? { podMetrics } : {}),
    ...(vpaList ? { vpaList } : {}),
    ...(dependencies.now ? { generatedAt: dependencies.now() } : {}),
  });

  const outPath = resolve(io.cwd, options.out ?? configuration.sizing ?? DEFAULT_APPLICATION_WORKLOAD_SIZING_FILE);
  if (!options.dryRun) {
    await writeText(outPath, `${JSON.stringify(document, null, 2)}\n`);
  }

  if (options.emitVpa) {
    const vpaNamespace = options.namespace ?? document.namespace ?? 'default';
    const manifests = Object.keys(document.workloads)
      .sort((left, right) => left.localeCompare(right))
      .map((workload) => recommendationOnlyVerticalPodAutoscaler({
        name: `${workload}-vpa`,
        namespace: vpaNamespace,
        targetDeployment: workload,
      }));
    const yaml = manifests.map((manifest) => stringifyYaml(manifest)).join('---\n');
    if (!options.dryRun) {
      await writeText(resolve(io.cwd, options.emitVpa), yaml);
    }
  }

  if (options.json) {
    io.stdout(JSON.stringify({
      written: !options.dryRun,
      path: outPath,
      sizing: document,
    }, null, 2));
  } else {
    io.stdout(formatSizingSummaryTable(document));
    io.stdout(options.dryRun
      ? `Dry run: would write reviewed sizing file to ${outPath}`
      : `Wrote reviewed sizing file to ${outPath}. Review and commit it so compilation applies these workload requests and limits.`);
  }
  return 0;
}
