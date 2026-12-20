import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
	collectV06ArtifactIdentity,
	collectV06ClusterIdentity,
	collectV06GitIdentity,
	collectV06InstallationIdentity,
	createV06AssertionEvidence,
	discardV06Evidence,
	writeV06EvidenceReceipt,
} from "./v06-evidence.ts";

const run = promisify(execFile);
const context = process.env.ARCHIMANCY_E2E_CONTEXT ?? "orbstack";
const namespace =
	process.env.ARCHIMANCY_CONTROL_PLANE_NAMESPACE ?? "chirp-control";
const instance = process.env.ARCHIMANCY_CHIRP_INSTANCE ?? "chirp";
const evidencePath = ".archimancy-tmp/evidence/v0.6/chirp-deployment.json";
const startedAt = new Date().toISOString();
const runId = randomUUID();
await discardV06Evidence(evidencePath);

await deploy();
const first = await candidate();
const secondDeployment = await deploy();
const planMatch = secondDeployment.stdout.match(
	/Alchemy plan: \d+ resources, (\d+) changes, \d+ TypeKro declarations\r?\n((?: {2}.*\r?\n)*)/u,
);
if (!planMatch)
	throw new Error(
		"The second Chirp deploy did not report an Alchemy plan summary.",
	);
const plannedCount = Number(planMatch[1]);
const plannedChanges = (planMatch[2] ?? "")
	.split(/\r?\n/u)
	.map((line) => line.trim())
	.filter((line) => line.length > 0);
const nonRevalidationChanges = plannedChanges.filter(
	(line) =>
		!/^update Archimancy\.(?:RetainedMigrationArtifactBinding|OperationCatalogActivation) /u.test(
			line,
		),
);
if (plannedChanges.length !== plannedCount || nonRevalidationChanges.length > 0)
	throw new Error(
		`The second Chirp deploy was not a no-op according to the Alchemy plan (${JSON.stringify(nonRevalidationChanges)}).`,
	);
if (secondDeployment.stdout.includes("Container build published"))
	throw new Error(
		"The second Chirp deploy republished an immutable Harbor artifact instead of reusing it.",
	);
const second = await candidate();
if (first.installation.uid !== second.installation.uid)
	throw new Error(
		"The second Chirp deploy replaced the installation instead of converging it in place.",
	);
if (JSON.stringify(first.artifacts) !== JSON.stringify(second.artifacts))
	throw new Error(
		`The second Chirp deploy changed immutable application artifact identity: ${JSON.stringify({ first: first.artifacts, second: second.artifacts })}`,
	);

const completedAt = new Date().toISOString();
await writeV06EvidenceReceipt(evidencePath, {
	suite: "chirp-deployment",
	run: { id: runId, startedAt, completedAt },
	candidate: second,
	environment: {
		context,
		namespace,
		installation: instance,
		firstGeneration: first.installation.generation,
		secondGeneration: second.installation.generation,
	},
	assertionEvidence: createV06AssertionEvidence(
		[
			"first-deploy",
			"second-idempotent-deploy",
			"installation-uid-preserved",
			"artifact-identity-preserved",
			"incremental-harbor-reuse",
		].map((assertion) => ({
			assertion,
			test: "Chirp consecutive deployment convergence",
			observedAt: completedAt,
		})),
		runId,
	),
});

async function deploy() {
	return execute([
		"run",
		"--cwd",
		"examples/chirp-start",
		"deploy:local",
	]);
}

async function candidate() {
	const [git, cluster, installation, artifacts] = await Promise.all([
		collectV06GitIdentity(),
		collectV06ClusterIdentity(context),
		collectV06InstallationIdentity({
			context,
			resource: `chirpinstallation/${instance}`,
			namespace,
		}),
		collectV06ArtifactIdentity(
			"examples/chirp-start/.archimancy/deploy/typekro/application-deployment-graph.json",
		),
	]);
	return { git, cluster, installation, artifacts };
}

async function execute(args) {
	const child = run("bun", args, {
		cwd: process.cwd(),
		env: process.env,
		maxBuffer: 100 * 1024 * 1024,
	});
	const result = await child;
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	return result;
}
