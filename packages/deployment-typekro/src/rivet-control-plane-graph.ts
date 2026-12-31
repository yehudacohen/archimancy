// typecast-file-boundary: TypeKro's Kubernetes resource factories type their
// inputs with @kubernetes/client-node shapes; every option below is validated
// before constructing resources.
//
// Generic, zero-framework-coupling Rivet engine control-plane factory and KRO
// ResourceGraphDefinitions for TypeKro. Imports only `typekro`, `typekro/kubernetes`,
// and `arktype` so this module can be lifted directly into an upstream TypeKro
// `rivet` ecosystem factory package.
import { type } from 'arktype';
import { Cel, toResourceGraph } from 'typekro';
import {
  job,
  networkPolicy,
  podDisruptionBudget,
  secret,
  service,
  serviceAccount,
  statefulSet,
} from 'typekro/kubernetes';

export const RIVET_DEFAULT_ENGINE_IMAGE =
  'docker.io/rivetdev/engine:3.1.3@sha256:b8c5a9baa498978777835076bd22121b9242995ccebc8cdac0cc10d7802a56a0';

export const RIVET_DEFAULT_CURL_IMAGE =
  'curlimages/curl:8.11.1@sha256:c1fe1679c34d9784c1b0d1e5f62ac0a79fca01fb6377cdd33e90473c6f9f9a69';

/** Official self-hosted Rivet Kubernetes graceful shutdown budget (seconds). */
export const RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS = 660;

/** Default per-replica Rivet log shard disk budget (512 MiB, sized for a 5Gi PVC). */
export const RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES = 512 * 1024 * 1024;

/** Default per-replica Rivet retained log-shard payload budget (128 MiB). */
export const RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES = 128 * 1024 * 1024;

/** Default per-replica Rivet cold store disk cache budget (256 MiB, sized for a 5Gi PVC). */
export const RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES = 256 * 1024 * 1024;

/** Default per-replica Rivet S3 cold-store in-memory SlateDB block cache budget (512 MiB). */
export const RIVET_DEFAULT_S3_COLD_STORE_BLOCK_CACHE_BYTES = 512 * 1024 * 1024;

/** Upper bound for auto-sized S3 cold-store local disk cache (4 GiB) to curb Linux page-cache RSS growth. */
export const RIVET_DEFAULT_S3_COLD_STORE_DISK_CACHE_MAX_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * Default Kubernetes PriorityClass for stateful platform control planes:
 * strictly below `system-cluster-critical` (2,000,000,000) so it never preempts
 * CoreDNS/Karpenter/CSI controllers, while preempting ordinary priority-0
 * stateless pods off a volume-pinned AZ node during restarts.
 */
export const RIVET_DEFAULT_PRIORITY_CLASS_NAME = 'archimancy-platform-stateful';
export const RIVET_DEFAULT_PRIORITY_CLASS_VALUE = 1_000_000;

// Measured Dec 10 on staging: an engine restart made every node reconnect at once,
// and 3.1.1's 100 ms overload retry hint kept them in a ~1,000 refusals/min
// livelock at 92% CPU. A 3 s hint ended it. Every other storage setting is
// Rivet's default.
export const RIVET_STORAGE_OVERLOAD_RETRY = [
  { name: 'RIVET__STORAGE__LOG_SHARD__OVERLOAD_RETRY_AFTER_MS', value: '3000' },
] as const;

// Verified against rivet-engine 3.1.1's Pegboard config (deny_unknown_fields):
// after an engine restart every node reconnects at once, and storage refuses
// node registrations past 256 in flight (`command_capacity`) with a fixed
// 100 ms hint, so the fleet retries in a tight loop. Admitting at most 20
// connects a second (burst 40) sheds the rest before storage, with a 2 s hint
// each node waits one to two times, so a few hundred nodes re-register within
// seconds and never fill the registration window.
export const RIVET_NODE_CONNECT_ADMISSION_DEFAULTS = [
  { name: 'RIVET__PEGBOARD__NODE_CONNECT_ADMISSIONS_PER_SECOND', value: '20' },
  { name: 'RIVET__PEGBOARD__NODE_CONNECT_ADMISSION_BURST', value: '40' },
  { name: 'RIVET__PEGBOARD__NODE_CONNECT_RETRY_AFTER_MS', value: '2000' },
] as const;

// Only for file-system object storage, which shares the instance's disk with the
// log shards (Dec 10: 9.2 GiB of compacted objects filled a 10Gi volume): bound
// depot event/heartbeat retention, release idle log-shard payloads, disable the
// redundant cold-store disk cache, and apply the v3.1.3-verified coalescing and
// compaction defaults (v3.1.4-only fields such as min_compaction_sources and
// maintainer_cold_batch_delay_ms must wait until RIVET_DEFAULT_ENGINE_IMAGE bumps).
// Also explicitly set block_cache_bytes (512 MiB default, scaling up to 1.5 GiB
// on >= 4Gi pods), meta_cache_bytes (64 MiB default, scaling up to 128 MiB on
// >= 4Gi pods), L0_MAX_SSTS (48), MAX_CONCURRENT_COMPACTIONS (4, scaled to 2
// when CPU limit < 2), ALARMS__MAX_OPERATIONS (64), idle-close timers
// (SHORT_IDLE_CLOSE_MS=60000, VOLUME_IDLE_CLOSE_MS=300000,
// VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS=300000 to avoid immediate volume_idle_close
// flush storms), MAX_WORKER_OPEN_VOLUME_BYTES (512 MiB default, scaled as
// clamp(memoryLimit / 8, 16 MiB, 2 GiB) so longer idle-close windows never
// inherit Rivet's 5 GiB upstream default on smaller pods), and
// max_background_cold_reads (16): with
// auto_provision_partitions enabled, Rivet 3.1.3 drops block_cache_bytes from
// 512 MiB to 128 MiB and meta_cache_bytes from 512 MiB to 4 MiB, while
// max_background_cold_reads defaults to 4.
export const RIVET_STORAGE_RETENTION_DEFAULTS = [
  { name: 'RIVET__STORAGE__EVENTS__RETAINED_ROWS', value: '50000' },
  { name: 'RIVET__STORAGE__HEARTBEAT_GC__RETENTION_MS', value: '3600000' },
  { name: 'RIVET__STORAGE__LOG_SHARD__RELEASE_IDLE_PAYLOADS_AFTER_MS', value: '300000' },
  { name: 'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS', value: '300000' },
  { name: 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS', value: '30000' },
  { name: 'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS', value: '48' },
  { name: 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS', value: '4' },
  { name: 'RIVET__STORAGE__COLD_STORE__COMPACTED_SST_BYTES', value: '67108864' },
  { name: 'RIVET__STORAGE__COLD_STORE__UNFLUSHED_BUDGET_BYTES', value: '134217728' },
  { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(RIVET_DEFAULT_S3_COLD_STORE_BLOCK_CACHE_BYTES) },
  { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: '67108864' },
  { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH', value: 'false' },
  { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'false' },
  { name: 'RIVET__STORAGE__ALARMS__MAX_OPERATIONS', value: '64' },
  { name: 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS', value: '60000' },
  { name: 'RIVET__STORAGE__KV_COMMANDS__VOLUME_IDLE_CLOSE_MS', value: '300000' },
  { name: 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES', value: '536870912' },
  { name: 'RIVET__STORAGE__VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS', value: '300000' },
  { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '16' },
] as const;

// Verified against rivet-engine 3.1.3's DepotConfig (deny_unknown_fields):
// when backed by object storage (S3), Rivet's default cold-store settings flush
// tiny L0 SSTs every few seconds across all partitions and compact every 4 L0s,
// driving millions of billable PUT/GET requests per day. Coalescing cold flushes
// over 5 min / 8 MiB (must stay below stop_timeout_ms = 480 s after 10% jitter;
// data remains replicated in block WALs), keeping memtable flush throttle at
// 30 s so multi-batch 1,024-record stop-readiness drains finish comfortably
// inside the 480 s stop timeout, raising L0 compaction thresholds to 48 SSTs
// with up to 4 concurrent compactions (2 when CPU limit < 2), extending
// idle-close timers (60 s short / 300 s volume and volume-client) to curb
// immediate volume_idle_close flush churn, raising alarm operation headroom to
// 64, caching flushed and compacted SSTs on local disk, slowing manifest
// refreshes to 60 s, giving replaced workers a 10 min missing-worker grace
// window for EBS volume reattach, capping auto-balancing at 1 partition per
// core, raising background cold-read concurrency to 16, and bounding in-memory
// block cache, retained log-shard payloads, idle payload release, depot event
// rows, and heartbeat GC cuts S3 API churn and keeps RSS bounded on single- and
// multi-replica S3 deployments.
export const RIVET_S3_COLD_STORE_DEFAULTS = [
  { name: 'RIVET__STORAGE__BALANCING__MISSING_WORKER_MS', value: '600000' },
  { name: 'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS', value: '300000' },
  { name: 'RIVET__STORAGE__WRITE_TO_COLD_ABOVE_BYTES', value: '8388608' },
  { name: 'RIVET__STORAGE__FLUSH_PIGGYBACK_MIN_BYTES', value: '1048576' },
  { name: 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS', value: '30000' },
  { name: 'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS', value: '48' },
  { name: 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS', value: '4' },
  { name: 'RIVET__STORAGE__COLD_STORE__COMPACTED_SST_BYTES', value: '67108864' },
  { name: 'RIVET__STORAGE__COLD_STORE__UNFLUSHED_BUDGET_BYTES', value: '67108864' },
  { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(RIVET_DEFAULT_S3_COLD_STORE_BLOCK_CACHE_BYTES) },
  { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: '67108864' },
  { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH', value: 'true' },
  { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'true' },
  { name: 'RIVET__STORAGE__ALARMS__MAX_OPERATIONS', value: '64' },
  { name: 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS', value: '60000' },
  { name: 'RIVET__STORAGE__KV_COMMANDS__VOLUME_IDLE_CLOSE_MS', value: '300000' },
  { name: 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES', value: '536870912' },
  { name: 'RIVET__STORAGE__VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS', value: '300000' },
  { name: 'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES', value: String(RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES) },
  { name: 'RIVET__STORAGE__LOG_SHARD__RELEASE_IDLE_PAYLOADS_AFTER_MS', value: '300000' },
  { name: 'RIVET__STORAGE__EVENTS__RETAINED_ROWS', value: '50000' },
  { name: 'RIVET__STORAGE__HEARTBEAT_GC__RETENTION_MS', value: '3600000' },
  { name: 'RIVET__STORAGE__MANIFEST_REFRESH_MS', value: '60000' },
  { name: 'RIVET__STORAGE__BALANCING__PARTITIONS_PER_CORE', value: '1' },
  { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '16' },
] as const;

/**
 * Strictly non-destructive startup orphan guard for self-hosted Rivet engines.
 *
 * When a multi-replica cluster suffers overlapping preemptions, a newly created
 * volume can leave an empty unbootstrapped WAL stub (`pointer: null`,
 * `storedColdPosition: null`, every replica `volume_seq == 0`) that blocks
 * storage startup readiness (`hot_blocker=target_absent`).
 *
 * This wrapper:
 * - Forwards stdout/stderr and SIGTERM/SIGINT cleanly to `rivet-engine`,
 *   waiting for graceful shutdown completion before exiting.
 * - Watches startup logs ONLY until `/ready` returns HTTP 200, then hands off
 *   the pipe directly to `exec cat` with zero steady-state logic.
 * - Before pruning any stub, independently double-checks authoritative cluster
 *   state via `rivet-engine storage volume inspect <KEY>` and requires ALL of:
 *   `pointer == null`, `pendingFork == false`, `pendingOpen == false`,
 *   matching incarnation present with `storedColdPosition == null`, and every
 *   `volume_seq` / `client_epoch` field equal to `0`.
 * - Ensures configured `RIVET__STORAGE__LOG_DIRECTORY` and
 *   `RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH` directories exist before
 *   starting `rivet-engine` (avoids ENOENT from `statvfs` on a fresh empty PVC).
 * - Never touches PVCs or local disk files, and always fails open to normal
 *   `rivet-engine` startup if `jq` or the inspect/delete CLI is unavailable or
 *   encounters a transient object-store/peer error.
 */
export const RIVET_STARTUP_ORPHAN_GUARD_SCRIPT = String.raw`set -u
RIVET_ENGINE_BIN="${'$'}{RIVET_ENGINE_BIN:-rivet-engine}"
RIVET_READY_URL="${'$'}{RIVET_READY_URL:-http://127.0.0.1:6420/ready}"

if [ -n "${'$'}{RIVET__STORAGE__LOG_DIRECTORY:-}" ]; then
  mkdir -p -- "$RIVET__STORAGE__LOG_DIRECTORY" || exit 1
fi
if [ -n "${'$'}{RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH:-}" ]; then
  mkdir -p -- "$RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH" || exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  exec "$RIVET_ENGINE_BIN" "$@"
fi

WORK_DIR="${'$'}{RIVET_STARTUP_GUARD_DIR:-/tmp}"
PIPE="$WORK_DIR/rivet-engine.pipe"
SEEN_FILE="$WORK_DIR/rivet-orphan-seen"
rm -f "$PIPE" "$SEEN_FILE"
if ! mkfifo "$PIPE" 2>/dev/null; then
  exec "$RIVET_ENGINE_BIN" "$@"
fi
: > "$SEEN_FILE"

JQ_EXTRACT='
def hex2:
  ["0","1","2","3","4","5","6","7","8","9","a","b","c","d","e","f"] as $h
  | ($h[(. / 16 | floor)] + $h[. % 16]);
def decode_rust_bytes:
  def step:
    if length == 0 then ""
    elif startswith("\\x") and length >= 4 then (.[2:4] | ascii_downcase) + (.[4:] | step)
    elif startswith("\\0") then "00" + (.[2:] | step)
    elif startswith("\\n") then "0a" + (.[2:] | step)
    elif startswith("\\r") then "0d" + (.[2:] | step)
    elif startswith("\\t") then "09" + (.[2:] | step)
    elif startswith("\\\\") then "5c" + (.[2:] | step)
    elif startswith("\\\"") then "22" + (.[2:] | step)
    elif startswith("\\\u0027") then "27" + (.[2:] | step)
    else (.[0:1] | explode[0] | hex2) + (.[1:] | step)
    end;
  step;
(capture("volume=(?<v>\"(?:[^\"\\\\]|\\\\.)*\")") | .v | fromjson) as $vol
| ($vol | capture("partition_key: b\"(?<pk>(?:[^\"\\\\]|\\\\.)*)\", name: (?<nm>None|Some\\(b\"(?:[^\"\\\\]|\\\\.)*\"\\)) \\}, volume_incarnation: \\[(?<inc>[0-9, ]+)\\]")) as $m
| ($m.pk | decode_rust_bytes) as $pk_hex
| (if $m.nm == "None" then "" else ($m.nm | capture("^Some\\(b\"(?<n>(?:[^\"\\\\]|\\\\.)*)\"\\)$") | ":" + (.n | decode_rust_bytes)) end) as $nm_hex
| ($m.inc | split(",") | map(gsub("^\\s+|\\s+$"; "") | tonumber) | select(length == 16 and all(. >= 0 and . <= 255))) as $bytes
| ($bytes | map(hex2) | join("")) as $inc_hex
| ($inc_hex | "\(.[0:8])-\(.[8:12])-\(.[12:16])-\(.[16:20])-\(.[20:32])") as $inc_uuid
| ($bytes | map(tostring) | join(",")) as $inc_csv
| "\($pk_hex)\($nm_hex)\t\($inc_uuid)\t\($inc_csv)"
'

JQ_SAFE_TO_PRUNE='
.pointer == null
and (.pendingFork // false) == false
and (.pendingOpen // false) == false
and (.incarnations | type == "array" and length > 0)
and (
  [ .incarnations[] | select(
      ((.id // .volumeIncarnation // .incarnation // "")
        | if type == "string" then ascii_downcase | gsub("-"; "")
          elif type == "array" then map(tostring) | join(",")
          else "" end) as $cand
      | ($cand == ($inc | ascii_downcase | gsub("-"; "")) or $cand == $inc_csv)
    )
  ] as $matched
  | ($matched | length) > 0
  and (
    $matched | all(
      (.storedColdPosition // null) == null
      and (
        [ .. | objects | to_entries[] | select(
            .key == "volume_seq"
            or .key == "volumeSeq"
            or .key == "knownCommittedVolumeSeq"
            or .key == "known_committed_volume_seq"
            or .key == "client_epoch"
            or .key == "clientEpoch"
          ) | .value
        ] | all(. == 0 or . == null)
      )
    )
  )
)
'

check_ready() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS --max-time 2 "$RIVET_READY_URL" >/dev/null 2>&1 && return 0
  fi
  if command -v wget >/dev/null 2>&1; then
    wget -q -T 2 -O /dev/null "$RIVET_READY_URL" >/dev/null 2>&1 && return 0
  fi
  return 1
}

try_prune_empty_stub() {
  line="$1"
  case "$line" in
    *'message="volume is blocking storage startup readiness"'*'hot_blocker=target_absent'*'committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }"'*'stored_cold=None'*'applied=None'*) ;;
    *) return 0 ;;
  esac
  if printf '%s\n' "$line" | grep -qE 'volume_seq: [1-9]|client_epoch: [1-9]'; then
    return 0
  fi
  parsed=$(printf '%s\n' "$line" | jq -R -r "$JQ_EXTRACT" 2>/dev/null) || return 0
  [ -n "$parsed" ] || return 0
  vol_addr=$(printf '%s' "$parsed" | cut -f1)
  inc_uuid=$(printf '%s' "$parsed" | cut -f2)
  inc_csv=$(printf '%s' "$parsed" | cut -f3)
  [ -n "$vol_addr" ] && [ -n "$inc_uuid" ] || return 0
  entry="${'$'}{vol_addr}|${'$'}{inc_uuid}"
  if grep -Fqx "$entry" "$SEEN_FILE" 2>/dev/null; then
    return 0
  fi
  printf '%s\n' "$entry" >> "$SEEN_FILE"
  inspect_raw=$("$RIVET_ENGINE_BIN" storage volume inspect "$vol_addr" 2>/dev/null) || return 0
  inspect_json=$(printf '%s\n' "$inspect_raw" | sed -n '/^{/,$p')
  [ -n "$inspect_json" ] || return 0
  if printf '%s\n' "$inspect_json" | jq -e --arg inc "$inc_uuid" --arg inc_csv "$inc_csv" "$JQ_SAFE_TO_PRUNE" >/dev/null 2>&1; then
    printf 'level=warn component=rivet-startup-orphan-guard message="pruning verified empty volume_seq=0 stub" volume_key=%s incarnation=%s\n' "$vol_addr" "$inc_uuid"
    "$RIVET_ENGINE_BIN" storage volume delete "$vol_addr" "$inc_uuid" >/dev/null 2>&1 || true
  fi
}

"$RIVET_ENGINE_BIN" "$@" >"$PIPE" 2>&1 &
ENGINE_PID=$!

(
  last_ready_check=0
  while IFS= read -r line; do
    printf '%s\n' "$line"
    case "$line" in
      *'message="volume is blocking storage startup readiness"'*)
        try_prune_empty_stub "$line" || true
        ;;
    esac
    now=$(date +%s 2>/dev/null || echo 0)
    if [ $((now - last_ready_check)) -ge 10 ]; then
      last_ready_check="$now"
      if check_ready; then
        exec cat
      fi
    fi
  done
) <"$PIPE" &
WATCH_PID=$!

trap 'kill -TERM "$ENGINE_PID" 2>/dev/null || true' TERM
trap 'kill -INT "$ENGINE_PID" 2>/dev/null || true' INT

STATUS=0
while true; do
  if wait "$ENGINE_PID"; then
    STATUS=0
  else
    STATUS=$?
  fi
  if ! kill -0 "$ENGINE_PID" 2>/dev/null; then
    break
  fi
done

wait "$WATCH_PID" 2>/dev/null || true
rm -f "$PIPE" "$SEEN_FILE"
exit "$STATUS"`;

export const RIVET_API_PORT = 6420;
export const RIVET_PEER_PORT = 6421;
/** Per-instance block-storage volume holding `storage.log_directory` (Rivet's self-host guide names it `log`). */
export const RIVET_LOG_VOLUME_NAME = 'log';
export const RIVET_LOG_DIRECTORY = '/var/lib/rivet';
/** Default `RIVET__STORAGE__LOG_DIRECTORY` subdirectory when using file-system object storage so logs do not collide with the PVC root or `/var/lib/rivet/objects`. */
export const RIVET_FILE_SYSTEM_LOG_DIRECTORY = '/var/lib/rivet/fs';
const ZONE_LABEL = 'topology.kubernetes.io/zone';
const HOSTNAME_LABEL = 'kubernetes.io/hostname';
/** Prevent voluntary Karpenter consolidation/drift/expiry drains on stateful engine pods by default. */
const RIVET_DEFAULT_POD_ANNOTATIONS: Readonly<Record<string, string>> = {
  'karpenter.sh/do-not-disrupt': 'true',
};
export const RIVET_DEFAULT_ACTORS_POOL = 'actors';
export const RIVET_DEFAULT_EVENTS_POOL = 'events';
export const RIVET_DEFAULT_WORKFLOW_POOL = 'workflows';
export const RIVET_DEFAULT_SCHEDULES_POOL = 'schedules';
export const RIVET_DEFAULT_WORKBENCH_POOL = 'pi-workbench';

const DNS_LABEL = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const S3_BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u;
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/u;
const S3_REGION = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const S3_PREFIX = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9._-])?$/u;
const FORBIDDEN_CREDENTIAL_KEY = /^(?:accesskeyid|secretaccesskey|sessiontoken|access_key_id|secret_access_key|session_token|aws_access_key_id|aws_secret_access_key|credentials)$/iu;
const AWS_STATIC_KEY_VALUE = /(?:AKIA|ASIA)[A-Z0-9]{16}/u;

export interface RivetControlPlaneFileSystemObjectStorage {
  readonly kind: 'file-system';
  /** Local object-storage path inside the engine PVC. Defaults to `/var/lib/rivet/objects`. */
  readonly path?: string;
}

export interface RivetControlPlaneS3ObjectStorage {
  readonly kind: 's3';
  /** Existing S3 or S3-compatible bucket name (must use workload identity; static AWS keys are forbidden). */
  readonly bucket: string;
  /** Cloud region (for example `us-east-1`) or S3-compatible provider region. */
  readonly region: string;
  /** Optional key prefix inside the bucket (no leading/trailing `/` or `..`). */
  readonly prefix?: string;
  /** Optional custom S3-compatible endpoint URL (`https://...` or `http://...`, never embedding credentials). */
  readonly endpoint?: string;
}

export type RivetControlPlaneObjectStorage =
  | RivetControlPlaneFileSystemObjectStorage
  | RivetControlPlaneS3ObjectStorage;

export interface RivetControlPlaneNamespacePools {
  /** Rivet engine namespace (for example `default` or a tenant namespace). */
  readonly namespace: string;
  /** Worker pools to configure with `drain_on_version_upgrade: true` in this namespace. */
  readonly pools: readonly string[];
}

export interface RivetControlPlaneToleration {
  readonly key: string;
  readonly operator: 'Equal' | 'Exists';
  readonly value?: string;
  readonly effect: 'NoSchedule' | 'PreferNoSchedule' | 'NoExecute';
}

export interface RivetControlPlaneResourcesSpec {
  readonly requests?: Readonly<Record<string, string>>;
  readonly limits?: Readonly<Record<string, string>>;
}

export interface RivetControlPlaneOptions {
  /** Workload and ClusterIP API Service name. */
  readonly name: string;
  /** Kubernetes namespace hosting the control plane. */
  readonly namespace: string;
  /** Pinned Rivet engine container image. Defaults to {@link RIVET_DEFAULT_ENGINE_IMAGE}. */
  readonly image?: string;
  /** Pinned curl container image for the namespace/pool configuration Job. */
  readonly curlImage?: string;
  /** StatefulSet replica count (1 for single-node staging, 3+ for HA). Defaults to 1. */
  readonly replicas?: number;
  /** Persistent volume size per engine replica (for example `50Gi`). Defaults to `50Gi`. */
  readonly diskSize?: string;
  /** Kubernetes StorageClass name for the engine data PVC. Omit to use cluster default. */
  readonly storageClassName?: string;
  /** Graceful shutdown period in seconds. Defaults to {@link RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS}. */
  readonly terminationGracePeriodSeconds?: number;
  /**
   * Optional override for `RIVET__STORAGE__LOG_DIRECTORY` inside the mounted
   * PVC (`RIVET_LOG_DIRECTORY`, `/var/lib/rivet`). Defaults to
   * `/var/lib/rivet/fs` for file-system object storage and `/var/lib/rivet`
   * for S3 object storage.
   */
  readonly logDirectory?: string;
  /**
   * Storage partition count to auto-provision on startup. Defaults to `1` when
   * `replicas === 1` so single-replica engines initialize tablets without
   * blocking on peer workers.
   */
  readonly autoProvisionPartitions?: number | false;
  /**
   * Partition filesystem flushes one partition maintainer lets stage at once
   * (`RIVET__STORAGE__STORE_MAX_FLUSH_STAGING`, Rivet default `1`). Must be a
   * positive integer; defaults to `4` so concurrent flushes do not stall on a
   * single staging slot.
   */
  readonly storeMaxFlushStaging?: number;
  /**
   * Partition filesystem flushes one partition maintainer keeps in flight at
   * once, staging or uploading (`RIVET__STORAGE__STORE_MAX_FLUSH_UPLOADS`,
   * Rivet default `2`). Must be an integer `>= storeMaxFlushStaging`; defaults
   * to `Math.max(4, storeMaxFlushStaging)`.
   */
  readonly storeMaxFlushUploads?: number;
  /**
   * Whether Rivet's multi-worker tablet balancer is enabled. Defaults to
   * `false` when `replicas === 1` (preventing single-worker placement deadlock)
   * and `true` when `replicas > 1`, so the coordinator places, splits and
   * replaces partitions across the zoned workers.
   */
  readonly storageBalancingEnabled?: boolean;
  /** Explicit log-shard disk budget in bytes, for file-system object storage; defaults to a bounded share of {@link diskSize}. */
  readonly logShardMaxDiskBytes?: number;
  /** Explicit cold-store disk cache budget in bytes (`0` explicitly disables the disk cache; omitted uses storage-mode default auto-sizing). */
  readonly coldStoreDiskCacheBytes?: number;
  /** Optional `RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS` interval in milliseconds (positive integer; omitted keeps `'30000'`). */
  readonly memtableFlushThrottleMs?: number;
  /** Optional `RIVET__STORAGE__MAX_BACKGROUND_COLD_READS` concurrency (positive integer; omitted keeps `'16'`). */
  readonly maxBackgroundColdReads?: number;
  /** Optional `RIVET__STORAGE__MAX_COLD_READS` client cold-store concurrency per partition maintainer (`u32`, `>= 1`; omitted leaves Rivet's built-in default `64` untouched). */
  readonly maxColdReads?: number;
  /** Optional `RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES` budget in bytes (positive integer; omitted preserves memory-scaled defaults). */
  readonly blockCacheBytes?: number;
  /** Optional `RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES` budget in bytes (positive integer; omitted preserves memory-scaled defaults). */
  readonly metaCacheBytes?: number;
  /** Kubernetes Secret holding the engine admin token. Defaults to `${name}-token`. */
  readonly tokenSecretName?: string;
  /** Key within {@link tokenSecretName} holding the admin token. Defaults to `token`. */
  readonly tokenSecretKey?: string;
  /**
   * Primary object-storage backend for Rivet actor state. Defaults to
   * `{ kind: 'file-system', path: '/var/lib/rivet/objects' }` for single-node
   * local/staging simplicity; set `{ kind: 's3', bucket, region, prefix? }`
   * with workload identity (EKS Pod Identity / IRSA) for durable S3 storage.
   */
  readonly objectStorage?: RivetControlPlaneObjectStorage;
  /**
   * Kubernetes ServiceAccount bound to engine pods (for EKS Pod Identity or
   * IRSA). Automatically defaults to {@link name} when `objectStorage.kind === 's3'`.
   */
  readonly serviceAccountName?: string;
  /**
   * Optional annotations added to the created ServiceAccount (for example
   * `eks.amazonaws.com/role-arn` when authenticating via IRSA).
   */
  readonly serviceAccountAnnotations?: Readonly<Record<string, string>>;
  /**
   * Whether to create the engine ServiceAccount resource (defaults to `true`).
   * The engine defaults to a dedicated ServiceAccount named `options.name`
   * across both `s3` and `file-system` object storage modes. Passing `false`
   * requires an explicit `serviceAccountName` (pass `'default'` to use the
   * namespace default ServiceAccount).
   */
  readonly createServiceAccount?: boolean;
  /** Rivet namespaces and worker pools to ensure and configure after engine readiness. */
  readonly namespacePools: readonly RivetControlPlaneNamespacePools[];
  readonly tolerations?: readonly RivetControlPlaneToleration[];
  readonly nodeSelector?: Readonly<Record<string, string | null>>;
  /**
   * Optional soft node-label preferences (`preferredDuringSchedulingIgnoredDuringExecution`,
   * weight 100) for keys that are not already hard-pinned in `nodeSelector`.
   */
  readonly preferredNodeSelector?: Readonly<Record<string, string>>;
  /**
   * Optional soft availability zone preference (`preferredDuringSchedulingIgnoredDuringExecution`)
   * applied when `nodeSelector['topology.kubernetes.io/zone']` is not already hard-pinned.
   */
  readonly preferredAvailabilityZone?: string;
  /**
   * When true, adds a preferred podAntiAffinity away from CloudNativePG primary pods so
   * single-vCPU database nodes are not CPU-starved by co-scheduled Rivet traffic.
   */
  readonly avoidPostgresPrimary?: boolean;
  /**
   * Optional Kubernetes topology key for required pod anti-affinity across replicas
   * when `replicas > 1` (defaults to `kubernetes.io/hostname`). Use e.g.
   * `karpenter.sh/nodepool` to spread replicas strictly one-per-NodePool.
   */
  readonly spreadTopologyKey?: string;
  /** Skip projecting `RIVET__STORAGE__ZONE` from pod labels for single-node clusters without zone labels. */
  readonly omitZoneEnv?: boolean;
  /** Optional Kubernetes PriorityClass name for engine pods so volume-pinned pods preempt stateless pods. */
  readonly priorityClassName?: string;
  /**
   * Optional pod template annotations merged over the defaults (`karpenter.sh/do-not-disrupt: "true"`).
   * Pass `{ 'karpenter.sh/do-not-disrupt': 'false' }` to opt out of Karpenter disruption protection.
   */
  readonly podAnnotations?: Readonly<Record<string, string>>;
  readonly resources?: RivetControlPlaneResourcesSpec;
  /** Optional explicit container env overrides merged by name over computed engine defaults (last-write-wins, zero duplicate names). */
  readonly extraEnv?: readonly { readonly name: string; readonly value: string }[];
  /** Optional prerequisite resources (for example an ExternalSecret) that must be ready before engine pods start. */
  readonly dependsOn?: readonly unknown[];
}

const configureRivetScript = [
  'set -eu',
  'try=0',
  'until curl -fsS -o /dev/null "$RIVET_ENDPOINT/health"; do',
  '  try=$((try + 1))',
  '  if [ "$try" -ge 30 ]; then echo "rivet engine not healthy after $try tries" >&2; exit 1; fi',
  '  sleep $((try < 10 ? try : 10))',
  'done',
  'try=0',
  'until curl -fsS -o /dev/null -H "authorization: Bearer $RIVET_TOKEN" "$RIVET_ENDPOINT/namespaces"; do',
  '  try=$((try + 1))',
  '  if [ "$try" -ge 30 ]; then echo "rivet engine storage not ready after $try tries" >&2; exit 1; fi',
  '  sleep $((try < 10 ? try : 10))',
  'done',
  'for ns in $RIVET_NAMESPACES; do',
  '  try=0',
  '  while true; do',
  '    code=$(curl -sS -o /tmp/rivet-ns.out -w "%{http_code}" -X POST -H "authorization: Bearer $RIVET_TOKEN" -H "content-type: application/json" --data "{\\"name\\":\\"$ns\\"}" "$RIVET_ENDPOINT/namespaces" || echo "000")',
  '    if [ "$code" = "200" ] || [ "$code" = "201" ] || [ "$code" = "409" ]; then break; fi',
  '    if curl -fsS -H "authorization: Bearer $RIVET_TOKEN" "$RIVET_ENDPOINT/namespaces?name=$ns" | grep -Fq "\\"name\\":\\"$ns\\""; then break; fi',
  '    try=$((try + 1))',
  '    if [ "$try" -ge 30 ]; then echo "rivet namespace $ns was not created after $try tries (HTTP $code)" >&2; exit 1; fi',
  '    sleep $((try < 10 ? try : 10))',
  '  done',
  'done',
  'for entry in $RIVET_NAMESPACE_POOLS; do',
  '  ns=${entry%%:*}',
  '  pool=${entry#*:}',
  '  try=0',
  '  until curl -fsS -o /dev/null -X PUT -H "authorization: Bearer $RIVET_TOKEN" -H "content-type: application/json" --data \'{"drain_on_version_upgrade":true}\' "$RIVET_ENDPOINT/pools/$pool?namespace=$ns"; do',
  '    try=$((try + 1))',
  '    if [ "$try" -ge 30 ]; then echo "rivet pool $ns/$pool was not configured after $try tries" >&2; exit 1; fi',
  '    sleep $((try < 10 ? try : 10))',
  '  done',
  '  echo "rivet pool $ns/$pool configured after $((try + 1)) tries"',
  'done',
].join('\n');

/**
 * Deterministic 8-hex-character digest for Kubernetes Job immutability naming.
 * Kept dependency-free so this module has zero Node or framework coupling.
 */
function shortDeterministicHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function assertDnsLabel(value: string, field: string): string {
  if (!DNS_LABEL.test(value) || value.length > 63) {
    throw new Error(`Rivet control plane ${field} ${JSON.stringify(value)} must be a lowercase DNS label.`);
  }
  return value;
}

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const TIB = 1024 * GIB;
const RIVET_DEFAULT_COLD_STORE_META_CACHE_BYTES = 64 * MIB;
const RIVET_RAMP_START_MEMORY_BYTES = 2 * GIB;
const RIVET_RAMP_BASE_BLOCK_CACHE_BYTES = 256 * MIB;
const RIVET_RAMP_BASE_META_CACHE_BYTES = 32 * MIB;
const RIVET_MAX_COLD_STORE_BLOCK_CACHE_BYTES = 1536 * MIB;
const RIVET_MAX_COLD_STORE_META_CACHE_BYTES = 128 * MIB;
const RIVET_DEFAULT_MAX_WORKER_OPEN_VOLUME_BYTES = 512 * MIB;
const RIVET_MIN_MAX_WORKER_OPEN_VOLUME_BYTES = 16 * MIB;
const RIVET_MAX_MAX_WORKER_OPEN_VOLUME_BYTES = 2 * GIB;
const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const RESERVED_ENGINE_ENV_NAMES = new Set([
  'POD_IP',
  'RIVET__AUTH__ADMIN_TOKEN',
  'RIVET__STORAGE__ZONE',
  'RIVET__API_PEER__ADVERTISE_ADDRESS',
]);

const kubernetesQuantityUnitBytes: Record<string, number> = {
  Ki: 1024, Mi: MIB, Gi: GIB, Ti: TIB, Pi: TIB * 1024, Ei: TIB * 1024 * 1024,
  k: 1_000, K: 1_000, M: 1_000_000, G: 1_000_000_000, T: 1_000_000_000_000,
  P: 1_000_000_000_000_000, E: 1_000_000_000_000_000_000,
};

function parseKubernetesQuantityBytes(quantity: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?|\.\d+)(Ki|Mi|Gi|Ti|Pi|Ei|k|K|M|G|T|P|E)?$/u.exec(quantity.trim());
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  const multiplier = unit === undefined ? 1 : kubernetesQuantityUnitBytes[unit];
  if (multiplier === undefined) return undefined;
  const bytes = Math.floor(amount * multiplier);
  if (!Number.isFinite(bytes) || bytes <= 0) return undefined;
  return bytes;
}

function parseKubernetesCpuCores(quantity: string): number | undefined {
  const trimmed = quantity.trim();
  const milliMatch = /^(\d+(?:\.\d+)?)m$/u.exec(trimmed);
  if (milliMatch) {
    const value = Number(milliMatch[1]) / 1000;
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function rivetMaxConcurrentCompactions(cpuLimit: string | undefined): number {
  const cores = cpuLimit === undefined ? undefined : parseKubernetesCpuCores(cpuLimit);
  if (cores !== undefined && cores < 2) return 2;
  return 4;
}

function rivetMaxWorkerOpenVolumeBytes(memoryLimit: string | undefined): number {
  const limitBytes = memoryLimit === undefined ? undefined : parseKubernetesQuantityBytes(memoryLimit);
  if (limitBytes === undefined) return RIVET_DEFAULT_MAX_WORKER_OPEN_VOLUME_BYTES;
  return Math.min(
    RIVET_MAX_MAX_WORKER_OPEN_VOLUME_BYTES,
    Math.max(RIVET_MIN_MAX_WORKER_OPEN_VOLUME_BYTES, Math.floor(limitBytes / 8)),
  );
}

function rivetScaledColdStoreCacheBudgets(memoryLimit: string | undefined): {
  readonly blockCacheBytes: number;
  readonly metaCacheBytes: number;
} {
  const limitBytes = memoryLimit === undefined ? undefined : parseKubernetesQuantityBytes(memoryLimit);
  if (limitBytes === undefined) {
    return {
      blockCacheBytes: RIVET_DEFAULT_S3_COLD_STORE_BLOCK_CACHE_BYTES,
      metaCacheBytes: RIVET_DEFAULT_COLD_STORE_META_CACHE_BYTES,
    };
  }
  if (limitBytes <= RIVET_RAMP_START_MEMORY_BYTES) {
    return {
      blockCacheBytes: Math.max(1, Math.floor(limitBytes / 8)),
      metaCacheBytes: Math.max(1, Math.floor(limitBytes / 64)),
    };
  }
  const extraBytes = limitBytes - RIVET_RAMP_START_MEMORY_BYTES;
  return {
    blockCacheBytes: Math.min(
      RIVET_MAX_COLD_STORE_BLOCK_CACHE_BYTES,
      RIVET_RAMP_BASE_BLOCK_CACHE_BYTES + Math.floor((extraBytes * 5) / 8),
    ),
    metaCacheBytes: Math.min(
      RIVET_MAX_COLD_STORE_META_CACHE_BYTES,
      RIVET_RAMP_BASE_META_CACHE_BYTES + Math.floor((extraBytes * 3) / 64),
    ),
  };
}

function validateExtraEnv(
  extraEnv: readonly { readonly name: string; readonly value: string }[] | undefined,
): readonly { readonly name: string; readonly value: string }[] {
  if (!extraEnv || extraEnv.length === 0) return [];
  const seen = new Set<string>();
  return extraEnv.map((entry) => {
    if (!ENV_VAR_NAME.test(entry.name)) {
      throw new Error(`Rivet control plane extraEnv name ${JSON.stringify(entry.name)} is not a valid environment variable name.`);
    }
    if (RESERVED_ENGINE_ENV_NAMES.has(entry.name)) {
      throw new Error(`Rivet control plane extraEnv cannot override reserved environment variable ${JSON.stringify(entry.name)}.`);
    }
    if (seen.has(entry.name)) {
      throw new Error(`Rivet control plane extraEnv contains duplicate entry ${JSON.stringify(entry.name)}.`);
    }
    seen.add(entry.name);
    return { name: entry.name, value: entry.value };
  });
}

function mergeEngineEnv<T extends { readonly name: string; readonly valueFrom?: unknown }>(
  defaults: readonly T[],
  overrides: readonly { readonly name: string; readonly value: string }[],
): readonly (T | { readonly name: string; readonly value: string })[] {
  if (overrides.length === 0) return defaults;
  const byName = new Map(overrides.map((entry) => [entry.name, entry]));
  const merged: Array<T | { readonly name: string; readonly value: string }> = defaults.map((entry) => {
    const override = byName.get(entry.name);
    if (!override) return entry;
    if (entry.valueFrom !== undefined) {
      throw new Error(`Rivet control plane extraEnv cannot override valueFrom-backed environment variable ${JSON.stringify(entry.name)}.`);
    }
    byName.delete(entry.name);
    return override;
  });
  for (const remaining of byName.values()) merged.push(remaining);
  return merged;
}

/**
 * Derives a bounded SlateDB cold-store local disk cache budget for S3-backed
 * replicas from the PVC size while preserving Rivet 3.1.3's `>= 4 GiB` disk
 * reserve plus at least `2 GiB` usable log-shard headroom (`max(6 GiB, 40%)`),
 * clamped to `4 GiB` so Linux page cache from the local disk cache does not
 * push engine working-set memory toward node limits. Returns `undefined` on
 * `<= 6Gi` or unparseable PVCs so the caller omits the env var and lets Rivet
 * auto-size safely.
 */
export function rivetS3ColdStoreDiskCacheBytes(diskSize: string): number | undefined {
  const bytes = parseKubernetesQuantityBytes(diskSize);
  if (bytes === undefined) return undefined;
  const availableForCache = bytes - Math.max(6 * GIB, Math.floor(bytes * 0.4));
  if (availableForCache < 256 * MIB) return undefined;
  return Math.min(RIVET_DEFAULT_S3_COLD_STORE_DISK_CACHE_MAX_BYTES, Math.floor(availableForCache));
}

/**
 * Derives bounded per-replica log-shard and cold-store cache byte budgets from
 * a Kubernetes storage quantity (e.g. `5Gi`, `10Gi`), leaving ~85% of the PVC
 * available for file-system object storage and WAL data.
 */
export function rivetStorageDiskBudgets(diskSize: string): {
  readonly logShardMaxDiskBytes: number;
  readonly logShardMaxRetainedPayloadBytes: number;
  readonly coldStoreDiskCacheBytes: number;
} {
  const match = /^(\d+)(Mi|Gi|Ti)$/u.exec(diskSize.trim());
  if (!match) {
    return {
      logShardMaxDiskBytes: RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES,
      logShardMaxRetainedPayloadBytes: RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
      coldStoreDiskCacheBytes: RIVET_DEFAULT_COLD_STORE_DISK_CACHE_BYTES,
    };
  }
  const amount = Number(match[1]);
  const unit = match[2];
  const bytes = amount * (unit === 'Ti' ? TIB : unit === 'Gi' ? GIB : MIB);
  const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.floor(value)));
  const logShardMaxDiskBytes = clamp(bytes * 0.1, 256 * MIB, 4 * GIB);
  return {
    logShardMaxDiskBytes,
    logShardMaxRetainedPayloadBytes: clamp(logShardMaxDiskBytes * 0.25, 64 * MIB, 512 * MIB),
    coldStoreDiskCacheBytes: clamp(bytes * 0.05, 128 * MIB, 2 * GIB),
  };
}

function resolveObjectStorageEnv(
  storage: RivetControlPlaneObjectStorage | undefined,
): readonly { readonly name: string; readonly value: string }[] {
  if (storage === undefined) {
    return [{ name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH', value: '/var/lib/rivet/objects' }];
  }
  for (const key of Object.keys(storage)) {
    if (FORBIDDEN_CREDENTIAL_KEY.test(key)) {
      throw new Error(
        `Rivet object storage forbids static credential field ${JSON.stringify(key)}; authenticate via EKS Pod Identity or IRSA.`,
      );
    }
  }
  if (storage.kind === 'file-system') {
    const path = storage.path ?? '/var/lib/rivet/objects';
    if (!path.startsWith('/') || path.includes('..') || /[\s\0]/u.test(path)) {
      throw new Error(`Rivet file-system object storage path ${JSON.stringify(path)} must be an absolute path without traversal.`);
    }
    return [{ name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH', value: path }];
  }
  if (storage.kind !== 's3') {
    const unsupported: never = storage;
    throw new Error(`Rivet object storage configuration ${JSON.stringify(unsupported)} is not supported.`);
  }
  if (!S3_BUCKET_NAME.test(storage.bucket) || storage.bucket.includes('..') || IPV4_LITERAL.test(storage.bucket)) {
    throw new Error(`Rivet S3 object storage bucket ${JSON.stringify(storage.bucket)} must be a valid S3 bucket name.`);
  }
  if (!S3_REGION.test(storage.region)) {
    throw new Error(`Rivet S3 object storage region ${JSON.stringify(storage.region)} must be a valid region identifier.`);
  }
  const env: { readonly name: string; readonly value: string }[] = [
    { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET', value: storage.bucket },
    { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION', value: storage.region },
  ];
  if (storage.prefix !== undefined) {
    if (!S3_PREFIX.test(storage.prefix) || storage.prefix.includes('..') || storage.prefix.includes('//')) {
      throw new Error(
        `Rivet S3 object storage prefix ${JSON.stringify(storage.prefix)} must be a relative key prefix without leading/trailing slashes or traversal.`,
      );
    }
    env.push({ name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX', value: storage.prefix });
  }
  if (storage.endpoint !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(storage.endpoint);
    } catch {
      throw new Error(`Rivet S3 object storage endpoint ${JSON.stringify(storage.endpoint)} must be a valid http(s) URL.`);
    }
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username !== '' || parsed.password !== '') {
      throw new Error(
        `Rivet S3 object storage endpoint ${JSON.stringify(storage.endpoint)} must use http(s) without embedded credentials.`,
      );
    }
    env.push({ name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__ENDPOINT', value: storage.endpoint });
  }
  return env;
}

function validateAnnotations(
  annotations: Readonly<Record<string, string>> | undefined,
  subject: string,
): Record<string, string> | undefined {
  if (!annotations || Object.keys(annotations).length === 0) return undefined;
  const validated: Record<string, string> = {};
  for (const [key, value] of Object.entries(annotations)) {
    if (key.trim() === '' || typeof value !== 'string' || value.trim() === '') {
      throw new Error(`Rivet ${subject} annotation ${JSON.stringify(key)} must have a non-empty key and value.`);
    }
    if (FORBIDDEN_CREDENTIAL_KEY.test(key) || AWS_STATIC_KEY_VALUE.test(value)) {
      throw new Error(
        `Rivet ${subject} annotation ${JSON.stringify(key)} must not contain static AWS credentials; use workload identity.`,
      );
    }
    validated[key] = value;
  }
  return validated;
}

function validateServiceAccountAnnotations(
  annotations: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
  return validateAnnotations(annotations, 'ServiceAccount');
}

export interface RivetControlPlaneResourceHandles {
  readonly serviceAccount?: unknown;
  readonly api: unknown;
  readonly peers: unknown;
  readonly peerIsolation: unknown;
  readonly disruptionBudget?: unknown;
  readonly engines: unknown;
  readonly configure: unknown;
  readonly nodeEndpoint: string;
}

/**
 * Direct-mode composable TypeKro factory for a self-hosted Rivet engine control
 * plane, following Rivet's Kubernetes self-host guide: ClusterIP API Service
 * (`:6420`), headless peer Service (`:6421`) with a NetworkPolicy that admits
 * peer traffic only from engine pods, a StatefulSet whose instances each own a
 * `log` block-storage volume (`storage.log_directory`) and advertise their zone
 * (`storage.zone`), S3 workload-identity object storage (required above one
 * replica; file-system storage is single-instance only), graceful shutdown
 * (`terminationGracePeriodSeconds: 660` by default), and, above one replica,
 * one instance per machine spread evenly across zones with a one-at-a-time
 * disruption budget. Plus a dedicated engine ServiceAccount (named `options.name`
 * by default across both `s3` and `file-system` object storage modes) and an
 * idempotent namespace/pool configuration Job.
 */
export function createRivetControlPlaneResources(options: RivetControlPlaneOptions): RivetControlPlaneResourceHandles {
  const name = assertDnsLabel(options.name, 'name');
  const namespace = assertDnsLabel(options.namespace, 'namespace');
  if (name.length > 32) {
    throw new Error(`Rivet control plane name ${JSON.stringify(name)} must be at most 32 characters.`);
  }
  const replicas = options.replicas ?? 1;
  if (!Number.isInteger(replicas) || replicas < 1) {
    throw new Error(`Rivet control plane replicas must be a positive integer (received ${String(replicas)}).`);
  }
  const terminationGracePeriodSeconds =
    options.terminationGracePeriodSeconds ?? RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS;
  if (!Number.isInteger(terminationGracePeriodSeconds) || terminationGracePeriodSeconds < 30) {
    throw new Error(
      `Rivet control plane terminationGracePeriodSeconds must be an integer >= 30 (received ${String(terminationGracePeriodSeconds)}).`,
    );
  }
  if (options.namespacePools.length === 0) {
    throw new Error('Rivet control plane requires at least one namespacePools entry.');
  }

  const normalizedPairs: string[] = [];
  const customNamespaces = new Set<string>();
  const seenPairs = new Set<string>();
  for (const entry of options.namespacePools) {
    const ns = assertDnsLabel(entry.namespace, 'Rivet namespace');
    if (entry.pools.length === 0) {
      throw new Error(`Rivet namespace ${ns} must declare at least one pool.`);
    }
    if (ns !== 'default') customNamespaces.add(ns);
    for (const rawPool of entry.pools) {
      const pool = assertDnsLabel(rawPool, 'Rivet pool');
      const pair = `${ns}:${pool}`;
      if (!seenPairs.has(pair)) {
        seenPairs.add(pair);
        normalizedPairs.push(pair);
      }
    }
  }
  normalizedPairs.sort();
  const sortedCustomNamespaces = [...customNamespaces].sort();

  const image = options.image ?? RIVET_DEFAULT_ENGINE_IMAGE;
  const curlImage = options.curlImage ?? RIVET_DEFAULT_CURL_IMAGE;
  const diskSize = options.diskSize ?? '50Gi';
  const diskBudgets = rivetStorageDiskBudgets(diskSize);
  const autoProvisionPartitions = options.autoProvisionPartitions === false
    ? undefined
    : (options.autoProvisionPartitions ?? (replicas === 1 ? 1 : undefined));
  const storeMaxFlushStaging = options.storeMaxFlushStaging ?? 4;
  const storeMaxFlushUploads = options.storeMaxFlushUploads ?? Math.max(4, storeMaxFlushStaging);
  if (!Number.isInteger(storeMaxFlushStaging) || storeMaxFlushStaging < 1) {
    throw new Error(`Rivet control plane storeMaxFlushStaging must be a positive integer (received ${String(storeMaxFlushStaging)}).`);
  }
  if (!Number.isInteger(storeMaxFlushUploads) || storeMaxFlushUploads < storeMaxFlushStaging) {
    throw new Error(
      `Rivet control plane storeMaxFlushUploads (${String(storeMaxFlushUploads)}) must be an integer >= storeMaxFlushStaging (${String(storeMaxFlushStaging)}).`,
    );
  }
  // One worker has nowhere to place replicas; several balance partitions across zones.
  const storageBalancingEnabled = options.storageBalancingEnabled ?? replicas > 1;
  // File-system object storage lives on the instance's own disk, so the disk budgets leave it room
  // and logs live in a dedicated subdirectory rather than colliding with the PVC root or objects dir.
  const sharedDisk = options.objectStorage?.kind !== 's3';
  const effectiveLogDirectory = options.logDirectory ?? (sharedDisk ? RIVET_FILE_SYSTEM_LOG_DIRECTORY : RIVET_LOG_DIRECTORY);
  if (
    (effectiveLogDirectory !== RIVET_LOG_DIRECTORY && !effectiveLogDirectory.startsWith(`${RIVET_LOG_DIRECTORY}/`))
    || effectiveLogDirectory.includes('..')
    || /[\s\0]/u.test(effectiveLogDirectory)
  ) {
    throw new Error(`Rivet control plane logDirectory ${JSON.stringify(effectiveLogDirectory)} must be ${RIVET_LOG_DIRECTORY} or a subdirectory inside it without traversal.`);
  }
  const logShardMaxDiskBytes = options.logShardMaxDiskBytes ?? diskBudgets.logShardMaxDiskBytes;
  const logShardMaxRetainedPayloadBytes = diskBudgets.logShardMaxRetainedPayloadBytes;
  // Explicitly set disk_cache_bytes=0 for file-system object storage so Rivet's
  // disk_budget disables SlateDB CachedObjectStore completely (`!= Some(0)`).
  // Leaving it unset causes Rivet to auto-size a cache from free PVC space and
  // double-cache objects already living on the same local volume.
  const coldStoreDiskCacheBytes = options.coldStoreDiskCacheBytes
    ?? (sharedDisk ? 0 : rivetS3ColdStoreDiskCacheBytes(diskSize));
  if (autoProvisionPartitions !== undefined && (!Number.isInteger(autoProvisionPartitions) || autoProvisionPartitions < 1)) {
    throw new Error(`Rivet control plane autoProvisionPartitions must be false or a positive integer (received ${String(options.autoProvisionPartitions)}).`);
  }
  if (!Number.isInteger(logShardMaxDiskBytes) || logShardMaxDiskBytes < 1) {
    throw new Error(`Rivet control plane logShardMaxDiskBytes must be a positive integer (received ${String(logShardMaxDiskBytes)}).`);
  }
  if (coldStoreDiskCacheBytes !== undefined && (!Number.isInteger(coldStoreDiskCacheBytes) || coldStoreDiskCacheBytes < 0)) {
    throw new Error(`Rivet control plane coldStoreDiskCacheBytes must be a non-negative integer (0 disables the disk cache; received ${String(coldStoreDiskCacheBytes)}).`);
  }
  const memtableFlushThrottleMs = options.memtableFlushThrottleMs;
  if (memtableFlushThrottleMs !== undefined && (!Number.isInteger(memtableFlushThrottleMs) || memtableFlushThrottleMs < 1)) {
    throw new Error(`Rivet control plane memtableFlushThrottleMs must be a positive integer (received ${String(memtableFlushThrottleMs)}).`);
  }
  const maxBackgroundColdReads = options.maxBackgroundColdReads;
  if (maxBackgroundColdReads !== undefined && (!Number.isSafeInteger(maxBackgroundColdReads) || maxBackgroundColdReads < 1)) {
    throw new Error(`Rivet control plane maxBackgroundColdReads must be a positive integer (received ${String(maxBackgroundColdReads)}).`);
  }
  const maxColdReads = options.maxColdReads;
  if (maxColdReads !== undefined && (!Number.isSafeInteger(maxColdReads) || maxColdReads < 1 || maxColdReads > 0xffff_ffff)) {
    throw new Error(`Rivet control plane maxColdReads must be a positive u32 integer (1..4294967295; received ${String(maxColdReads)}).`);
  }
  const blockCacheBytes = options.blockCacheBytes;
  if (blockCacheBytes !== undefined && (!Number.isSafeInteger(blockCacheBytes) || blockCacheBytes < 1)) {
    throw new Error(`Rivet control plane blockCacheBytes must be a positive integer (received ${String(blockCacheBytes)}).`);
  }
  const metaCacheBytes = options.metaCacheBytes;
  if (metaCacheBytes !== undefined && (!Number.isSafeInteger(metaCacheBytes) || metaCacheBytes < 1)) {
    throw new Error(`Rivet control plane metaCacheBytes must be a positive integer (received ${String(metaCacheBytes)}).`);
  }
  const scaledCaches = rivetScaledColdStoreCacheBudgets(options.resources?.limits?.memory);
  const maxWorkerOpenVolumeBytes = rivetMaxWorkerOpenVolumeBytes(options.resources?.limits?.memory);
  const maxConcurrentCompactions = rivetMaxConcurrentCompactions(options.resources?.limits?.cpu);
  const validatedExtraEnv = validateExtraEnv(options.extraEnv);
  const applyStorageOverrides = (entries: readonly { readonly name: string; readonly value: string }[]) => {
    const overridden = entries.map((entry) => {
      if (memtableFlushThrottleMs !== undefined && entry.name === 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS') {
        return { name: entry.name, value: String(memtableFlushThrottleMs) };
      }
      if (maxBackgroundColdReads !== undefined && entry.name === 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS') {
        return { name: entry.name, value: String(maxBackgroundColdReads) };
      }
      if (maxColdReads !== undefined && entry.name === 'RIVET__STORAGE__MAX_COLD_READS') {
        return { name: entry.name, value: String(maxColdReads) };
      }
      if (entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES') {
        return { name: entry.name, value: String(blockCacheBytes ?? scaledCaches.blockCacheBytes) };
      }
      if (entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES') {
        return { name: entry.name, value: String(metaCacheBytes ?? scaledCaches.metaCacheBytes) };
      }
      if (entry.name === 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS') {
        return { name: entry.name, value: String(maxConcurrentCompactions) };
      }
      if (entry.name === 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES') {
        return { name: entry.name, value: String(maxWorkerOpenVolumeBytes) };
      }
      return entry;
    });
    if (maxColdReads !== undefined && !overridden.some((entry) => entry.name === 'RIVET__STORAGE__MAX_COLD_READS')) {
      overridden.push({ name: 'RIVET__STORAGE__MAX_COLD_READS', value: String(maxColdReads) });
    }
    return overridden;
  };
  const tokenSecretName = options.tokenSecretName ?? `${name}-token`;
  const tokenSecretKey = options.tokenSecretKey ?? 'token';
  if (replicas > 1 && options.objectStorage?.kind !== 's3') {
    // Rivet's file-system object store belongs to one process and is never shared between
    // instances; every instance of a cluster reads and writes the same bucket.
    throw new Error(
      `Rivet control plane with ${String(replicas)} replicas needs shared S3 object storage; file-system object storage is single-instance only.`,
    );
  }
  const objectStorageEnv = resolveObjectStorageEnv(options.objectStorage);
  if (options.createServiceAccount === false && options.serviceAccountName === undefined) {
    throw new Error(
      'Rivet control plane createServiceAccount: false requires an explicit serviceAccountName (pass "default" to use the namespace default ServiceAccount).',
    );
  }
  const effectiveServiceAccountName =
    options.serviceAccountName !== undefined
      ? assertDnsLabel(options.serviceAccountName, 'serviceAccountName')
      : name;
  const validatedServiceAccountAnnotations = validateServiceAccountAnnotations(options.serviceAccountAnnotations);
  const validatedPodAnnotations = validateAnnotations(options.podAnnotations, 'pod');
  const podAnnotations = { ...RIVET_DEFAULT_POD_ANNOTATIONS, ...validatedPodAnnotations };
  const peerServiceName = `${name}-peers`;
  const labels = {
    'app.kubernetes.io/name': name,
    'app.kubernetes.io/part-of': 'rivet',
  };
  const endpoint = `http://${name}.${namespace}.svc.cluster.local:${RIVET_API_PORT}`;

  const engineServiceAccount =
    effectiveServiceAccountName && options.createServiceAccount !== false
      ? serviceAccount({
          id: 'serviceAccount',
          apiVersion: 'v1',
          kind: 'ServiceAccount',
          metadata: {
            name: effectiveServiceAccountName,
            namespace,
            labels,
            ...(validatedServiceAccountAnnotations ? { annotations: validatedServiceAccountAnnotations } : {}),
          },
        })
      : undefined;

  const api = service({
    id: 'api',
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name, namespace, labels },
    spec: {
      type: 'ClusterIP',
      trafficDistribution: 'PreferClose',
      selector: labels,
      ports: [{ name: 'api', port: RIVET_API_PORT, targetPort: RIVET_API_PORT }],
    },
  });

  const peers = service({
    id: 'peers',
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name: peerServiceName, namespace, labels },
    spec: {
      clusterIP: 'None',
      publishNotReadyAddresses: true,
      selector: labels,
      ports: [{ name: 'peer', port: RIVET_PEER_PORT, targetPort: RIVET_PEER_PORT }],
    },
  });

  const preferredZone =
    options.preferredAvailabilityZone && !options.nodeSelector?.[ZONE_LABEL] ? options.preferredAvailabilityZone : undefined;
  const preferredNodeExpressions = Object.entries(options.preferredNodeSelector ?? {})
    .filter(([key]) => options.nodeSelector?.[key] == null && !(preferredZone && key === ZONE_LABEL))
    .map(([key, value]) => ({ key, operator: 'In' as const, values: [value] }));
  const preferredNodeAffinityTerms = [
    ...(preferredZone
      ? [{ weight: 100, preference: { matchExpressions: [{ key: ZONE_LABEL, operator: 'In' as const, values: [preferredZone] }] } }]
      : []),
    ...(preferredNodeExpressions.length > 0
      ? [{ weight: 100, preference: { matchExpressions: preferredNodeExpressions } }]
      : []),
  ];
  const engineAffinity =
    preferredNodeAffinityTerms.length > 0 || options.avoidPostgresPrimary || replicas > 1
      ? {
          ...(preferredNodeAffinityTerms.length > 0
            ? {
                nodeAffinity: {
                  preferredDuringSchedulingIgnoredDuringExecution: preferredNodeAffinityTerms,
                },
              }
            : {}),
          ...(options.avoidPostgresPrimary || replicas > 1
            ? {
                podAntiAffinity: {
                  // Every instance on its own machine (or declared fault domain such as NodePool).
                  ...(replicas > 1
                    ? { requiredDuringSchedulingIgnoredDuringExecution: [{ topologyKey: options.spreadTopologyKey ?? HOSTNAME_LABEL, labelSelector: { matchLabels: labels } }] }
                    : {}),
                  ...(options.avoidPostgresPrimary
                    ? {
                        preferredDuringSchedulingIgnoredDuringExecution: [
                          {
                            weight: 100,
                            podAffinityTerm: {
                              topologyKey: HOSTNAME_LABEL,
                              namespaceSelector: {},
                              labelSelector: { matchExpressions: [{ key: 'cnpg.io/instanceRole', operator: 'In', values: ['primary'] }] },
                            },
                          },
                        ],
                      }
                    : {}),
                },
              }
            : {}),
        }
      : undefined;

  const engineNodeSelector = Object.fromEntries(
    Object.entries(options.nodeSelector ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
    ),
  );
  const engines = statefulSet({
    id: 'engines',
    apiVersion: 'apps/v1',
    kind: 'StatefulSet',
    metadata: { name, namespace, labels },
    spec: {
      serviceName: peerServiceName,
      replicas,
      podManagementPolicy: 'Parallel',
      selector: { matchLabels: labels },
      template: {
        metadata: { labels, annotations: podAnnotations },
        spec: {
          ...(effectiveServiceAccountName ? { serviceAccountName: effectiveServiceAccountName } : {}),
          ...(options.priorityClassName ? { priorityClassName: options.priorityClassName } : {}),
          terminationGracePeriodSeconds,
          tolerations: options.tolerations ? [...options.tolerations] : [],
          ...(Object.keys(engineNodeSelector).length > 0
            ? { nodeSelector: engineNodeSelector }
            : {}),
          ...(engineAffinity ? { affinity: engineAffinity } : {}),
          ...(replicas > 1
            ? options.spreadTopologyKey
              ? { topologySpreadConstraints: [] }
              : {
                  // One instance per zone before a second lands in any zone: a zone outage
                  // leaves a majority of every partition's replicas. When `spreadTopologyKey`
                  // is declared explicitly, required podAntiAffinity on that key already
                  // enforces at most one replica per fault domain without deadlocking
                  // cross-NodePool migrations.
                  topologySpreadConstraints: [
                    { maxSkew: 1, topologyKey: ZONE_LABEL, whenUnsatisfiable: 'DoNotSchedule', labelSelector: { matchLabels: labels } },
                  ],
                }
            : {}),
          containers: [
            {
              name: 'engine',
              image,
              command: ['/bin/sh', '-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT],
              ports: [
                { name: 'api', containerPort: RIVET_API_PORT },
                { name: 'peer', containerPort: RIVET_PEER_PORT },
              ],
              ...(options.resources ? { resources: options.resources } : {}),
              env: mergeEngineEnv([
                { name: 'POD_IP', valueFrom: { fieldRef: { fieldPath: 'status.podIP' } } },
                {
                  name: 'RIVET__AUTH__ADMIN_TOKEN',
                  valueFrom: { secretKeyRef: { name: tokenSecretName, key: tokenSecretKey } },
                },
                { name: 'RIVET__STORAGE__LOG_DIRECTORY', value: effectiveLogDirectory },
                ...(!options.omitZoneEnv
                  ? [
                      // The storage worker's failure domain is the node's zone, which Kubernetes copies onto the pod.
                      { name: 'RIVET__STORAGE__ZONE', valueFrom: { fieldRef: { fieldPath: `metadata.labels['${ZONE_LABEL}']` } } },
                    ]
                  : []),
                ...objectStorageEnv,
                ...(autoProvisionPartitions !== undefined
                  ? [{ name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS', value: String(autoProvisionPartitions) }]
                  : []),
                { name: 'RIVET__STORAGE__STORE_MAX_FLUSH_STAGING', value: String(storeMaxFlushStaging) },
                { name: 'RIVET__STORAGE__STORE_MAX_FLUSH_UPLOADS', value: String(storeMaxFlushUploads) },
                ...(storageBalancingEnabled !== undefined
                  ? [{ name: 'RIVET__STORAGE__BALANCING__ENABLED', value: String(storageBalancingEnabled) }]
                  : []),
                ...(coldStoreDiskCacheBytes !== undefined
                  ? [{ name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: String(coldStoreDiskCacheBytes) }]
                  : []),
                ...(sharedDisk
                  ? [
                      { name: 'RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES', value: String(logShardMaxDiskBytes) },
                      { name: 'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES', value: String(logShardMaxRetainedPayloadBytes) },
                      ...applyStorageOverrides(RIVET_STORAGE_RETENTION_DEFAULTS),
                    ]
                  : [...applyStorageOverrides(RIVET_S3_COLD_STORE_DEFAULTS)]),
                ...RIVET_STORAGE_OVERLOAD_RETRY,
                ...RIVET_NODE_CONNECT_ADMISSION_DEFAULTS,
                { name: 'RIVET__API_PEER__ADVERTISE_ADDRESS', value: '$(POD_IP):6421' },
                { name: 'RIVET__TELEMETRY__ENABLED', value: 'false' },
              ], validatedExtraEnv),
              volumeMounts: [{ name: RIVET_LOG_VOLUME_NAME, mountPath: RIVET_LOG_DIRECTORY }],
              readinessProbe: {
                httpGet: { path: '/ready', port: RIVET_API_PORT },
                initialDelaySeconds: 5,
                periodSeconds: 5,
                timeoutSeconds: 5,
                failureThreshold: 6,
              },
              startupProbe: {
                httpGet: { path: '/health', port: RIVET_API_PORT },
                periodSeconds: 5,
                timeoutSeconds: 5,
                failureThreshold: 36,
              },
              livenessProbe: {
                httpGet: { path: '/health', port: RIVET_API_PORT },
                periodSeconds: 15,
                timeoutSeconds: 5,
                failureThreshold: 6,
              },
            },
          ],
        },
      },
      volumeClaimTemplates: [
        {
          metadata: { name: RIVET_LOG_VOLUME_NAME },
          spec: {
            accessModes: ['ReadWriteOnce'],
            ...(options.storageClassName ? { storageClassName: options.storageClassName } : {}),
            resources: { requests: { storage: diskSize } },
          },
        },
      ],
    },
  } as never);

  // The Job is an API client, not an engine. Its pods carry their own name, so the API
  // Service never routes to them and the disruption budget, peer policy and the engines'
  // anti-affinity never count them; and it runs wherever ordinary pods run, so it never
  // needs a node from the engines' pool.
  const configureLabels = { ...labels, 'app.kubernetes.io/name': `${name}-configure` };
  const configureNodeSelector = { 'kubernetes.io/os': 'linux' };
  const configureTolerations: readonly RivetControlPlaneToleration[] = [];

  // Namespaces and pools live in the engine's storage, so a new object store
  // (a fresh cluster) or any change to the Job's immutable pod template
  // (image, labels, nodeSelector, tolerations) gets a new Job name so
  // Kubernetes Job updates never collide with 422 spec.template immutable.
  const configHash = shortDeterministicHash(
    JSON.stringify({
      namespaces: sortedCustomNamespaces,
      pairs: normalizedPairs,
      script: configureRivetScript,
      storage: objectStorageEnv,
      curlImage,
      labels: configureLabels,
      nodeSelector: configureNodeSelector,
      tolerations: configureTolerations,
    }),
  );

  const configure = job({
    id: 'configure',
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: `${name}-configure-${configHash}`,
      namespace,
      labels: configureLabels,
    },
    spec: {
      backoffLimit: 3,
      activeDeadlineSeconds: 600,
      template: {
        metadata: { labels: configureLabels },
        spec: {
          restartPolicy: 'Never',
          nodeSelector: configureNodeSelector,
          ...(configureTolerations.length > 0 ? { tolerations: [...configureTolerations] } : {}),
          containers: [
            {
              name: 'configure-rivet',
              image: curlImage,
              env: [
                { name: 'RIVET_ENDPOINT', value: endpoint },
                { name: 'RIVET_NAMESPACES', value: sortedCustomNamespaces.join(' ') },
                { name: 'RIVET_NAMESPACE_POOLS', value: normalizedPairs.join(' ') },
                {
                  name: 'RIVET_TOKEN',
                  valueFrom: { secretKeyRef: { name: tokenSecretName, key: tokenSecretKey } },
                },
              ],
              command: ['sh', '-c', configureRivetScript],
            },
          ],
        },
      },
    },
  } as never);

  // The peer port is plaintext and unauthenticated: only engine pods reach it.
  // The API port stays open to every caller in the cluster.
  const peerIsolation = networkPolicy({
    id: 'peerIsolation',
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: { name: `${name}-peer`, namespace, labels },
    spec: {
      podSelector: { matchLabels: labels },
      policyTypes: ['Ingress'],
      ingress: [
        { from: [{ podSelector: { matchLabels: labels } }], ports: [{ protocol: 'TCP', port: RIVET_PEER_PORT }] },
        { ports: [{ protocol: 'TCP', port: RIVET_API_PORT }] },
      ],
    },
  } as never);

  // Voluntary disruptions (node drains, consolidation) take one instance at a time,
  // so every partition keeps a write majority.
  const disruptionBudget =
    replicas > 1
      ? podDisruptionBudget({
          id: 'disruptionBudget',
          apiVersion: 'policy/v1',
          kind: 'PodDisruptionBudget',
          metadata: { name, namespace, labels },
          spec: { maxUnavailable: 1, selector: { matchLabels: labels } },
        } as never)
      : undefined;

  engines.dependsOn(peers);
  engines.dependsOn(peerIsolation);
  if (engineServiceAccount) {
    engines.dependsOn(engineServiceAccount);
  }
  for (const dependency of options.dependsOn ?? []) {
    engines.dependsOn(dependency as never);
    configure.dependsOn(dependency as never);
  }
  configure.dependsOn(engines);
  configure.dependsOn(api);

  return {
    ...(engineServiceAccount ? { serviceAccount: engineServiceAccount } : {}),
    api,
    peers,
    peerIsolation,
    ...(disruptionBudget ? { disruptionBudget } : {}),
    engines,
    configure,
    nodeEndpoint: endpoint,
  };
}

export const RivetControlPlaneSpec = type({
  name: type(/^[a-z](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 32'),
  namespace: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 63'),
  image: 'string',
  diskSize: 'string',
  pool: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 16'),
});

export const RivetControlPlaneS3Spec = type({
  name: type(/^[a-z](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 32'),
  namespace: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 63'),
  image: 'string',
  diskSize: 'string',
  pool: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 16'),
  serviceAccountName: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 63'),
  s3Bucket: type(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/).and('string <= 63'),
  s3Region: type(/^[a-z0-9][a-z0-9-]{0,62}$/).and('string <= 63'),
  s3Prefix: type(/^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9._-])?$/).and('string <= 256'),
});

export const RivetControlPlaneStatus = type({ ready: 'boolean', nodeEndpoint: 'string' });

interface RivetControlPlaneRgdBaseSpec {
  readonly name: string;
  readonly namespace: string;
  readonly image: string;
  readonly diskSize: string;
  readonly pool: string;
}

function createRivetControlPlaneRgdResources(
  spec: RivetControlPlaneRgdBaseSpec,
  objectStorageEnv: readonly { readonly name: string; readonly value: string }[],
  engineServiceAccount?: { readonly name: string; readonly handle: ReturnType<typeof serviceAccount> },
) {
  const labels = {
    'app.kubernetes.io/name': spec.name,
    'app.kubernetes.io/part-of': 'rivet',
  };
  const api = service({
    id: 'api',
    apiVersion: 'v1',
    kind: 'Service',
    metadata: {
      name: spec.name,
      namespace: spec.namespace,
      labels,
    },
    spec: {
      type: 'ClusterIP',
      trafficDistribution: 'PreferClose',
      selector: labels,
      ports: [{ name: 'api', port: RIVET_API_PORT, targetPort: RIVET_API_PORT }],
    },
  });
  const peers = service({
    id: 'peers',
    apiVersion: 'v1',
    kind: 'Service',
    metadata: {
      name: Cel.template('%s-peers', spec.name),
      namespace: spec.namespace,
      labels,
    },
    spec: {
      clusterIP: 'None',
      publishNotReadyAddresses: true,
      selector: labels,
      ports: [{ name: 'peer', port: RIVET_PEER_PORT, targetPort: RIVET_PEER_PORT }],
    },
  });
  const engines = statefulSet({
    id: 'engines',
    apiVersion: 'apps/v1',
    kind: 'StatefulSet',
    metadata: {
      name: spec.name,
      namespace: spec.namespace,
      labels,
    },
    spec: {
      serviceName: Cel.template('%s-peers', spec.name),
      replicas: 1,
      podManagementPolicy: 'Parallel',
      selector: { matchLabels: labels },
      template: {
        metadata: { labels, annotations: { ...RIVET_DEFAULT_POD_ANNOTATIONS } },
        spec: {
          ...(engineServiceAccount ? { serviceAccountName: engineServiceAccount.name } : {}),
          terminationGracePeriodSeconds: RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS,
          containers: [
            {
              name: 'engine',
              image: spec.image,
              command: ['/bin/sh', '-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT],
              ports: [
                { name: 'api', containerPort: RIVET_API_PORT },
                { name: 'peer', containerPort: RIVET_PEER_PORT },
              ],
              env: [
                { name: 'POD_IP', valueFrom: { fieldRef: { fieldPath: 'status.podIP' } } },
                {
                  name: 'RIVET__AUTH__ADMIN_TOKEN',
                  valueFrom: {
                    secretKeyRef: {
                      name: Cel.template('%s-token', spec.name),
                      key: 'token',
                    },
                  },
                },
                { name: 'RIVET__STORAGE__LOG_DIRECTORY', value: '/var/lib/rivet' },
                ...objectStorageEnv,
                { name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS', value: '1' },
                { name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'false' },
                {
                  name: 'RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES',
                  value: String(RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES),
                },
                {
                  name: 'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES',
                  value: String(RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES),
                },
                {
                  name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES',
                  value: '0',
                },
                ...RIVET_STORAGE_OVERLOAD_RETRY,
                ...RIVET_NODE_CONNECT_ADMISSION_DEFAULTS,
                ...RIVET_STORAGE_RETENTION_DEFAULTS,
                { name: 'RIVET__API_PEER__ADVERTISE_ADDRESS', value: '$(POD_IP):6421' },
                { name: 'RIVET__TELEMETRY__ENABLED', value: 'false' },
              ],
              volumeMounts: [{ name: 'data', mountPath: '/var/lib/rivet' }],
              readinessProbe: {
                httpGet: { path: '/ready', port: RIVET_API_PORT },
                initialDelaySeconds: 5,
                periodSeconds: 5,
                timeoutSeconds: 5,
                failureThreshold: 6,
              },
              startupProbe: {
                httpGet: { path: '/health', port: RIVET_API_PORT },
                periodSeconds: 5,
                timeoutSeconds: 5,
                failureThreshold: 36,
              },
              livenessProbe: {
                httpGet: { path: '/health', port: RIVET_API_PORT },
                periodSeconds: 15,
                timeoutSeconds: 5,
                failureThreshold: 6,
              },
            },
          ],
        },
      },
      volumeClaimTemplates: [
        {
          metadata: { name: 'data' },
          spec: {
            accessModes: ['ReadWriteOnce'],
            resources: { requests: { storage: spec.diskSize } },
          },
        },
      ],
    },
  } as never);
  const pool = job({
    id: 'pool',
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: Cel.template('%s-pool-%s-0b24c1ba', spec.name, spec.pool),
      namespace: spec.namespace,
      labels,
    },
    spec: {
      backoffLimit: 0,
      template: {
        metadata: { labels },
        spec: {
          restartPolicy: 'Never',
          containers: [
            {
              name: 'configure-pool',
              image: RIVET_DEFAULT_CURL_IMAGE,
              env: [
                {
                  name: 'RIVET_ENDPOINT',
                  value: Cel.template('http://%s.%s.svc.cluster.local:6420', spec.name, spec.namespace),
                },
                { name: 'RIVET_POOL', value: spec.pool },
                {
                  name: 'RIVET_TOKEN',
                  valueFrom: {
                    secretKeyRef: {
                      name: Cel.template('%s-token', spec.name),
                      key: 'token',
                    },
                  },
                },
              ],
              command: [
                'sh',
                '-c',
                'try=0\nuntil curl -fsS -o /dev/null -X PUT -H "authorization: Bearer $RIVET_TOKEN" -H "content-type: application/json" --data \'{"drain_on_version_upgrade":true}\' "$RIVET_ENDPOINT/pools/$RIVET_POOL?namespace=default"; do\n  try=$((try + 1))\n  if [ "$try" -ge 30 ]; then echo "rivet pool $RIVET_POOL was not configured after $try tries" >&2; exit 1; fi\n  sleep $((try < 10 ? try : 10))\ndone\necho "rivet pool $RIVET_POOL configured after $((try + 1)) tries"',
              ],
            },
          ],
        },
      },
    },
  } as never).withReadyWhen(Cel.expr<boolean>('has(pool.status.succeeded) && pool.status.succeeded > 0'));
  engines.dependsOn(peers);
  if (engineServiceAccount) {
    engines.dependsOn(engineServiceAccount.handle);
  }
  pool.dependsOn(engines);
  pool.dependsOn(api);
  return { api, engines, peers, pool };
}

/**
 * The self-hosted Rivet engine as one kro ResourceGraphDefinition (file-system
 * primary object storage on the engine PVC). The `${name}-token` Secret must
 * exist first (created directly or via External Secrets).
 */
export const rivetControlPlane = toResourceGraph(
  {
    name: 'rivet-control-plane',
    apiVersion: 'v1alpha1',
    kind: 'RivetControlPlane',
    spec: RivetControlPlaneSpec,
    status: RivetControlPlaneStatus,
  },
  (schema) => {
    const engineAccount = serviceAccount({
      id: 'serviceAccount',
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: {
        name: schema.spec.name,
        namespace: schema.spec.namespace,
        labels: {
          'app.kubernetes.io/name': schema.spec.name,
          'app.kubernetes.io/part-of': 'rivet',
        },
      },
    });
    const base = createRivetControlPlaneRgdResources(
      schema.spec,
      [{ name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH', value: '/var/lib/rivet/objects' }],
      { name: schema.spec.name, handle: engineAccount },
    );
    return { serviceAccount: engineAccount, ...base };
  },
  (_schema, resources) => ({
    ready: Cel.expr<boolean>(
      resources.engines.status.readyReplicas,
      ' == ',
      resources.engines.spec.replicas,
      ' && has(pool.status.succeeded) && ',
      resources.pool.status.succeeded,
      ' > 0',
    ),
    nodeEndpoint: Cel.template(
      'http://%s.%s.svc.cluster.local:6420',
      resources.api.metadata.name,
      resources.api.metadata.namespace,
    ),
  }),
);

/**
 * The self-hosted Rivet engine as one kro ResourceGraphDefinition backed by
 * durable S3 primary object storage authenticated via workload identity
 * (EKS Pod Identity or IRSA on `serviceAccountName`; zero static AWS keys).
 */
export const rivetControlPlaneS3 = toResourceGraph(
  {
    name: 'rivet-control-plane-s3',
    apiVersion: 'v1alpha1',
    kind: 'RivetControlPlaneS3',
    spec: RivetControlPlaneS3Spec,
    status: RivetControlPlaneStatus,
  },
  (schema) => {
    const engineAccount = serviceAccount({
      id: 'serviceAccount',
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: {
        name: schema.spec.serviceAccountName,
        namespace: schema.spec.namespace,
        labels: {
          'app.kubernetes.io/name': schema.spec.name,
          'app.kubernetes.io/part-of': 'rivet',
        },
      },
    });
    const base = createRivetControlPlaneRgdResources(
      schema.spec,
      [
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET', value: schema.spec.s3Bucket },
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION', value: schema.spec.s3Region },
        { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX', value: schema.spec.s3Prefix },
        ...RIVET_S3_COLD_STORE_DEFAULTS,
      ],
      { name: schema.spec.serviceAccountName, handle: engineAccount },
    );
    return { serviceAccount: engineAccount, ...base };
  },
  (_schema, resources) => ({
    ready: Cel.expr<boolean>(
      resources.engines.status.readyReplicas,
      ' == ',
      resources.engines.spec.replicas,
      ' && has(pool.status.succeeded) && ',
      resources.pool.status.succeeded,
      ' > 0',
    ),
    nodeEndpoint: Cel.template(
      'http://%s.%s.svc.cluster.local:6420',
      resources.api.metadata.name,
      resources.api.metadata.namespace,
    ),
  }),
);

export const RivetControlPlaneAdminTokenSpec = type({
  name: type(/^[a-z](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 32'),
  namespace: type(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/).and('string <= 63'),
  token: 'string',
});

export const RivetControlPlaneAdminTokenStatus = type({ secretName: 'string' });

/**
 * The admin-token Secret, deployed in direct mode outside the RGD. Its `token`
 * comes from the deployer's secret generator, never from a KRO custom resource.
 */
export const rivetControlPlaneAdminToken = toResourceGraph(
  {
    name: 'rivet-control-plane-admin-token',
    apiVersion: 'v1alpha1',
    kind: 'RivetControlPlaneAdminToken',
    spec: RivetControlPlaneAdminTokenSpec,
    status: RivetControlPlaneAdminTokenStatus,
  },
  (schema) => {
    const adminToken = secret({
      id: 'adminToken',
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: {
        name: Cel.template('%s-token', schema.spec.name),
        namespace: schema.spec.namespace,
        labels: {
          'app.kubernetes.io/name': schema.spec.name,
          'app.kubernetes.io/part-of': 'rivet',
        },
      },
      type: 'Opaque',
      stringData: { token: schema.spec.token },
    });
    return { adminToken };
  },
  (_schema, resources) => ({ secretName: resources.adminToken.metadata.name }),
);

export interface OwnedRivetEngineOptions {
  readonly name: string;
  readonly namespace: string;
  readonly tokenSecretName?: string;
  readonly tokenSecretKey?: string;
  readonly diskSize?: string;
  readonly namespacePools: readonly RivetControlPlaneNamespacePools[];
}

/**
 * Single-node application-owned Rivet engine backed by file-system storage on
 * its own PVC. Used when a Kubernetes application binds `ActorRuntime.rivet()`
 * without pointing at a shared platform control plane.
 */
export function makeOwnedRivetEngine(options: OwnedRivetEngineOptions) {
  const tokenSecretName = options.tokenSecretName ?? `${options.name}-token`;
  const tokenSecretKey = options.tokenSecretKey ?? 'token';
  return toResourceGraph(
    {
      name: 'archimancy-rivet-engine',
      apiVersion: 'v1alpha1',
      kind: 'ArchimancyRivetEngine',
      spec: type({ name: 'string' }),
      status: RivetControlPlaneStatus,
    },
    () => {
      const resources = createRivetControlPlaneResources({
        name: options.name,
        namespace: options.namespace,
        replicas: 1,
        diskSize: options.diskSize ?? '2Gi',
        tokenSecretName,
        tokenSecretKey,
        objectStorage: { kind: 'file-system', path: '/var/lib/rivet/objects' },
        namespacePools: options.namespacePools,
        omitZoneEnv: true,
        terminationGracePeriodSeconds: 60,
      });
      const apiHandle = resources.api as ReturnType<typeof service>;
      const peersHandle = resources.peers as ReturnType<typeof service>;
      const peerIsolationHandle = resources.peerIsolation as ReturnType<typeof networkPolicy>;
      const enginesHandle = resources.engines as ReturnType<typeof statefulSet>;
      const configureHandle = (resources.configure as ReturnType<typeof job>).withReadyWhen(
        Cel.expr<boolean>('has(configure.status.succeeded) && configure.status.succeeded > 0'),
      );
      return {
        ...(resources.serviceAccount
          ? { serviceAccount: resources.serviceAccount as ReturnType<typeof serviceAccount> }
          : {}),
        api: apiHandle,
        peers: peersHandle,
        peerIsolation: peerIsolationHandle,
        engines: enginesHandle,
        configure: configureHandle,
      };
    },
    (_schema, resources) => ({
      ready: Cel.expr<boolean>(
        resources.engines.status.readyReplicas,
        ' == ',
        resources.engines.spec.replicas,
        ' && has(configure.status.succeeded) && ',
        resources.configure.status.succeeded,
        ' > 0',
      ),
      nodeEndpoint: Cel.template(
        'http://%s.%s.svc.cluster.local:6420',
        resources.api.metadata.name,
        resources.api.metadata.namespace,
      ),
    }),
  );
}
