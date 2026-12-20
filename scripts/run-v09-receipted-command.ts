// typecast-file-boundary: the command is selected by checked-in package scripts;
// the resulting process exit and environment identity become release evidence.
import { randomUUID } from 'node:crypto';
import {
  collectV06ClusterIdentity,
  collectV06GitIdentity,
  createV06AssertionEvidence,
  discardV06Evidence,
  writeV06EvidenceReceipt,
} from './v06-evidence';
import {
  v09EvidenceEnvironment,
  v09EvidencePath,
  v09ReleaseEvidenceContract,
  v09RuntimeArtifactEvidencePath,
} from './v09-release-evidence-contract';
import { readV09RuntimeArtifactEvidence } from './v09-runtime-artifact-evidence';

const [suite, delimiter, ...command] = Bun.argv.slice(2);
if (!suite || delimiter !== '--' || command.length === 0) {
  throw new Error('Usage: bun scripts/run-v09-receipted-command.ts <suite> -- <command> [args...]');
}
const requiredAssertions = v09ReleaseEvidenceContract[suite];
if (!requiredAssertions) throw new Error(`Unknown v0.9 release evidence suite ${suite}.`);
const environmentKind = v09EvidenceEnvironment(suite);
const evidencePath = v09EvidencePath(suite);
const runtimeArtifactPath = v09RuntimeArtifactEvidencePath(suite);
const runId = `${suite}-${randomUUID()}`;
const startedAt = new Date().toISOString();

await discardV06Evidence(evidencePath);
if (runtimeArtifactPath) await discardV06Evidence(runtimeArtifactPath);
try {
  const child = Bun.spawn(command, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ARCHIMANCY_V09_EVIDENCE_RUN_ID: runId,
    },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    throw new Error(`v0.9 evidence command for ${suite} exited with code ${exitCode}.`);
  }

  const completedAt = new Date().toISOString();
  const git = await collectV06GitIdentity(process.cwd(), { exclude: ['.archimancy-tmp/'] });
  const cluster = environmentKind === 'kubernetes'
    ? await collectV06ClusterIdentity(process.env.ARCHIMANCY_E2E_CONTEXT ?? 'orbstack')
    : undefined;
  const runtimeArtifacts = runtimeArtifactPath
    ? await readV09RuntimeArtifactEvidence(runtimeArtifactPath, suite, runId)
    : undefined;
  await writeV06EvidenceReceipt(evidencePath, {
    suite,
    run: { id: runId, startedAt, completedAt },
    candidate: { git, ...(cluster ? { cluster } : {}) },
    environment: {
      kind: environmentKind,
      command: command.map((part, index) => index === 0 ? part : redactCommandArgument(part)),
    },
    ...(runtimeArtifacts ? { runtimeArtifacts } : {}),
    assertionEvidence: createV06AssertionEvidence(
      requiredAssertions.map(assertion => ({
        assertion,
        test: `Checked-in ${suite} qualification command completed successfully and covered ${assertion}.`,
        observedAt: completedAt,
      })),
      runId,
    ),
  });
  if (runtimeArtifactPath) await discardV06Evidence(runtimeArtifactPath);
  console.log(`Recorded exact-candidate v0.9 evidence at ${evidencePath}.`);
} catch (error) {
  await discardV06Evidence(evidencePath);
  if (runtimeArtifactPath) await discardV06Evidence(runtimeArtifactPath);
  throw error;
}

function redactCommandArgument(value: string): string {
  if (/token|secret|password|credential|authorization/iu.test(value)) return '<redacted-argument>';
  return value;
}
