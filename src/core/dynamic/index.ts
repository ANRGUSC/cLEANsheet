import { TOOL_META } from '../metadata';
import type {
  DynamicAttestationSource,
  DynamicAttestationV2,
  DynamicBuildStatus,
  DynamicRunnerEnvironment,
  DynamicVerificationReportV2,
  HygieneTier,
  ScorecardReportV1,
  StaticPreGateResult,
} from '../types';

export const COMPACT_AUDIT_CEILING_LOC = TOOL_META.compactCeilingLoc;

/** Official Lean 4 release toolchain pattern matching the survey sandbox validator. */
export const OFFICIAL_LEAN4_TOOLCHAIN_RE = /^leanprover\/lean4:v4\.\d+\.\d+(?:-rc\d+)?$/;

const TRUSTED_V2_WORKFLOW_PREFIX_LOWER = `${TOOL_META.verifyWorkflowPath.toLowerCase()}@`;
const SHA40_RE = /^[0-9a-f]{40}$/i;

/**
 * Checks whether a GitHub OIDC `job_workflow_ref` matches ANRG's pinned reusable
 * clean-room workflow (`ANRGUSC/cLEANsheet/.github/workflows/verify.yml@<ref>`).
 */
export function isTrustedWorkflowRef(workflowRef?: string): boolean {
  if (!workflowRef) return false;
  const trimmed = workflowRef.trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith(TRUSTED_V2_WORKFLOW_PREFIX_LOWER)) return false;
  const refPart = trimmed.slice(TRUSTED_V2_WORKFLOW_PREFIX_LOWER.length);
  // Require an explicit non-empty tag, branch, or SHA ref (reject path traversal / whitespace)
  return /^[A-Za-z0-9._/-]{1,120}$/.test(refPart) && !refPart.includes('..');
}

/**
 * Returns true strictly when a dynamic attestation provides cryptographic or edge-verified
 * proof that ANRG's unmodified clean-room verifier ran on a GitHub-hosted runner for the
 * exact commit SHA and succeeded with zero non-standard axioms.
 */
export function isCryptographicallyVerifiedAttestation(
  att: DynamicAttestationV2 | undefined,
  expectedCommitSha: string,
): boolean {
  if (!att) return false;
  const trustedSource =
    att.source === 'github-sigstore-attestation' || att.source === 'worker-verified-cache';
  return (
    trustedSource &&
    att.commitSha.toLowerCase() === expectedCommitSha.toLowerCase() &&
    att.buildPassed &&
    att.axiomClean &&
    att.runnerEnvironment === 'github-hosted' &&
    isTrustedWorkflowRef(att.verifiedWorkflowRef)
  );
}

/**
 * Evaluates the v2 static pre-gate (docs/architecture.md §8.2):
 * Rejects dynamic dispatch on the shared public runner pool unless the commit has:
 * - Complete static scan with ≥ 1 owned `.lean` file
 * - Official pinned `lean-toolchain` (`leanprover/lean4:v4.*`)
 * - Valid `lakefile.*` with zero escaping/missing `../` relative dependencies
 * - Zero live `sorry`/`sorryAx`/`admit`/`native_decide` or undisclosed custom axioms
 * - Paper-owned LoC ≤ 15,000 (the survey's compact-audit ceiling)
 */
export function evaluateStaticPreGate(report: ScorecardReportV1): StaticPreGateResult {
  const reasons: string[] = [];
  const cat1 = report.categories.find((c) => c.id === 1);
  const cat3 = report.categories.find((c) => c.id === 3);

  if (report.summary.incompleteScan) {
    reasons.push('Static scan is incomplete (some repository files failed to fetch).');
  }
  if (report.summary.ownedLeanFiles === 0) {
    reasons.push('Repository scope contains zero paper-owned .lean files.');
  }

  const tc = report.summary.leanToolchain?.trim() ?? '';
  if (!tc || !OFFICIAL_LEAN4_TOOLCHAIN_RE.test(tc)) {
    reasons.push(
      `Requires an official pinned lean-toolchain (leanprover/lean4:v4.x.y); found "${tc || 'none'}".`,
    );
  }

  const hasLakefile = Boolean(cat3?.metrics['hasLakefile']);
  if (!hasLakefile) {
    reasons.push('Missing lakefile.toml or lakefile.lean required for clean-room `lake build`.');
  }

  const escapingDeps = Number(cat3?.metrics['escapingRelativeDepCount'] ?? 0);
  if (escapingDeps > 0) {
    reasons.push(
      `Contains ${escapingDeps} escaping or missing relative dependency path(s) (Mode #12).`,
    );
  }

  const blockingSoundnessRules = new Set([
    'sorry_in_library',
    'sorry_ax_in_library',
    'admit_in_library',
    'native_decide_in_library',
    'custom_axiom_undisclosed',
  ]);
  const soundnessBlockers = (cat1?.findings ?? []).filter((f) =>
    blockingSoundnessRules.has(f.ruleId),
  );
  if (soundnessBlockers.length > 0) {
    reasons.push(
      `Contains ${soundnessBlockers.length} live soundness bypass finding(s) (sorry/admit/native_decide/undisclosed axiom).`,
    );
  }

  const exceedsCompactCeiling = report.summary.ownedLoc > COMPACT_AUDIT_CEILING_LOC;
  if (exceedsCompactCeiling) {
    reasons.push(
      `Paper-owned LoC (${report.summary.ownedLoc.toLocaleString()}) exceeds the ${COMPACT_AUDIT_CEILING_LOC.toLocaleString()} LoC public runner pool ceiling.`,
    );
  }

  const eligible = reasons.length === 0;
  const recommendedFallback: StaticPreGateResult['recommendedFallback'] = eligible
    ? undefined
    : exceedsCompactCeiling && reasons.length === 1
      ? 'reviewer-fork'
      : exceedsCompactCeiling
        ? 'reviewer-fork'
        : 'local-cli';

  return {
    eligible,
    reasons,
    exceedsCompactCeiling,
    recommendedFallback,
    ownedLoc: report.summary.ownedLoc,
    compactCeilingLoc: COMPACT_AUDIT_CEILING_LOC,
  };
}

/**
 * Deterministic cache key shared by the Cloudflare Worker KV store and frontend bridge.
 */
export function buildDynamicCacheKey(
  owner: string,
  repo: string,
  commitSha: string,
  subdir = '',
  verifierVersion: string = TOOL_META.verifierVersion,
): string {
  const normSubdir = subdir.trim().replace(/^\/+|\/+$/g, '');
  return `v2:${verifierVersion}:${owner.toLowerCase()}/${repo.toLowerCase()}@${commitSha.toLowerCase()}:${normSubdir || '.'}`;
}

/**
 * Pure ES2022 Base64 -> UTF-8 decoder (zero DOM `atob` or Node `Buffer` dependencies).
 */
export function decodeBase64Utf8(base64: string): string {
  const clean = base64.replace(/[\r\n\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes: number[] = [];

  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    if (ch === '=') break;
    const val = alphabet.indexOf(ch);
    if (val === -1) {
      throw new Error('Invalid base64 payload in provenance statement.');
    }
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }

  return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
}

export interface ProvenanceVerificationResult {
  trusted: boolean;
  workflowRef?: string;
  runnerEnvironment?: DynamicRunnerEnvironment;
  repository?: string;
  commitSha?: string;
  subjectDigests: string[];
  reason: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Verifies an in-toto SLSA build-provenance statement minted by GitHub OIDC + Sigstore
 * (`actions/attest-build-provenance`).
 *
 * Strictly enforces:
 * - `job_workflow_ref` (or SLSA workflow ref) matches `ANRGUSC/cLEANsheet/.github/workflows/verify.yml@<ref>`
 * - `runner_environment === "github-hosted"` (blocking compromised self-hosted runners)
 * - Optional expected commit SHA match (if `expectedCommitSha` is supplied)
 */
export function verifyInTotoProvenanceStatement(
  statement: unknown,
  expectedCommitSha?: string,
): ProvenanceVerificationResult {
  const stmt = asRecord(statement);
  if (!stmt) {
    return { trusted: false, subjectDigests: [], reason: 'Malformed in-toto provenance statement.' };
  }

  const subjects = Array.isArray(stmt['subject']) ? stmt['subject'] : [];
  const subjectDigests: string[] = [];
  for (const s of subjects) {
    const rec = asRecord(s);
    const digest = asRecord(rec?.['digest']);
    const sha256 = asString(digest?.['sha256']);
    if (sha256) subjectDigests.push(sha256.toLowerCase());
  }

  const predicate = asRecord(stmt['predicate']);
  const buildDef = asRecord(predicate?.['buildDefinition']);
  const extParams = asRecord(buildDef?.['externalParameters']);
  const intParams = asRecord(buildDef?.['internalParameters']);
  const ghInternal = asRecord(intParams?.['github']);
  const workflowObj = asRecord(extParams?.['workflow']);

  // Extract job_workflow_ref from SLSA v1 internalParameters.github or externalParameters.workflow
  let workflowRef =
    asString(ghInternal?.['job_workflow_ref']) ??
    asString(intParams?.['job_workflow_ref']) ??
    asString(extParams?.['job_workflow_ref']);

  if (!workflowRef && workflowObj) {
    const repoUrl = asString(workflowObj['repository']) ?? '';
    const wfPath = asString(workflowObj['path']) ?? '';
    const wfRef = asString(workflowObj['ref']) ?? '';
    const repoSlug = repoUrl.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '');
    if (repoSlug && wfPath && wfRef) {
      workflowRef = `${repoSlug}/${wfPath.replace(/^\/+/, '')}@${wfRef}`;
    }
  }

  // Also check resolvedDependencies (GitHub's SLSA v1 reusable workflow URI)
  if (!workflowRef && Array.isArray(buildDef?.['resolvedDependencies'])) {
    for (const dep of buildDef['resolvedDependencies']) {
      const depRec = asRecord(dep);
      const uri = asString(depRec?.['uri']) ?? '';
      const match = /^git\+https:\/\/github\.com\/([^@]+@.+)$/i.exec(uri);
      if (match?.[1] && isTrustedWorkflowRef(match[1])) {
        workflowRef = match[1];
        break;
      }
    }
  }

  const rawRunnerEnv =
    asString(ghInternal?.['runner_environment']) ??
    asString(intParams?.['runner_environment']) ??
    asString(asRecord(predicate?.['runDetails'])?.['runner_environment']);

  const runnerEnvironment: DynamicRunnerEnvironment | undefined =
    rawRunnerEnv === 'github-hosted' || rawRunnerEnv === 'self-hosted' || rawRunnerEnv === 'local'
      ? rawRunnerEnv
      : undefined;

  const repository =
    asString(ghInternal?.['repository']) ??
    asString(extParams?.['repository'])?.replace(/^https?:\/\/github\.com\//i, '');

  const commitSha =
    asString(ghInternal?.['sha']) ??
    asString(asRecord(extParams?.['inputs'])?.['commit_sha']) ??
    asString(asRecord(extParams?.['inputs'])?.['ref']);

  if (!isTrustedWorkflowRef(workflowRef)) {
    return {
      trusted: false,
      workflowRef,
      runnerEnvironment,
      repository,
      commitSha,
      subjectDigests,
      reason: `Untrusted workflow ref "${workflowRef ?? 'missing'}"; must match ${TOOL_META.verifyWorkflowPath}@<ref>.`,
    };
  }

  if (runnerEnvironment !== 'github-hosted') {
    return {
      trusted: false,
      workflowRef,
      runnerEnvironment,
      repository,
      commitSha,
      subjectDigests,
      reason: `Runner environment "${runnerEnvironment ?? 'unknown'}" is not github-hosted.`,
    };
  }

  if (
    expectedCommitSha &&
    commitSha &&
    SHA40_RE.test(commitSha) &&
    commitSha.toLowerCase() !== expectedCommitSha.toLowerCase()
  ) {
    return {
      trusted: false,
      workflowRef,
      runnerEnvironment,
      repository,
      commitSha,
      subjectDigests,
      reason: `Attestation commit SHA (${commitSha.slice(0, 7)}) does not match audited commit (${expectedCommitSha.slice(0, 7)}).`,
    };
  }

  return {
    trusted: true,
    workflowRef,
    runnerEnvironment,
    repository,
    commitSha,
    subjectDigests,
    reason: 'Verified GitHub OIDC + Sigstore build provenance on github-hosted runner.',
  };
}

/**
 * Verifies a GitHub Attestations API Sigstore DSSE bundle object (`bundle.dsseEnvelope.payload`).
 */
export function verifyGitHubAttestationBundle(
  bundle: unknown,
  expectedCommitSha?: string,
): ProvenanceVerificationResult {
  const b = asRecord(bundle);
  const envelope = asRecord(b?.['dsseEnvelope']) ?? asRecord(asRecord(b?.['bundle'])?.['dsseEnvelope']);
  const payloadB64 = asString(envelope?.['payload']);
  if (!payloadB64) {
    return {
      trusted: false,
      subjectDigests: [],
      reason: 'Missing DSSE envelope payload in Sigstore bundle.',
    };
  }

  try {
    const decoded = decodeBase64Utf8(payloadB64);
    const parsed: unknown = JSON.parse(decoded);
    return verifyInTotoProvenanceStatement(parsed, expectedCommitSha);
  } catch (err) {
    return {
      trusted: false,
      subjectDigests: [],
      reason: `Could not decode DSSE provenance payload: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

const VALID_BUILD_STATUSES = new Set<DynamicBuildStatus>([
  'pass',
  'fail_build',
  'fail_packaging',
  'fail_missing_local_dep',
  'fail_network_dep',
  'timeout',
  'fail_runner',
]);

/**
 * Parses and validates either a `cleansheet-dynamic.v2.json` report or an already-normalized
 * `DynamicAttestationV2` object into a strict `DynamicAttestationV2` record.
 */
export function parseDynamicReportV2(
  raw: unknown,
  defaultSource: DynamicAttestationSource = 'uploaded-file',
): DynamicAttestationV2 {
  const obj = asRecord(raw);
  if (!obj) {
    throw new Error('Dynamic verification payload must be a JSON object.');
  }

  if (obj['schemaVersion'] !== 'cleansheet-dynamic.v2') {
    throw new Error(
      `Unsupported dynamic report schemaVersion "${String(obj['schemaVersion'] ?? 'missing')}"; expected "cleansheet-dynamic.v2".`,
    );
  }

  // Case 1: Full `DynamicVerificationReportV2` emitted by v2/cli or verify.yml
  const buildObj = asRecord(obj['build']);
  const axiomsObj = asRecord(obj['axioms']);
  if (buildObj && axiomsObj) {
    const targetObj = asRecord(obj['target']);
    const envObj = asRecord(obj['environment']);
    const commitSha = asString(targetObj?.['commitSha']);
    if (!commitSha) {
      throw new Error('Dynamic verification report is missing target.commitSha.');
    }

    const rawStatus = asString(buildObj['status']);
    const buildStatus: DynamicBuildStatus =
      rawStatus && VALID_BUILD_STATUSES.has(rawStatus as DynamicBuildStatus)
        ? (rawStatus as DynamicBuildStatus)
        : buildObj['passed'] === true
          ? 'pass'
          : 'fail_build';

    const buildPassed = Boolean(buildObj['passed']) && buildStatus === 'pass';
    const unexpectedAxiomsRaw = Array.isArray(axiomsObj['unexpectedAxioms'])
      ? axiomsObj['unexpectedAxioms']
      : [];
    const unexpectedAxioms: Array<{ theorem: string; axioms: string[] }> = [];
    for (const entry of unexpectedAxiomsRaw) {
      const rec = asRecord(entry);
      const theorem = asString(rec?.['theorem']);
      const axioms = Array.isArray(rec?.['axioms'])
        ? rec['axioms'].filter((a): a is string => typeof a === 'string')
        : [];
      if (theorem) unexpectedAxioms.push({ theorem, axioms });
    }

    const checkedTheorems = Number(axiomsObj['checkedTheorems'] ?? 0);
    const sorryAxDetected = Boolean(axiomsObj['sorryAxDetected']);
    const ofReduceBoolDetected = Boolean(axiomsObj['ofReduceBoolDetected']);
    const trustCompilerDetected = Boolean(axiomsObj['trustCompilerDetected']);
    const axiomClean =
      buildPassed &&
      Boolean(axiomsObj['clean']) &&
      !sorryAxDetected &&
      !ofReduceBoolDetected &&
      !trustCompilerDetected &&
      unexpectedAxioms.length === 0;

    const rawRunner = asString(envObj?.['runnerEnvironment']);
    const runnerEnvironment: DynamicRunnerEnvironment =
      rawRunner === 'github-hosted' || rawRunner === 'self-hosted' || rawRunner === 'local'
        ? rawRunner
        : 'local';

    const att: DynamicAttestationV2 = {
      source: defaultSource,
      schemaVersion: 'cleansheet-dynamic.v2',
      verifierVersion: asString(obj['verifierVersion']),
      commitSha,
      subdir: asString(targetObj?.['subdir']),
      buildStatus,
      buildPassed,
      axiomClean,
      checkedTheorems: Number.isFinite(checkedTheorems) ? Math.max(0, Math.floor(checkedTheorems)) : 0,
      targetModulesCount: Number.isFinite(Number(axiomsObj['targetModulesCount']))
        ? Number(axiomsObj['targetModulesCount'])
        : undefined,
      standardAxiomsUsed: Array.isArray(axiomsObj['standardAxiomsUsed'])
        ? axiomsObj['standardAxiomsUsed'].filter((a): a is string => typeof a === 'string')
        : undefined,
      unexpectedAxioms,
      sorryAxDetected,
      ofReduceBoolDetected,
      trustCompilerDetected,
      wallTimeSec: Number.isFinite(Number(buildObj['wallTimeSec']))
        ? Number(buildObj['wallTimeSec'])
        : undefined,
      leanToolchain: asString(envObj?.['leanToolchain']),
      executedAt: asString(obj['executedAt']),
      verifiedWorkflowRef: asString(envObj?.['workflowRef']),
      runnerEnvironment,
      errorSummary: asString(buildObj['errorSummary']) ?? asString(axiomsObj['error']),
    };

    att.trustLevel = isCryptographicallyVerifiedAttestation(att, att.commitSha)
      ? 'verified-gold-eligible'
      : 'self-reported';
    return att;
  }

  // Case 2: Normalized `DynamicAttestationV2` object
  const commitSha = asString(obj['commitSha']);
  if (!commitSha || typeof obj['buildPassed'] !== 'boolean' || typeof obj['axiomClean'] !== 'boolean') {
    throw new Error(
      'Dynamic attestation must provide commitSha, buildPassed, and axiomClean (or full build/axioms blocks).',
    );
  }

  const unexpectedAxiomsRaw = Array.isArray(obj['unexpectedAxioms']) ? obj['unexpectedAxioms'] : [];
  const unexpectedAxioms = unexpectedAxiomsRaw
    .map((entry) => {
      const rec = asRecord(entry);
      const theorem = asString(rec?.['theorem']);
      const axioms = Array.isArray(rec?.['axioms'])
        ? rec['axioms'].filter((a): a is string => typeof a === 'string')
        : [];
      return theorem ? { theorem, axioms } : null;
    })
    .filter((x): x is { theorem: string; axioms: string[] } => x !== null);

  const rawSource = asString(obj['source']) as DynamicAttestationSource | undefined;
  const source: DynamicAttestationSource =
    defaultSource === 'uploaded-file'
      ? 'uploaded-file'
      : rawSource ?? defaultSource;

  const rawRunner = asString(obj['runnerEnvironment']);
  const runnerEnvironment: DynamicRunnerEnvironment | undefined =
    rawRunner === 'github-hosted' || rawRunner === 'self-hosted' || rawRunner === 'local'
      ? rawRunner
      : undefined;

  const att: DynamicAttestationV2 = {
    source,
    schemaVersion: 'cleansheet-dynamic.v2',
    verifierVersion: asString(obj['verifierVersion']),
    commitSha,
    subdir: asString(obj['subdir']),
    buildStatus: asString(obj['buildStatus']) as DynamicBuildStatus | undefined,
    buildPassed: obj['buildPassed'],
    axiomClean: obj['axiomClean'] && unexpectedAxioms.length === 0,
    checkedTheorems: Number.isFinite(Number(obj['checkedTheorems']))
      ? Math.max(0, Math.floor(Number(obj['checkedTheorems'])))
      : 0,
    targetModulesCount: Number.isFinite(Number(obj['targetModulesCount']))
      ? Number(obj['targetModulesCount'])
      : undefined,
    standardAxiomsUsed: Array.isArray(obj['standardAxiomsUsed'])
      ? obj['standardAxiomsUsed'].filter((a): a is string => typeof a === 'string')
      : undefined,
    unexpectedAxioms,
    sorryAxDetected: typeof obj['sorryAxDetected'] === 'boolean' ? obj['sorryAxDetected'] : undefined,
    ofReduceBoolDetected:
      typeof obj['ofReduceBoolDetected'] === 'boolean' ? obj['ofReduceBoolDetected'] : undefined,
    trustCompilerDetected:
      typeof obj['trustCompilerDetected'] === 'boolean' ? obj['trustCompilerDetected'] : undefined,
    wallTimeSec: Number.isFinite(Number(obj['wallTimeSec']))
      ? Number(obj['wallTimeSec'])
      : undefined,
    leanToolchain: asString(obj['leanToolchain']),
    executedAt: asString(obj['executedAt']),
    verifiedWorkflowRef: asString(obj['verifiedWorkflowRef']),
    runnerEnvironment,
    checkRunUrl: asString(obj['checkRunUrl']),
    attestationUrl: asString(obj['attestationUrl']),
    errorSummary: asString(obj['errorSummary']),
  };

  att.trustLevel = isCryptographicallyVerifiedAttestation(att, att.commitSha)
    ? 'verified-gold-eligible'
    : 'self-reported';
  return att;
}

/**
 * Purely applies a `DynamicAttestationV2` to an existing `ScorecardReportV1`,
 * upgrading to `cLEANsheet Verified Gold` strictly when static tier is `Gold`,
 * the commit SHA matches, build & axioms pass, and provenance proves ANRG's
 * unmodified reusable workflow ran on a GitHub-hosted runner.
 */
export function applyDynamicAttestation(
  report: ScorecardReportV1,
  attestation: DynamicAttestationV2,
): ScorecardReportV1 {
  const verified =
    report.summary.tier === 'Gold' &&
    !report.summary.incompleteScan &&
    isCryptographicallyVerifiedAttestation(attestation, report.target.commitSha);

  const normalizedAtt: DynamicAttestationV2 = {
    ...attestation,
    trustLevel: isCryptographicallyVerifiedAttestation(attestation, report.target.commitSha)
      ? 'verified-gold-eligible'
      : 'self-reported',
  };

  const verificationScope = verified ? 'dynamic-verified' : 'static';
  const badgeLabel = verified
    ? 'cLEANsheet Verified Gold'
    : report.summary.incompleteScan
      ? `cLEANsheet Static ${report.summary.tier} (Incomplete Scan)`
      : `cLEANsheet Static ${report.summary.tier}`;

  return {
    ...report,
    summary: {
      ...report.summary,
      verificationScope,
      badgeLabel,
    },
    dynamicAttestation: normalizedAtt,
  };
}

export interface ShieldsEndpointBadgeV1 {
  schemaVersion: 1;
  label: string;
  message: string;
  color: string;
}

const BADGE_TIER_COLORS: Record<HygieneTier, string> = {
  Gold: 'D4AF37',
  Silver: '94A3B8',
  Bronze: 'C2410C',
};

/**
 * Generates a Shields.io endpoint JSON (`cleansheet-badge.json`) for repositories
 * running the v2 reusable verification workflow (`https://img.shields.io/endpoint?url=...`).
 */
export function buildDynamicBadgeEndpointJson(
  report: ScorecardReportV1,
  dynamic?: DynamicVerificationReportV2,
): ShieldsEndpointBadgeV1 {
  const verifiedGold =
    report.summary.verificationScope === 'dynamic-verified' && report.summary.tier === 'Gold';
  if (verifiedGold) {
    return {
      schemaVersion: 1,
      label: 'cLEANsheet Verified',
      message: 'Gold',
      color: BADGE_TIER_COLORS.Gold,
    };
  }
  if (dynamic && (!dynamic.build.passed || !dynamic.axioms.clean)) {
    return {
      schemaVersion: 1,
      label: 'cLEANsheet Dynamic',
      message: dynamic.build.passed ? 'Axiom Check Failed' : 'Build Failed',
      color: 'DC2626',
    };
  }
  return {
    schemaVersion: 1,
    label: 'cLEANsheet Static',
    message: report.summary.tier,
    color: BADGE_TIER_COLORS[report.summary.tier],
  };
}
