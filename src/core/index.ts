import { TOOL_META } from './metadata';
import { buildPermalink } from './export';
import { buildRemediationPlan } from './remediation';
import { evaluateRubric } from './rubric';
import { extractAllSignals } from './scanners';
import { resolveScopedWorkspace } from './scope';
import type { RepoSnapshot, ScorecardReportV1 } from './types';

export * from './types';
export * from './metadata';
export * from './lexer/lean';
export * from './lexer/latex';
export * from './scope';
export * from './scanners';
export * from './rubric';
export * from './remediation';
export * from './export';
export * from './dynamic';

/**
 * Runs the full deterministic cLEANsheet v1 static hygiene analysis pipeline
 * on a pure in-memory `RepoSnapshot`.
 */
export function analyzeSnapshot(
  snapshot: RepoSnapshot,
  generatedAt: string = new Date().toISOString(),
): ScorecardReportV1 {
  const workspace = resolveScopedWorkspace(snapshot);
  const signals = extractAllSignals(snapshot, workspace);
  const evaluation = evaluateRubric(snapshot, signals);
  const remediation = buildRemediationPlan(
    snapshot,
    signals,
    evaluation.categories,
    evaluation.goldEvidence.length > 0,
  );
  const permalink = buildPermalink(snapshot);

  const isBehindDefaultBranchHead = Boolean(
    snapshot.defaultBranchHeadSha &&
      snapshot.defaultBranchHeadSha !== snapshot.commitSha,
  );

  return {
    schemaVersion: TOOL_META.schemaVersion,
    rubricVersion: TOOL_META.rubricVersion,
    toolVersion: TOOL_META.version,
    generatedAt,
    target: {
      sourceKind: snapshot.sourceKind,
      owner: snapshot.owner,
      repo: snapshot.repo,
      requestedRef: snapshot.requestedRef,
      commitSha: snapshot.commitSha,
      defaultBranch: snapshot.defaultBranch,
      defaultBranchHeadSha: snapshot.defaultBranchHeadSha,
      isBehindDefaultBranchHead,
      subdir: snapshot.subdir,
      companionTexPath: snapshot.companionTexPath,
      arxivId: snapshot.arxivId,
      permalink,
    },
    summary: {
      tier: evaluation.tier,
      verificationScope: evaluation.verificationScope,
      badgeLabel: evaluation.badgeLabel,
      incompleteScan: evaluation.incompleteScan,
      failedFetchCount: snapshot.failedFetches?.length ?? 0,
      goldEvidence: evaluation.goldEvidence,
      decisionReasons: evaluation.decisionReasons,
      leanToolchain: signals.packaging.leanToolchainRaw,
      authoringParadigm: signals.semantics.authoringParadigm,
      operationalCoreModel: signals.semantics.operationalCoreModel,
      ownedLeanFiles: signals.scale.ownedLeanFiles,
      ownedLoc: signals.scale.ownedLoc,
      excludedLoc: signals.scale.excludedLoc,
      theoremCount: signals.semantics.theoremCount,
      defCount: signals.semantics.defCount,
    },
    categories: evaluation.categories,
    remediation,
    dynamicAttestation: snapshot.dynamicAttestation,
  };
}
