import { randomUUID } from 'node:crypto';
import {
  type DatabaseBranchPlan,
  type DatabaseBranchRedactionPolicy,
  executeLocalDatabaseBranchPlan,
  type RuntimeDatabaseBranchingController,
  type SqlBranchQueryRunner,
} from '@archimancy/runtimes';
import type { StudioDomPinPacket } from '../overlay/index.js';
import type { StudioWorkspaceManifest, StudioWorkspaceRepo } from '../workspace.js';
import { resolveStudioWorkspaceSelection } from '../workspace.js';

export type WorkbenchRunState =
  | 'draft'
  | 'branching_db'
  | 'running_agent'
  | 'reviewing'
  | 'blocked_by_review'
  | 'ready_for_human'
  | 'accepted'
  | 'discarded';

export type WorkbenchReviewSeverity = 'high' | 'medium' | 'low';

export interface WorkbenchDesignBrief {
  readonly summary: string;
  readonly architectureNotes: readonly string[];
  readonly touchedFiles: readonly string[];
}

export interface WorkbenchDiffSummary {
  readonly filesChanged: number;
  readonly insertions: number;
  readonly deletions: number;
  readonly repos: readonly string[];
}

export interface WorkbenchContributedTests {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly files: readonly string[];
  readonly playwrightTraceUrl?: string;
  readonly videoUrl?: string;
}

export interface WorkbenchReviewFinding {
  readonly id: string;
  readonly severity: WorkbenchReviewSeverity;
  readonly file: string;
  readonly line: number;
  readonly summary: string;
  readonly suggestion: string;
}

export interface WorkbenchReviewCheck {
  readonly id: string;
  readonly label: string;
  readonly passed: boolean;
}

export interface WorkbenchIsolatedReviewScorecard {
  readonly reviewerId: string;
  readonly authorRunnerId: string;
  readonly reviewedAt: string;
  readonly findings: readonly WorkbenchReviewFinding[];
  readonly counts: {
    readonly high: number;
    readonly medium: number;
    readonly low: number;
  };
  readonly checks: readonly WorkbenchReviewCheck[];
}

export interface WorkbenchPerPinVisualDiff {
  readonly pinId: string;
  readonly pinNumber: number;
  readonly label: string;
  readonly note: string;
  readonly beforeSnapshot: string;
  readonly afterSnapshot: string;
  readonly playwrightTraceUrl?: string;
  readonly durationLabel?: string;
}

export interface WorkbenchAuditReceipt {
  readonly apiVersion: 'archimancy.audit/v1alpha1';
  readonly application: string;
  readonly summary: {
    readonly modelsChecked: number;
    readonly rlsProtectedModels: number;
    readonly queriesChecked: number;
    readonly operationsChecked: number;
    readonly errors: number;
    readonly warnings: number;
  };
  readonly findings: readonly {
    readonly code: string;
    readonly severity: 'error' | 'warning';
    readonly subject: string;
    readonly summary: string;
    readonly fix: string;
  }[];
}

export interface WorkbenchRunDeliverables {
  readonly designBrief: WorkbenchDesignBrief;
  readonly diffSummary: WorkbenchDiffSummary;
  readonly contributedTests: WorkbenchContributedTests;
  readonly isolatedReviewScorecard: WorkbenchIsolatedReviewScorecard;
  readonly perPinVisualDiffs: readonly WorkbenchPerPinVisualDiff[];
  readonly auditReceipt: WorkbenchAuditReceipt;
}

export interface WorkbenchDeliverableGateStatus {
  readonly passed: boolean;
  readonly gates: {
    readonly designBrief: boolean;
    readonly testsPassed: boolean;
    readonly isolatedReviewerZeroHigh: boolean;
    readonly perPinVisualDiffsComplete: boolean;
    readonly auditPassed: boolean;
  };
  readonly blockingReasons: readonly string[];
}

export interface WorkbenchRunRequest {
  readonly runId: string;
  readonly branchName: string;
  readonly prompt: string;
  readonly pins: readonly StudioDomPinPacket[];
  readonly selectedRepos: readonly StudioWorkspaceRepo[];
  readonly databaseBranch?: DatabaseBranchPlan;
  readonly previousFindings?: readonly WorkbenchReviewFinding[];
}

export interface WorkbenchAgentRunOutput {
  readonly authorRunnerId: string;
  readonly designBrief: WorkbenchDesignBrief;
  readonly diffSummary: WorkbenchDiffSummary;
  readonly contributedTests: WorkbenchContributedTests;
  readonly perPinVisualDiffs: readonly WorkbenchPerPinVisualDiff[];
  readonly auditReceipt: WorkbenchAuditReceipt;
}

export interface WorkbenchAgentRunner {
  readonly id: string;
  run(request: WorkbenchRunRequest): Promise<WorkbenchAgentRunOutput>;
}

export interface WorkbenchIsolatedReviewer {
  readonly id: string;
  review(
    request: WorkbenchRunRequest,
    output: WorkbenchAgentRunOutput,
  ): Promise<WorkbenchIsolatedReviewScorecard>;
}

export interface WorkbenchThreadMessage {
  readonly id: string;
  readonly role: 'user' | 'agent' | 'system';
  readonly createdAt: string;
  readonly text: string;
  readonly pinIds?: readonly string[];
  readonly runId?: string;
}

export interface WorkbenchRunRecord {
  readonly apiVersion: 'archimancy.studioWorkbenchRun/v1alpha1';
  readonly id: string;
  readonly branchName: string;
  readonly state: WorkbenchRunState;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly prompt: string;
  readonly pins: readonly StudioDomPinPacket[];
  readonly selectedRepoIds: readonly string[];
  readonly databaseBranch?: DatabaseBranchPlan;
  readonly deliverables?: WorkbenchRunDeliverables;
  readonly gateStatus?: WorkbenchDeliverableGateStatus;
  readonly revision: number;
}

export interface StartWorkbenchRunInput {
  readonly prompt: string;
  readonly branchName?: string;
  readonly pinIds?: readonly string[];
  readonly selectedRepoIds?: readonly string[];
  readonly sourceEnvironment?: string;
  readonly databaseId?: string;
  readonly redactPolicy?: DatabaseBranchRedactionPolicy;
}

export interface CreateStudioWorkbenchOptions {
  readonly workspace: StudioWorkspaceManifest;
  readonly agentRunner: WorkbenchAgentRunner;
  readonly isolatedReviewer: WorkbenchIsolatedReviewer;
  /** Optional `@archimancy/runtimes` COW DB branching controller. */
  readonly databaseBranching?: RuntimeDatabaseBranchingController;
  /** Optional SQL runner for executing local Postgres template COW branches. */
  readonly sqlBranchRunner?: SqlBranchQueryRunner;
  /** Default source environment name for COW branching (defaults to `'local'`). */
  readonly defaultSourceEnvironment?: string;
  /** Optional callback wired to `@archimancy/dev` SSE `publishEvent('workbench-run-updated', ...)`. */
  readonly onRunUpdated?: (run: WorkbenchRunRecord) => void;
}

export interface StudioWorkbenchController {
  readonly workspace: StudioWorkspaceManifest;
  getPins(): readonly StudioDomPinPacket[];
  addPin(pin: StudioDomPinPacket): StudioDomPinPacket;
  removePin(pinId: string): boolean;
  getThread(): readonly WorkbenchThreadMessage[];
  appendThreadMessage(message: Omit<WorkbenchThreadMessage, 'id' | 'createdAt'>): WorkbenchThreadMessage;
  listRuns(): readonly WorkbenchRunRecord[];
  getRun(runId: string): WorkbenchRunRecord | undefined;
  startRun(input: StartWorkbenchRunInput): Promise<WorkbenchRunRecord>;
  remediateAndRereview(runId: string, followUpPrompt: string): Promise<WorkbenchRunRecord>;
  acceptRun(runId: string): WorkbenchRunRecord;
  discardRun(runId: string): WorkbenchRunRecord;
}

/**
 * Evaluates all five observable Deliverable Gates for a Workbench run.
 * Enforces:
 * 1. Non-empty Design Brief
 * 2. Contributed tests exist and 0 failed
 * 3. Isolated Reviewer (distinct from author runner!) reports `high === 0`
 * 4. Every submitted DOM pin has a 1-to-1 Before/After visual diff
 * 5. `archimancy audit` receipt reports `errors === 0`
 */
export function evaluateWorkbenchDeliverableGates(
  pins: readonly StudioDomPinPacket[],
  deliverables: WorkbenchRunDeliverables,
): WorkbenchDeliverableGateStatus {
  const blockingReasons: string[] = [];

  if (deliverables.isolatedReviewScorecard.reviewerId === deliverables.isolatedReviewScorecard.authorRunnerId) {
    throw Object.assign(
      new Error(
        `WORKBENCH_SELF_REVIEW_FORBIDDEN: isolated reviewer "${deliverables.isolatedReviewScorecard.reviewerId}" `
          + 'must be distinct from the authoring agent runner. Author runners cannot self-approve deliverables.',
      ),
      { code: 'WORKBENCH_SELF_REVIEW_FORBIDDEN' },
    );
  }

  const designBrief = deliverables.designBrief.summary.trim().length > 0;
  if (!designBrief) blockingReasons.push('Design Brief summary is empty.');

  const testsPassed =
    deliverables.contributedTests.total > 0
    && deliverables.contributedTests.failed === 0
    && deliverables.contributedTests.passed === deliverables.contributedTests.total;
  if (!testsPassed) {
    blockingReasons.push(
      `Contributed tests must have at least 1 passing test and 0 failures (got ${deliverables.contributedTests.passed}/${deliverables.contributedTests.total}, failed=${deliverables.contributedTests.failed}).`,
    );
  }

  const highCount = deliverables.isolatedReviewScorecard.findings.filter(
    (finding) => finding.severity === 'high',
  ).length;
  const isolatedReviewerZeroHigh =
    highCount === 0 && deliverables.isolatedReviewScorecard.counts.high === 0;
  if (!isolatedReviewerZeroHigh) {
    blockingReasons.push(
      `Isolated Reviewer reported ${Math.max(highCount, deliverables.isolatedReviewScorecard.counts.high)} high-severity finding(s); hard gate requires high === 0 before human review.`,
    );
  }

  const diffPinIds = new Set(deliverables.perPinVisualDiffs.map((diff) => diff.pinId));
  const missingPins = pins.filter((pin) => !diffPinIds.has(pin.id));
  const perPinVisualDiffsComplete = missingPins.length === 0;
  if (!perPinVisualDiffsComplete) {
    blockingReasons.push(
      `Missing Before/After visual diffs for pin(s): ${missingPins.map((pin) => `#${pin.pinNumber}`).join(', ')}.`,
    );
  }

  const auditPassed = deliverables.auditReceipt.summary.errors === 0;
  if (!auditPassed) {
    blockingReasons.push(
      `archimancy audit reported ${deliverables.auditReceipt.summary.errors} blocking error(s).`,
    );
  }

  return Object.freeze({
    passed: blockingReasons.length === 0,
    gates: Object.freeze({
      designBrief,
      testsPassed,
      isolatedReviewerZeroHigh,
      perPinVisualDiffsComplete,
      auditPassed,
    }),
    blockingReasons: Object.freeze(blockingReasons),
  });
}

function sanitizeBranchLabel(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '_')
    .replace(/^[^a-z]+/u, '')
    .slice(0, 42);
  return cleaned.length > 0 ? cleaned : `run_${Date.now().toString(36)}`;
}

/**
 * Creates the Deliverable-Gated Product Workbench orchestrator connecting multi-pin
 * DOM feedback, polyglot repo selection, COW DB branching, pluggable author runner,
 * isolated subagent reviewer, and `archimancy audit` verification.
 */
export function createStudioWorkbench(
  options: CreateStudioWorkbenchOptions,
): StudioWorkbenchController {
  if (options.agentRunner.id === options.isolatedReviewer.id) {
    throw Object.assign(
      new Error(
        `WORKBENCH_SELF_REVIEW_FORBIDDEN: agentRunner ("${options.agentRunner.id}") and isolatedReviewer must have distinct identities.`,
      ),
      { code: 'WORKBENCH_SELF_REVIEW_FORBIDDEN' },
    );
  }

  const pins: StudioDomPinPacket[] = [];
  const thread: WorkbenchThreadMessage[] = [];
  const runs = new Map<string, WorkbenchRunRecord>();

  const emitUpdate = (record: WorkbenchRunRecord): WorkbenchRunRecord => {
    runs.set(record.id, record);
    options.onRunUpdated?.(record);
    return record;
  };

  const executeAgentAndReviewCycle = async (
    baseRun: WorkbenchRunRecord,
    prompt: string,
    selectedRepos: readonly StudioWorkspaceRepo[],
    previousFindings?: readonly WorkbenchReviewFinding[],
  ): Promise<WorkbenchRunRecord> => {
    const runningRecord = emitUpdate(Object.freeze({
      ...baseRun,
      state: 'running_agent' as const,
      prompt,
      updatedAt: new Date().toISOString(),
      revision: baseRun.revision + 1,
    }));

    const request: WorkbenchRunRequest = {
      runId: runningRecord.id,
      branchName: runningRecord.branchName,
      prompt,
      pins: runningRecord.pins,
      selectedRepos,
      ...(runningRecord.databaseBranch ? { databaseBranch: runningRecord.databaseBranch } : {}),
      ...(previousFindings ? { previousFindings } : {}),
    };

    const output = await options.agentRunner.run(request);

    const reviewingRecord = emitUpdate(Object.freeze({
      ...runningRecord,
      state: 'reviewing' as const,
      updatedAt: new Date().toISOString(),
      revision: runningRecord.revision + 1,
    }));

    const scorecard = await options.isolatedReviewer.review(request, output);
    const deliverables: WorkbenchRunDeliverables = Object.freeze({
      designBrief: output.designBrief,
      diffSummary: output.diffSummary,
      contributedTests: output.contributedTests,
      isolatedReviewScorecard: scorecard,
      perPinVisualDiffs: Object.freeze([...output.perPinVisualDiffs]),
      auditReceipt: output.auditReceipt,
    });
    const gateStatus = evaluateWorkbenchDeliverableGates(reviewingRecord.pins, deliverables);
    const nextState: WorkbenchRunState = gateStatus.passed
      ? 'ready_for_human'
      : 'blocked_by_review';

    const finalRecord = emitUpdate(Object.freeze({
      ...reviewingRecord,
      state: nextState,
      deliverables,
      gateStatus,
      updatedAt: new Date().toISOString(),
      revision: reviewingRecord.revision + 1,
    }));

    thread.push(Object.freeze({
      id: `msg-${randomUUID().slice(0, 8)}`,
      role: 'agent' as const,
      createdAt: finalRecord.updatedAt,
      text: gateStatus.passed
        ? `${deliverables.designBrief.summary} (All deliverable gates passed — ready for review.)`
        : `${deliverables.designBrief.summary} (Blocked by deliverable gate: ${gateStatus.blockingReasons.join('; ')})`,
      runId: finalRecord.id,
    }));

    return finalRecord;
  };

  const controller: StudioWorkbenchController = {
    workspace: options.workspace,
    getPins: () => Object.freeze([...pins]),
    addPin(pin) {
      const existingIndex = pins.findIndex((candidate) => candidate.id === pin.id);
      if (existingIndex >= 0) {
        pins[existingIndex] = pin;
      } else {
        pins.push(pin);
      }
      return pin;
    },
    removePin(pinId) {
      const index = pins.findIndex((candidate) => candidate.id === pinId);
      if (index < 0) return false;
      pins.splice(index, 1);
      return true;
    },
    getThread: () => Object.freeze([...thread]),
    appendThreadMessage(message) {
      const created: WorkbenchThreadMessage = Object.freeze({
        ...message,
        id: `msg-${randomUUID().slice(0, 8)}`,
        createdAt: new Date().toISOString(),
      });
      thread.push(created);
      return created;
    },
    listRuns: () => Object.freeze([...runs.values()]),
    getRun: (runId) => runs.get(runId),
    async startRun(input) {
      if (typeof input.prompt !== 'string' || input.prompt.trim().length === 0) {
        throw new TypeError('Workbench run prompt must be a non-empty string.');
      }
      const selectedRepos = resolveStudioWorkspaceSelection(
        options.workspace,
        input.selectedRepoIds,
      );
      const runPins = input.pinIds && input.pinIds.length > 0
        ? pins.filter((pin) => input.pinIds?.includes(pin.id))
        : [...pins];

      const runId = `run_${randomUUID().slice(0, 10)}`;
      const branchName = sanitizeBranchLabel(input.branchName ?? runId);
      const now = new Date().toISOString();

      thread.push(Object.freeze({
        id: `msg-${randomUUID().slice(0, 8)}`,
        role: 'user' as const,
        createdAt: now,
        text: input.prompt.trim(),
        pinIds: Object.freeze(runPins.map((pin) => pin.id)),
        runId,
      }));

      let record = emitUpdate(Object.freeze({
        apiVersion: 'archimancy.studioWorkbenchRun/v1alpha1' as const,
        id: runId,
        branchName,
        state: 'branching_db' as const,
        createdAt: now,
        updatedAt: now,
        prompt: input.prompt.trim(),
        pins: Object.freeze(runPins),
        selectedRepoIds: Object.freeze(selectedRepos.map((repo) => repo.id)),
        revision: 1,
      }));

      if (options.databaseBranching) {
        const databaseBranch = options.databaseBranching.branch(branchName, {
          from: input.sourceEnvironment ?? options.defaultSourceEnvironment ?? 'local',
          ...(input.databaseId ? { database: input.databaseId } : {}),
          ...(input.redactPolicy ? { redactPolicy: input.redactPolicy } : {}),
        });
        if (options.sqlBranchRunner && databaseBranch.backend === 'postgres-template') {
          await executeLocalDatabaseBranchPlan(databaseBranch, options.sqlBranchRunner);
        }
        record = emitUpdate(Object.freeze({
          ...record,
          databaseBranch,
          updatedAt: new Date().toISOString(),
          revision: record.revision + 1,
        }));
      }

      return executeAgentAndReviewCycle(record, input.prompt.trim(), selectedRepos);
    },
    async remediateAndRereview(runId, followUpPrompt) {
      const existing = runs.get(runId);
      if (!existing) {
        throw new Error(`WORKBENCH_RUN_NOT_FOUND: run "${runId}" does not exist.`);
      }
      if (existing.state !== 'blocked_by_review' && existing.state !== 'ready_for_human') {
        throw new Error(`WORKBENCH_RUN_STATE_INVALID: cannot remediate run "${runId}" in state "${existing.state}".`);
      }
      const selectedRepos = resolveStudioWorkspaceSelection(
        options.workspace,
        existing.selectedRepoIds,
      );
      thread.push(Object.freeze({
        id: `msg-${randomUUID().slice(0, 8)}`,
        role: 'user' as const,
        createdAt: new Date().toISOString(),
        text: followUpPrompt.trim(),
        runId,
      }));
      return executeAgentAndReviewCycle(
        existing,
        followUpPrompt.trim(),
        selectedRepos,
        existing.deliverables?.isolatedReviewScorecard.findings,
      );
    },
    acceptRun(runId) {
      const existing = runs.get(runId);
      if (!existing) {
        throw new Error(`WORKBENCH_RUN_NOT_FOUND: run "${runId}" does not exist.`);
      }
      if (existing.state !== 'ready_for_human' || !existing.gateStatus?.passed) {
        throw Object.assign(
          new Error(
            `WORKBENCH_DELIVERABLE_GATE_BLOCKED: run "${runId}" cannot be accepted while in state "${existing.state}". `
              + `Blocking reasons: ${(existing.gateStatus?.blockingReasons ?? ['Deliverable gates not satisfied.']).join('; ')}`,
          ),
          { code: 'WORKBENCH_DELIVERABLE_GATE_BLOCKED' },
        );
      }
      return emitUpdate(Object.freeze({
        ...existing,
        state: 'accepted' as const,
        updatedAt: new Date().toISOString(),
        revision: existing.revision + 1,
      }));
    },
    discardRun(runId) {
      const existing = runs.get(runId);
      if (!existing) {
        throw new Error(`WORKBENCH_RUN_NOT_FOUND: run "${runId}" does not exist.`);
      }
      return emitUpdate(Object.freeze({
        ...existing,
        state: 'discarded' as const,
        updatedAt: new Date().toISOString(),
        revision: existing.revision + 1,
      }));
    },
  };
  return Object.freeze(controller);
}

export {
  assemblePerPinVisualDiffs,
  type CaptureWorkbenchVisualProofOptions,
  captureWorkbenchVisualProof,
  createPlaywrightProofDriver,
  type PlaywrightLikeBrowser,
  type PlaywrightLikeContext,
  type PlaywrightLikePage,
  STUDIO_PROOF_VIEWPORTS,
  type StudioCapturedPinScreenshot,
  type StudioCapturedViewportScreenshot,
  type StudioProofBrowserDriver,
  type StudioProofContextDriver,
  type StudioProofPageDriver,
  type StudioProofViewport,
  type StudioVisualProofCapture,
} from './playwright-proof.js';
