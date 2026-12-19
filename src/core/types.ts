import type { VerificationEvidence } from './dynamic/evidence';
export type CategoryId = 1 | 2 | 3 | 4 | 5 | 6;

export type CategoryKey =
  | 'soundness_tcb'
  | 'metaprogramming_spec'
  | 'build_packaging'
  | 'semantic_grounding'
  | 'scale_modularity'
  | 'provenance_alignment';

export type GradeStatus = 'Pass' | 'Warn' | 'Fail';
export type HygieneTier = 'Gold' | 'Silver' | 'Bronze';
export type AuthoringParadigm = 'P1' | 'P3' | 'P4' | 'unknown';
export type FindingSeverity = 'fail' | 'warn' | 'info';
export type RemediationPriority = 'P0' | 'P1' | 'P2';
export type RepoSourceKind = 'github-public' | 'github-private' | 'local-zip';

/**
 * Pure in-memory representation of a repository (or local .zip archive)
 * passed into the deterministic static analysis pipeline.
 */
export interface RepoSnapshot {
  sourceKind: RepoSourceKind;
  auditInputSha256?: string;
  maxReadBytes?: number;
  requestedTheorems?: string[];
  owner: string;
  repo: string;
  requestedRef?: string;
  commitSha: string;
  defaultBranch?: string;
  defaultBranchHeadSha?: string;
  subdir?: string;
  companionTexPath?: string;
  arxivId?: string;
  /** All file paths present in the repo tree (POSIX relative paths, no leading slash). */
  allPaths: string[];
  /** Fetched UTF-8 file contents keyed by POSIX relative path. */
  files: Record<string, string>;
  /** Optional external companion .tex files (from arXiv Worker or local dropzone). */
  externalTexFiles?: Record<string, string>;
  /** Optional repository-level license SPDX identifier from GitHub metadata. */
  githubLicenseSpdx?: string | null;
  /** Files that failed to fetch (triggers Incomplete Scan guard). */
  failedFetches?: Array<{ path: string; reason: string }>;
  /** Optional v2 dynamic attestation bridged from GitHub or local CLI JSON. */
  dynamicAttestation?: DynamicAttestationV2;
}

export type DynamicBuildStatus =
  | 'pass'
  | 'fail_build'
  | 'fail_no_default_target'
  | 'fail_packaging'
  | 'fail_missing_local_dep'
  | 'fail_network_dep'
  | 'timeout'
  | 'fail_runner';

export interface DynamicFallbackBuildInfo {
  targets: string[];
  passed: boolean;
  exitCode?: number;
  wallTimeSec?: number;
  builtModulesCount?: number;
  errorSummary?: string;
}

export type DynamicAttestationSource =
  | 'github-sigstore-attestation'
  | 'worker-verified-cache'
  | 'github-check-run'
  | 'repo-artifact'
  | 'uploaded-file';

export type DynamicRunnerEnvironment = 'github-hosted' | 'self-hosted' | 'local';

export interface DynamicTotalizationSample {
  decl: string;
  construct: string;
  type?: string;
}

export interface DynamicTotalizationHazards {
  count: number;
  byConstruct: Record<string, number>;
  samples: DynamicTotalizationSample[];
}

export interface DynamicNoncomputableSample {
  theorem: string;
  constants: string[];
}

export interface DynamicNoncomputableStatements {
  constantCount: number;
  theoremCount: number;
  constants: string[];
  samples: DynamicNoncomputableSample[];
}

export interface DynamicAttestationV2 {
  owner?: string;
  repo?: string;
  effectiveSubdir?: string;
  verificationEvidence?: VerificationEvidence;
  source: DynamicAttestationSource;
  reportSha256?: string;
  toolingCommit?: string;
  sandboxImage?: string;
  rubricVersion?: string;
  builtTheorems?: number;
  auditedNames?: Array<{ name: string; module: string }>;
  schemaVersion: 'cleansheet-dynamic.v2';
  verifierVersion?: string;
  commitSha: string;
  subdir?: string;
  buildStatus?: DynamicBuildStatus;
  buildPassed: boolean;
  builtModulesCount?: number;
  declaredLibs?: string[];
  fallbackBuild?: DynamicFallbackBuildInfo;
  axiomClean: boolean;
  auditedViaFallback?: boolean;
  axiomCheckError?: string;
  checkedTheorems: number;
  targetModulesCount?: number;
  standardAxiomsUsed?: string[];
  axiomProfile?: string;
  constructiveTheorems?: number;
  classicalTheorems?: number;
  standardNonClassicalTheorems?: number;
  unexpectedAxioms: Array<{ theorem: string; axioms: string[] }>;
  sorryAxDetected?: boolean;
  ofReduceBoolDetected?: boolean;
  trustCompilerDetected?: boolean;
  totalizationHazards?: DynamicTotalizationHazards;
  noncomputableStatements?: DynamicNoncomputableStatements;
  wallTimeSec?: number;
  leanToolchain?: string;
  executedAt?: string;
  verifiedWorkflowRef?: string;
  runnerEnvironment?: DynamicRunnerEnvironment;
  checkRunUrl?: string;
  attestationUrl?: string;
  errorSummary?: string;
  trustLevel?: 'verified-gold-eligible' | 'self-reported';
}

export interface DynamicVerificationReportV2 {
  schemaVersion: 'cleansheet-dynamic.v2';
  verifierVersion: string;
  executedAt: string;
  target: {
    owner?: string;
    repo?: string;
    commitSha: string;
    subdir?: string;
    effectiveSubdir?: string;
  };
  environment: {
    networkMode: 'none';
    securityFlags: string[];
    leanToolchain?: string;
    sandboxImage?: string;
    toolingCommit?: string;
    rubricVersion?: string;
    runnerEnvironment?: DynamicRunnerEnvironment;
    workflowRef?: string;
  };
  staticSummary?: {
    tier: HygieneTier;
    ownedLoc: number;
    ownedLeanFiles: number;
    preGatePassed: boolean;
    preGateReasons: string[];
  };
  build: {
    status: DynamicBuildStatus;
    exitCode: number;
    passed: boolean;
    wallTimeSec: number;
    builtModulesCount?: number;
    declaredLibs?: string[];
    fallback?: DynamicFallbackBuildInfo;
    errorSummary?: string;
  };
  axioms: {
    clean: boolean;
    targetModulesCount: number;
    checkedTheorems: number;
    standardAxiomsUsed: string[];
    nonstandardAxiomsDetected: string[];
    axiomProfile?: string;
    constructiveTheorems?: number;
    classicalTheorems?: number;
    standardNonClassicalTheorems?: number;
    sorryAxDetected: boolean;
    ofReduceBoolDetected: boolean;
    trustCompilerDetected: boolean;
    unexpectedAxioms: Array<{ theorem: string; axioms: string[] }>;
    auditedViaFallback?: boolean;
    wallTimeSec?: number;
    error?: string;
  };
  totalizationHazards?: DynamicTotalizationHazards;
  noncomputableStatements?: DynamicNoncomputableStatements;
  comparator?: {
    ran: boolean;
    passed: boolean;
    details?: string;
  };
}

export interface StaticPreGateResult {
  eligible: boolean;
  reasons: string[];
  exceedsCompactCeiling: boolean;
  recommendedFallback?: 'reviewer-fork' | 'local-cli';
  ownedLoc: number;
  compactCeilingLoc: number;
}

export interface ExcludedFileRecord {
  path: string;
  reason: string;
  loc: number;
}

export interface ScopedWorkspace {
  subdirPrefix: string;
  /** Paper-owned .lean files inside scope (excluding vendored/build/scratch). */
  ownedLeanPaths: string[];
  /** Non-owned .lean files excluded by path rules, with reason and LoC if loaded. */
  excludedLeanFiles: ExcludedFileRecord[];
  /** Nearest resolved build/config paths (walking upward from subdir to repo root). */
  leanToolchainPath?: string;
  lakefilePath?: string;
  lakeManifestPath?: string;
  /** Whether build config was inherited from an ancestor directory outside subdir. */
  inheritedRootBuildConfig: boolean;
  /** CI workflow paths (.github/workflows/* and .gitlab-ci.yml). */
  ciWorkflowPaths: string[];
  /** README files (subdir README prioritized, plus root README if distinct). */
  readmePaths: string[];
  /** Dedicated companion scope/correspondence docs (e.g. `SCOPE.md`, `REPRODUCIBILITY.md`, `THEOREMS.md`, `COVERAGE.md`, `AUDIT.md`). */
  companionDocPaths: string[];
  /** License file paths found in scope or root. */
  licensePaths: string[];
  /** Companion .tex paths (in-repo + external). */
  inRepoTexPaths: string[];
  /** Comparator JSON configuration paths (e.g. `comparator.json`, `Comparator/*.json`). */
  comparatorConfigPaths: string[];
  hasBlueprintDir: boolean;
  hasChallengeFile: boolean;
  hasSolutionFile: boolean;
}

export interface CodeMatch {
  path: string;
  line: number;
  snippet: string;
  inNonLibraryPath?: boolean;
  inAuditScript?: boolean;
  standaloneCliUnsafeMain?: boolean;
}

export interface LeanFileScanCounts {
  sorry: number;
  sorry_ax: number;
  admit: number;
  custom_axiom: number;
  native_decide: number;
  unsafe_or_impl_by: number;
  eval_cmd: number;
  print_axioms: number;
  collect_axioms: number;
  metaprog_override: number;
  benign_notation: number;
  high_risk_metaprog: number;
  blueprint_attr: number;
  theorem_decl: number;
  def_decl: number;
  mathlib_import: number;
  non_vacuity_example: number;
  loc_nonempty: number;
  loc_code: number;
}

export interface SoundnessSignals {
  sorryHits: CodeMatch[];
  /** Intentional `sorry` stubs in a verified P4 `Challenge.lean` paired with a clean `Solution.lean`. */
  p4ChallengeSorryHits: CodeMatch[];
  sorryAxHits: CodeMatch[];
  admitHits: CodeMatch[];
  customAxiomHits: CodeMatch[];
  nativeDecideHits: CodeMatch[];
  printAxiomsHits: CodeMatch[];
  collectAxiomsHits: CodeMatch[];
  hasDedicatedAxiomsFile: boolean;
  allCustomAxiomsInDedicatedFile: boolean;
  hasAuditScript: boolean;
}

export interface MetaprogSignals {
  unsafeHits: CodeMatch[];
  evalHits: CodeMatch[];
  sourceInputs: Array<CodeMatch & { affectsGrade: boolean; message: string }>;
  highRiskMetaprogHits: CodeMatch[];
  benignNotationHits: CodeMatch[];
  hasPinnedSpecPair: boolean;
  hasSpecModule: boolean;
  hasComparatorConfig: boolean;
}

export interface RelativeDepHit {
  sourcePath: string;
  depPath: string;
  line?: number;
  escapesRepoRoot: boolean;
  missingInTree: boolean;
}

export interface ThirdPartyManifestDep {
  name: string;
  url: string;
  rev?: string;
  scope?: string;
  inherited?: boolean;
}

export interface PackagingSignals {
  hasLeanToolchain: boolean;
  leanToolchainRaw?: string;
  leanToolchainValid: boolean;
  leanToolchainIsNightly: boolean;
  hasLakefile: boolean;
  lakefileKind?: 'toml' | 'lean';
  /** Directory containing the resolved Lake package (`""` if repo root). */
  packageDir?: string;
  lakeManifestPath?: string;
  declaredLibRoots: string[];
  hasDefaultTarget: boolean;
  hasExternalRequires: boolean;
  hasMathlibDep: boolean;
  hasLakeManifest: boolean;
  lakeManifestValidJson: boolean;
  lakeManifestHasUnpinnedRev: boolean;
  lakeManifestWaivedZeroDep: boolean;
  thirdPartyManifestDeps: ThirdPartyManifestDep[];
  escapingOrMissingRelativeDeps: RelativeDepHit[];
  internalRelativeDeps: RelativeDepHit[];
  ciSignals: string[];
  hasCiBuild: boolean;
  hasCiAuditCheck: boolean;
  /** Parsed Comparator JSON specs (from `comparator.json` / `Comparator/*.json`). */
  comparatorSpecs: Array<{
    path: string;
    challengeModule?: string;
    solutionModule?: string;
    theoremNames: string[];
  }>;
}

export type TotalizationHazardKind =
  | 'division'
  | 'inverse'
  | 'nat_subtraction'
  | 'real_log_sqrt'
  | 'ennreal_to_real'
  | 'inf_sup'
  | 'lim_under'
  | 'tsum'
  | 'integral'
  | 'cond_exp'
  | 'deriv'
  | 'inv_fun';

export interface TotalizationHazardHit extends CodeMatch {
  kind: TotalizationHazardKind;
}

export interface TotalizationHazardSummary {
  totalHits: number;
  byKind: Partial<Record<TotalizationHazardKind, number>>;
  samples: TotalizationHazardHit[];
}

export interface SemanticsSignals {
  mathlibImportFiles: number;
  operationalCoreModel: boolean;
  theoremCount: number;
  defCount: number;
  nonVacuityWitnessCount: number;
  witnessCandidate?: { path: string; line: number; name: string };
  blueprintAttrCount: number;
  hasBlueprintDir: boolean;
  authoringParadigm: AuthoringParadigm;
  theoremLocations?: Array<{ name: string; path: string }>;
  sampleTheoremNames: string[];
  totalizationHazards: TotalizationHazardSummary;
}

export interface ScaleSignals {
  ownedLeanFiles: number;
  ownedLoc: number;
  ownedCodeLoc: number;
  excludedLeanFiles: number;
  excludedLoc: number;
  largestFilePath?: string;
  largestFileLoc: number;
  avgLocPerTheorem: number | null;
  hasCompactSpecModule: boolean;
  compactSpecModulePath?: string;
  exceedsCompactCeiling: boolean;
  exceedsBloatThreshold: boolean;
}

export interface LatexSignals {
  texFileCount: number;
  inputleannode: number;
  lean_macro: number;
  blueprint_uses: number;
  leanblueprint_pkg: number;
  theorem_envs: number;
  agent_tools: string[];
}

export interface ProvenanceSignals {
  unresolvedTable?: { path: string; line: number };
  mapping?: { path: string; line: number; item: string; declaration: { name: string; path: string; line: number } };
  /** Distinct theorem entries mapped in README/companion docs, in document order. */
  mappedTheorems?: string[];
  hasReadme: boolean;
  companionDocPaths: string[];
  hasCorrespondenceTable: boolean;
  hasScopeNote: boolean;
  hasAiDisclosureInReadme: boolean;
  readmeDisclosesAxioms: boolean;
  hasLicense: boolean;
  licenseSpdx?: string;
  latex?: LatexSignals;
}

export interface AxiomAuditTargetSummary {
  resolved: string[];
  unresolved: string[];
}

export interface ExtractedSignals {
  axiomAuditTemplate: string;
  axiomAuditTargets?: AxiomAuditTargetSummary;
  packageEvidence?: import('./scanners/package-evidence').PackageEvidence;
  soundness: SoundnessSignals;
  metaprog: MetaprogSignals;
  packaging: PackagingSignals;
  semantics: SemanticsSignals;
  scale: ScaleSignals;
  provenance: ProvenanceSignals;
}

export interface Finding {
  ruleId: string;
  severity: FindingSeverity;
  message: string;
  path?: string;
  line?: number;
  snippet?: string;
  githubUrl?: string;
}

export interface CategoryVerdict {
  id: CategoryId;
  key: CategoryKey;
  title: string;
  status: GradeStatus;
  surveyModes: string[];
  metrics: Record<string, number | boolean | string | null>;
  findings: Finding[];
}

export interface RemediationTemplate {
  filename?: string;
  language: 'lean' | 'yaml' | 'markdown' | 'text';
  content: string;
}

export interface RemediationItem {
  id: string;
  priority: RemediationPriority;
  categoryId: CategoryId;
  title: string;
  summary: string;
  affectedLocations?: Array<{ path: string; line?: number; githubUrl?: string }>;
  template?: RemediationTemplate;
}

export interface ScorecardReportV1 {
  schemaVersion: 'cleansheet-report.v1';
  rubricVersion: '1.0.0' | '1.1.0' | '1.2.0';
  toolVersion: string;
  generatedAt: string;

  target: {
    sourceKind: RepoSourceKind;
    auditInputSha256?: string;
    maxReadBytes?: number;
    owner: string;
    repo: string;
    requestedRef?: string;
    commitSha: string;
    defaultBranch?: string;
    defaultBranchHeadSha?: string;
    /** Legacy name. True indicates a different tip without ancestry inference. */
    isBehindDefaultBranchHead: boolean;
    subdir?: string;
    companionTexPath?: string;
    arxivId?: string;
    permalink?: string;
  };

  summary: {
    tier: HygieneTier;
    verificationScope: 'static' | 'dynamic-verified';
    badgeLabel: string;
    incompleteScan: boolean;
    failedFetchCount: number;
    /** Optional for reports written before coverage details were exported. */
    scannedLeanFiles?: number;
    skippedFiles?: Array<{ path: string; reason: string }>;
    goldEvidence: string[];
    /** Recorded by the rubric for new scorecards. */
    decisionReasons?: string[];
    leanToolchain?: string;
    authoringParadigm: AuthoringParadigm;
    operationalCoreModel: boolean;
    ownedLeanFiles: number;
    ownedLoc: number;
    excludedLoc: number;
    theoremCount: number;
    theoremLocations?: Array<{ name: string; path: string }>;
    defCount: number;
  };

  categories: CategoryVerdict[];
  /** Generated Lean source for explicitly selected declarations. This is not execution evidence. */
  requestedAxiomAudit?: string;
  /** Summary of explicitly requested theorem targets that resolved vs. could not be resolved. */
  requestedAxiomAuditTargets?: AxiomAuditTargetSummary;
  remediation: RemediationItem[];
  dynamicAttestation?: DynamicAttestationV2;
}
