import { execFile } from "node:child_process";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

/** The platform cluster's API endpoint as recorded in its Alchemy state. */
export interface ApplicationEksClusterConnection {
  readonly clusterName: string;
  readonly endpoint: string;
  /** Base64 PEM, as EKS returns it. */
  readonly certificateAuthorityData: string;
  readonly region: string;
}

/** One Kubernetes API request; the default transport is {@link applicationEksApiTransport}. */
export type ApplicationKubernetesApiTransport = (request: {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE";
  readonly path: string;
  readonly body?: unknown;
  readonly contentType?: string;
}) => Promise<{ readonly status: number; readonly body: unknown }>;

export interface ApplicationCnpgFinalBackupRequest {
  readonly transport: ApplicationKubernetesApiTransport;
  readonly namespace: string;
  readonly cluster: string;
  readonly name: string;
  readonly destination: string;
  readonly switchWal: (primary: string) => Promise<string>;
  readonly verifyArchive: (backup: {
    readonly backupId: string;
    readonly beginWal: string;
    readonly endWal: string;
    readonly switchedWal: string;
  }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }>;
  readonly pollIntervalMs?: number;
  /** Defaults to 30 minutes. */
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly report?: (line: string) => void;
}

export type ApplicationCnpgFinalBackupResult =
  /** `no-cluster`: the Postgres cluster (or CloudNativePG itself) is not installed, so there is nothing to back up. */
  | { readonly name: string; readonly phase: "no-cluster" }
  | { readonly name: string; readonly phase: "completed"; readonly backupId: string };

function cnpgClusterPath(namespace: string, cluster: string): string {
  return `/apis/postgresql.cnpg.io/v1/namespaces/${encodeURIComponent(namespace)}/clusters/${encodeURIComponent(cluster)}`;
}

export async function applicationCnpgArchiveIsReady(
  transport: ApplicationKubernetesApiTransport,
  namespace: string,
  cluster: string,
  destination: string,
): Promise<boolean> {
  const observed = await transport({ method: "GET", path: cnpgClusterPath(namespace, cluster) });
  if (observed.status === 404) return false;
  if (observed.status !== 200) {
    throw new Error(`POSTGRES_RESTORE_CHECK_FAILED: reading ${namespace}/${cluster} returned HTTP ${observed.status}.`);
  }
  const body = record(observed.body);
  if (record(body?.metadata)?.deletionTimestamp) return false;
  const status = record(body?.status);
  const conditions = status?.conditions;
  const hasCondition = (type: string): boolean =>
    Array.isArray(conditions) && conditions.some((condition) => record(condition)?.type === type && record(condition)?.status === "True");
  const ready = hasCondition("Ready");
  const readyInstances = typeof status?.readyInstances === "number" ? status.readyInstances : undefined;
  const hasLiveInstance = readyInstances !== undefined
    ? readyInstances >= 1
    : typeof status?.currentPrimary === "string" && status.currentPrimary.length > 0;
  // A degraded existing cluster with a live primary already archiving WAL (for example while a standby replica is Pending)
  // is already bootstrapped and must not block a declarative recovery apply behind POSTGRES_RESTORE_ID_REQUIRED.
  if (!ready && !(hasCondition("ContinuousArchiving") && hasLiveInstance)) return false;
  const backup = record(record(record(body?.spec)?.backup)?.barmanObjectStore);
  const destinationPath = typeof backup?.destinationPath === "string" ? backup.destinationPath.replace(/\/$/u, "") : "";
  const serverName = typeof backup?.serverName === "string" ? backup.serverName : "";
  if (!destinationPath || !serverName || `${destinationPath}/${serverName}` !== destination) {
    throw new Error(`POSTGRES_ARCHIVE_GENERATION_MISMATCH: ${namespace}/${cluster} is already serving with a different archive generation.`);
  }
  return true;
}

/**
 * Takes one on-demand CloudNativePG backup to the cluster's configured object
 * store, switches WAL on the primary and waits for the completed backup's
 * WAL range through the switch to be visible in the archive.
 */
export async function runApplicationCnpgFinalBackup(request: ApplicationCnpgFinalBackupRequest): Promise<ApplicationCnpgFinalBackupResult> {
  const sleep = request.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = request.now ?? Date.now;
  const pollIntervalMs = request.pollIntervalMs ?? 10_000;
  const deadline = now() + (request.timeoutMs ?? 30 * 60_000);
  const collection = `/apis/postgresql.cnpg.io/v1/namespaces/${encodeURIComponent(request.namespace)}/backups`;
  const clusterPath = cnpgClusterPath(request.namespace, request.cluster);
  // A cluster that never came up (or CloudNativePG not installed) holds no data to keep.
  const cluster = await request.transport({
    method: "GET",
    path: clusterPath,
  });
  if (cluster.status === 404) return { name: request.name, phase: "no-cluster" };
  if (cluster.status !== 200) {
    throw new Error(`FINAL_BACKUP_FAILED: reading Postgres cluster ${request.namespace}/${request.cluster} returned HTTP ${cluster.status}: ${describe(cluster.body)}. Nothing was deleted.`);
  }
  const created = await request.transport({
    method: "POST",
    path: collection,
    body: {
      apiVersion: "postgresql.cnpg.io/v1",
      kind: "Backup",
      metadata: { name: request.name, namespace: request.namespace, labels: { "app.kubernetes.io/managed-by": "archimancy" } },
      // TODO(typekro#302): the Barman Cloud plugin method once TypeKro releases #302.
      spec: { cluster: { name: request.cluster }, method: "barmanObjectStore", target: "primary" },
    },
  });
  if (created.status !== 201 && created.status !== 200) {
    throw new Error(`FINAL_BACKUP_FAILED: creating Backup ${request.namespace}/${request.name} returned HTTP ${created.status}: ${describe(created.body)}`);
  }
  request.report?.(`Final backup ${request.namespace}/${request.name} requested for cluster ${request.cluster}.`);
  let lastPhase = "";
  for (;;) {
    const observed = await request.transport({ method: "GET", path: `${collection}/${encodeURIComponent(request.name)}` });
    if (observed.status !== 200) {
      throw new Error(`FINAL_BACKUP_FAILED: reading Backup ${request.namespace}/${request.name} returned HTTP ${observed.status}: ${describe(observed.body)}`);
    }
    const status = record(record(observed.body)?.status);
    const phase = typeof status?.phase === "string" ? status.phase : "";
    if (phase === "completed") {
      const { backupId, beginWal, endWal, destinationPath, serverName } = status ?? {};
      if (typeof backupId !== "string" || !/^\d{8}T\d{6}$/u.test(backupId)
        || typeof beginWal !== "string" || !/^[0-9A-F]{24}$/u.test(beginWal)
        || typeof endWal !== "string" || !/^[0-9A-F]{24}$/u.test(endWal)
        || typeof destinationPath !== "string" || typeof serverName !== "string"
        || `${destinationPath.replace(/\/$/u, "")}/${serverName}` !== request.destination) {
        throw new Error(`FINAL_BACKUP_FAILED: Backup ${request.name} completed without matching archive identity and WAL boundaries. Nothing was deleted.`);
      }
      const current = await request.transport({ method: "GET", path: clusterPath });
      const primary = record(record(current.body)?.status)?.currentPrimary;
      if (current.status !== 200 || typeof primary !== "string" || !/^[a-z0-9][a-z0-9.-]*$/u.test(primary)) {
        throw new Error(`FINAL_BACKUP_FAILED: cannot determine the current Postgres primary for Backup ${request.name}. Nothing was deleted.`);
      }
      const switchedWal = await request.switchWal(primary);
      if (!/^[0-9A-F]{24}$/u.test(switchedWal)) {
        throw new Error(`FINAL_BACKUP_FAILED: WAL switch for Backup ${request.name} returned no segment. Nothing was deleted.`);
      }
      request.report?.(`Final backup ${backupId} completed; waiting for archived WAL through ${switchedWal}.`);
      let previous = "";
      while (now() < deadline) {
        const result = await request.verifyArchive({ backupId, beginWal, endWal, switchedWal });
        if (result.ok && now() < deadline) return { name: request.name, phase: "completed", backupId };
        if (result.ok) break;
        if (result.reason !== previous) request.report?.(`Final backup ${backupId}: ${result.reason}.`);
        previous = result.reason;
        await sleep(pollIntervalMs);
      }
      throw new Error(`FINAL_BACKUP_WAL_TIMEOUT: Backup ${backupId} did not verify in the archive in time${previous ? ` (${previous})` : ""}. Nothing was deleted.`);
    }
    if (phase === "failed") {
      throw new Error(`FINAL_BACKUP_FAILED: Backup ${request.namespace}/${request.name} failed: ${typeof status?.error === "string" ? status.error : "no error reported"}. Nothing was deleted.`);
    }
    if (phase !== lastPhase) request.report?.(`Final backup ${request.name}: ${phase || "pending"}.`);
    lastPhase = phase;
    if (now() >= deadline) {
      throw new Error(`FINAL_BACKUP_TIMEOUT: Backup ${request.namespace}/${request.name} did not complete in time (last phase ${phase || "pending"}). Nothing was deleted.`);
    }
    await sleep(pollIntervalMs);
  }
}

export interface ApplicationAcmeRetirementRequest {
  readonly transport: ApplicationKubernetesApiTransport;
  readonly pollIntervalMs?: number;
  /** Defaults to 10 minutes. */
  readonly timeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly report?: (line: string) => void;
}

const certificates = "/apis/cert-manager.io/v1/certificates";
const challenges = "/apis/acme.cert-manager.io/v1/challenges";

/**
 * Retires cert-manager's ACME work before a teardown removes cert-manager.
 * Deletes every Certificate, then waits until no ACME Challenge is left:
 * each Challenge's finalizer is cert-manager removing its DNS-01 record, which
 * needs cert-manager and its DNS role, so this runs while both still exist.
 * Without cert-manager installed there is nothing to retire. A Challenge left
 * at the timeout throws with its state, so the caller deletes nothing; no
 * finalizer is ever removed here.
 */
export async function retireApplicationAcmeChallenges(request: ApplicationAcmeRetirementRequest): Promise<{ readonly certificates: number }> {
  const sleep = request.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = request.now ?? Date.now;
  const pollIntervalMs = request.pollIntervalMs ?? 5_000;
  const deadline = now() + (request.timeoutMs ?? 10 * 60_000);
  const listed = await request.transport({ method: "GET", path: certificates });
  // No cert-manager CRDs: nothing was ever issued.
  if (listed.status === 404) return { certificates: 0 };
  if (listed.status !== 200) throw new Error(`ACME_RETIREMENT_FAILED: listing Certificates returned HTTP ${listed.status}: ${describe(listed.body)}. Nothing was deleted.`);
  const items = listItems(listed.body);
  for (const item of items) {
    const metadata = record(item.metadata);
    const name = typeof metadata?.name === "string" ? metadata.name : "";
    const namespace = typeof metadata?.namespace === "string" ? metadata.namespace : "";
    if (!name || !namespace) continue;
    // Foreground: the Certificate goes only after its requests, orders and challenges.
    const path = `/apis/cert-manager.io/v1/namespaces/${encodeURIComponent(namespace)}/certificates/${encodeURIComponent(name)}?propagationPolicy=Foreground`;
    const deleted = await request.transport({ method: "DELETE", path });
    if (deleted.status !== 200 && deleted.status !== 202 && deleted.status !== 404) {
      throw new Error(`ACME_RETIREMENT_FAILED: deleting Certificate ${namespace}/${name} returned HTTP ${deleted.status}: ${describe(deleted.body)}. Nothing else was deleted.`);
    }
  }
  if (items.length > 0) request.report?.(`ACME: deleted ${items.length} Certificate${items.length === 1 ? "" : "s"}; waiting for cert-manager to retire their challenges.`);
  for (;;) {
    const pending = await request.transport({ method: "GET", path: challenges });
    if (pending.status === 404) return { certificates: items.length };
    if (pending.status !== 200) throw new Error(`ACME_RETIREMENT_FAILED: listing Challenges returned HTTP ${pending.status}: ${describe(pending.body)}. Nothing else was deleted.`);
    const left = listItems(pending.body);
    if (left.length === 0) return { certificates: items.length };
    if (now() >= deadline) {
      const states = left.map((item) => {
        const metadata = record(item.metadata);
        const status = record(item.status);
        return `${String(metadata?.namespace)}/${String(metadata?.name)} (${typeof status?.state === "string" ? status.state : "no state"}${typeof status?.reason === "string" ? `: ${status.reason}` : ""})`;
      });
      throw new Error(`ACME_CHALLENGES_NOT_RETIRED: cert-manager did not retire ${states.join(", ")} in time. Nothing else was deleted; cert-manager is still running.`);
    }
    await sleep(pollIntervalMs);
  }
}

function listItems(body: unknown): readonly Readonly<Record<string, unknown>>[] {
  const items = record(body)?.items;
  return Array.isArray(items) ? items.flatMap((item) => { const value = record(item); return value ? [value] : []; }) : [];
}

export interface ApplicationEksApiTransportOptions {
  /** The AWS CLI profile `aws eks get-token` uses. */
  readonly awsProfile?: string;
  /** Process environment for `aws eks get-token` (credentials, profile). */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** Returns a bearer token; defaults to `aws eks get-token`, re-run every ten minutes. */
  readonly token?: () => Promise<string>;
}

function eksTokenArguments(connection: ApplicationEksClusterConnection, profile: string | undefined): string[] {
  return ["eks", "get-token", "--cluster-name", connection.clusterName, "--region", connection.region, "--output", "json", ...(profile ? ["--profile", profile] : [])];
}

/** Runs the switch on the admitted primary through a CA-pinned EKS connection. */
export async function switchApplicationEksPostgresWal(
  connection: ApplicationEksClusterConnection,
  namespace: string,
  primary: string,
  options: Pick<ApplicationEksApiTransportOptions, "awsProfile" | "environment">,
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "archimancy-cnpg-"));
  const kubeconfig = join(directory, "kubeconfig");
  try {
    const target = connection.clusterName;
    await writeFile(kubeconfig, JSON.stringify({
      apiVersion: "v1",
      kind: "Config",
      clusters: [{ name: target, cluster: { server: connection.endpoint, "certificate-authority-data": connection.certificateAuthorityData } }],
      contexts: [{ name: target, context: { cluster: target, user: target } }],
      users: [{ name: target, user: { exec: {
        apiVersion: "client.authentication.k8s.io/v1beta1",
        command: "aws",
        args: eksTokenArguments(connection, options.awsProfile),
        interactiveMode: "Never",
      } } }],
      "current-context": target,
    }), { mode: 0o600 });
    const { stdout } = await promisify(execFile)("kubectl", [
      "--kubeconfig", kubeconfig, "--request-timeout=30s", "-n", namespace, "exec", primary, "-c", "postgres", "--",
      "psql", "-XAtq", "--no-password", "-v", "ON_ERROR_STOP=1", "-d", "postgres", "-c", "SELECT pg_walfile_name(pg_switch_wal())",
    ], { env: { ...process.env, ...options.environment }, timeout: 45_000 });
    return stdout.trim();
  } catch (cause) {
    throw new Error(`FINAL_BACKUP_FAILED: could not switch WAL on ${namespace}/${primary}. Check kubectl and pod exec access. Nothing was deleted.`, { cause });
  } finally {
    await unlink(kubeconfig).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await rmdir(directory);
  }
}

/**
 * A Kubernetes API transport to an EKS cluster: TLS pinned to the cluster's
 * CA, authenticated with a short-lived `aws eks get-token` bearer token, the
 * same credential the TypeKro connection uses. No token is stored.
 */
export function applicationEksApiTransport(connection: ApplicationEksClusterConnection, options: ApplicationEksApiTransportOptions = {}): ApplicationKubernetesApiTransport {
  const ca = Buffer.from(connection.certificateAuthorityData, "base64");
  const base = new URL(connection.endpoint);
  let cached: { readonly token: string; readonly until: number } | undefined;
  const token = async () => {
    if (options.token) return options.token();
    if (cached && cached.until > Date.now()) return cached.token;
    const { stdout } = await promisify(execFile)(
      "aws",
      eksTokenArguments(connection, options.awsProfile),
      // typecast: an explicit environment overrides the inherited one; undefined values unset nothing.
      { env: { ...process.env, ...options.environment } as NodeJS.ProcessEnv },
    );
    const value = record(record(JSON.parse(stdout))?.status)?.token;
    if (typeof value !== "string" || value.length === 0) throw new Error("aws eks get-token returned no token.");
    cached = { token: value, until: Date.now() + 10 * 60_000 };
    return value;
  };
  return async ({ method, path, body, contentType }) => {
    const bearer = await token();
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const call = httpsRequest({
        protocol: base.protocol,
        hostname: base.hostname,
        port: base.port || 443,
        path,
        method,
        ca,
        headers: {
          authorization: `Bearer ${bearer}`,
          accept: "application/json",
          ...(payload === undefined ? {} : { "content-type": contentType ?? "application/json", "content-length": Buffer.byteLength(payload) }),
        },
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown = text;
          try { parsed = text ? JSON.parse(text) : undefined; } catch { /* keep text */ }
          resolve({ status: response.statusCode ?? 0, body: parsed });
        });
      });
      call.on("error", reject);
      call.setTimeout(30_000, () => call.destroy(new Error(`Kubernetes API ${method} ${path} timed out.`)));
      if (payload !== undefined) call.write(payload);
      call.end();
    });
  };
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  // typecast: a non-array object from a JSON response, read field by field with type checks.
  return value && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined;
}

function describe(body: unknown): string {
  const message = record(body)?.message;
  return typeof message === "string" ? message : typeof body === "string" ? body.slice(0, 200) : "no message";
}
