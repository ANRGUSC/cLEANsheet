import { isCryptographicallyVerifiedAttestation } from '../dynamic';
import { checkerCommand } from '../scanners/package-evidence';
import { TOTALIZATION_HAZARD_META } from '../lexer/lean';
import { GRADING_CATEGORIES } from '../metadata';
import type {
  CategoryVerdict,
  CodeMatch,
  ExtractedSignals,
  Finding,
  GradeStatus,
  HygieneTier,
  RepoSnapshot,
  TotalizationHazardKind,
} from '../types';

export function buildGithubBlobUrl(
  snapshot: RepoSnapshot,
  path: string,
  line?: number,
): string | undefined {
  if (snapshot.sourceKind === 'local-zip' || !snapshot.owner || !snapshot.repo) {
    return undefined;
  }
  const encodedPath = path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const base = `https://github.com/${encodeURIComponent(snapshot.owner)}/${encodeURIComponent(snapshot.repo)}/blob/${encodeURIComponent(snapshot.commitSha)}/${encodedPath}`;
  return line ? `${base}#L${line}` : base;
}

function matchToFinding(
  snapshot: RepoSnapshot,
  ruleId: string,
  severity: Finding['severity'],
  message: string,
  hit: CodeMatch,
): Finding {
  return {
    ruleId,
    severity,
    message,
    path: hit.path,
    line: hit.line,
    snippet: hit.snippet,
    githubUrl: buildGithubBlobUrl(snapshot, hit.path, hit.line),
  };
}

const BLOCKER_REASON_LABELS: Record<string, string> = {
  empty_lean_artifact: 'no owned .lean files',
  sorry_in_library: 'unresolved sorry',
  sorry_ax_in_library: 'direct sorryAx',
  admit_in_library: 'tactic admit',
  native_decide_in_library: 'native_decide / compiler bypass',
  custom_axiom_undisclosed: 'undisclosed custom axiom',
  unsafe_in_proof_module: 'unsafe / compiler override',
  missing_lean_toolchain: 'missing lean-toolchain',
  missing_lakefile: 'missing lakefile',
  escaping_relative_dep: 'escaping relative dependency',
};

function deriveStatus(findings: Finding[]): GradeStatus {
  if (findings.some((f) => f.severity === 'fail')) return 'Fail';
  if (findings.some((f) => f.severity === 'warn')) return 'Warn';
  return 'Pass';
}

export interface RubricEvaluationResult {
  categories: CategoryVerdict[];
  tier: HygieneTier;
  verificationScope: 'static' | 'dynamic-verified';
  badgeLabel: string;
  goldEvidence: string[];
  decisionReasons: string[];
  incompleteScan: boolean;
}

/**
 * Evaluates all 6 deterministic grading categories and computes overall static/verified tier.
 */
export function evaluateRubric(
  snapshot: RepoSnapshot,
  signals: ExtractedSignals,
): RubricEvaluationResult {
  const { soundness, metaprog, packaging, semantics, scale, provenance } = signals;

  // --- Category 1: Soundness & TCB Hygiene ---
  const cat1Findings: Finding[] = [];
  if (scale.ownedLeanFiles === 0) {
    cat1Findings.push({
      ruleId: 'empty_lean_artifact',
      severity: 'fail',
      message: 'No paper-owned .lean files found in the selected scope.',
    });
  }

  const libSorry = soundness.sorryHits.filter((h) => !h.inNonLibraryPath);
  const nonLibSorry = soundness.sorryHits.filter((h) => h.inNonLibraryPath);
  const libSorryAx = soundness.sorryAxHits.filter((h) => !h.inNonLibraryPath);
  const nonLibSorryAx = soundness.sorryAxHits.filter((h) => h.inNonLibraryPath);
  const libAdmit = soundness.admitHits.filter((h) => !h.inNonLibraryPath);
  const nonLibAdmit = soundness.admitHits.filter((h) => h.inNonLibraryPath);
  const libNative = soundness.nativeDecideHits.filter((h) => !h.inNonLibraryPath);
  const nonLibNative = soundness.nativeDecideHits.filter((h) => h.inNonLibraryPath);

  for (const h of libSorry) {
    cat1Findings.push(
      matchToFinding(snapshot, 'sorry_in_library', 'fail', 'Unresolved `sorry` in proof module.', h),
    );
  }
  for (const h of libSorryAx) {
    cat1Findings.push(
      matchToFinding(
        snapshot,
        'sorry_ax_in_library',
        'fail',
        'Direct `sorryAx` reference in proof module.',
        h,
      ),
    );
  }
  for (const h of libAdmit) {
    cat1Findings.push(
      matchToFinding(
        snapshot,
        'admit_in_library',
        'fail',
        'Unresolved tactic `admit` in proof module.',
        h,
      ),
    );
  }
  for (const h of libNative) {
    cat1Findings.push(
      matchToFinding(
        snapshot,
        'native_decide_in_library',
        'fail',
        'Compiler-trust bypass (`native_decide` / `ofReduceBool` / `trustCompiler`) in proof module.',
        h,
      ),
    );
  }

  // Non-library (test/examples/scripts) soundness hits -> Warn (capped at Silver, never silent Gold)
  for (const h of [...nonLibSorry, ...nonLibSorryAx, ...nonLibAdmit, ...nonLibNative]) {
    cat1Findings.push(
      matchToFinding(
        snapshot,
        'non_library_soundness_bypass',
        'warn',
        'Soundness bypass (`sorry`/`admit`/`native_decide`) inside non-library test/example/script path (caps tier at Silver).',
        h,
      ),
    );
  }

  // Custom axioms: isolated in Axioms.lean AND disclosed in README -> Warn (Silver cap); else Fail
  const intentionalDisclosedAxioms =
    soundness.customAxiomHits.length > 0 &&
    soundness.allCustomAxiomsInDedicatedFile &&
    provenance.readmeDisclosesAxioms;

  if (intentionalDisclosedAxioms) {
    for (const h of soundness.customAxiomHits) {
      cat1Findings.push(
        matchToFinding(
          snapshot,
          'disclosed_axioms_file',
          'warn',
          'Custom `axiom` isolated in dedicated `Axioms.lean` and disclosed in README/companion docs (caps tier at Silver).',
          h,
        ),
      );
    }
  } else {
    for (const h of soundness.customAxiomHits) {
      cat1Findings.push(
        matchToFinding(
          snapshot,
          'custom_axiom_undisclosed',
          'fail',
          'Custom `axiom` declaration outside a README-disclosed `Axioms.lean` file.',
          h,
        ),
      );
    }
  }

  if (soundness.p4ChallengeSorryHits.length > 0) {
    cat1Findings.push({
      ruleId: 'p4_challenge_stub_sorry',
      severity: 'info',
      message: `Detected ${soundness.p4ChallengeSorryHits.length} pinned-specification \`sorry\` stub(s) in \`Challenge.lean\` matched by clean proofs in \`Solution.lean\` and not imported by proof modules (Paper: Paradigm P4; informational, does not block Gold).`,
      path: soundness.p4ChallengeSorryHits[0]?.path,
      line: soundness.p4ChallengeSorryHits[0]?.line,
      githubUrl: soundness.p4ChallengeSorryHits[0]
        ? buildGithubBlobUrl(
            snapshot,
            soundness.p4ChallengeSorryHits[0].path,
            soundness.p4ChallengeSorryHits[0].line,
          )
        : undefined,
    });
  }

  const evidence = signals.packageEvidence;
  const sharedAudit = Boolean(evidence?.scopedChecker && evidence.reportedAxioms);
  const hasAuditEvidence = soundness.hasAuditScript || packaging.hasCiAuditCheck || sharedAudit;
  if (evidence?.reportedSorryCount) {
    cat1Findings.push({
      ruleId: 'author_reported_sorry', severity: 'warn', path: evidence.path,
      githubUrl: buildGithubBlobUrl(snapshot, evidence.path),
      message: 'Authors report ' + evidence.reportedSorryCount + ' unresolved proof placeholder(s). Review the package at this revision.',
    });
  }
  if (evidence?.reportedAxioms) {
    cat1Findings.push({
      ruleId: 'author_reported_axioms', severity: evidence.extraAxioms.length ? 'warn' : 'info',
      path: evidence.path, githubUrl: buildGithubBlobUrl(snapshot, evidence.path),
      message: 'Authors report package axioms: ' + (evidence.reportedAxioms.join(', ') || '(none)') + '. Stage 1 did not verify transitive use.',
    });
  }
  for (const ref of evidence?.sourceReferences ?? []) {
    const reported = Boolean(evidence?.reportedAxioms?.includes(ref.name));
    const shortName = ref.name.split('.').at(-1)!;
    const message =
      ref.matchKind === 'short-name'
        ? 'Source directly imports the defining module and calls `' + shortName + '` (possible match for reviewed PaperLib megatheorem ' + ref.name +
          (reported ? ').' : '; absent from the package axiom report).') +
          ' Review for a possible manifest/source discrepancy; Stage 2 kernel verification is required to confirm transitive use.'
        : 'Source references the reviewed PaperLib megatheorem ' + ref.name +
          (reported ? '.' : '; absent from the package axiom report.') +
          ' Inspect this proof for the affected result. Transitive dependencies require kernel verification.';
    cat1Findings.push({
      ruleId: 'imported_assumption_reference', severity: 'warn', path: ref.path, line: ref.line,
      githubUrl: buildGithubBlobUrl(snapshot, ref.path, ref.line),
      message,
    });
  }
  if (evidence?.unreviewedChecker) {
    const { packageName, revision, manifestPath } = evidence.unreviewedChecker;
    const shortRev = revision.length > 12 ? revision.slice(0, 12) : revision;
    cat1Findings.push({
      ruleId: 'unreviewed_checker_revision',
      severity: 'info',
      path: manifestPath,
      githubUrl: buildGithubBlobUrl(snapshot, manifestPath),
      message:
        `Direct dependency \`${packageName}\` is pinned to unreviewed revision \`${shortRev}\`; shared checker credit is withheld until this revision is reviewed (independent routes such as CI still apply).`,
    });
  }
  if (scale.ownedLeanFiles > 0 && !hasAuditEvidence) {
    cat1Findings.push({
      ruleId: 'missing_axiom_audit',
      severity: 'warn',
      message:
        'No author-supplied `#print axioms` / `Lean.collectAxioms` audit script or CI axiom/kernel check detected.',
    });
  }

  const cat1: CategoryVerdict = {
    id: 1,
    key: GRADING_CATEGORIES[0].key,
    title: GRADING_CATEGORIES[0].title,
    status: deriveStatus(cat1Findings),
    surveyModes: [GRADING_CATEGORIES[0].surveyModes],
    metrics: {
      sorryCount: soundness.sorryHits.length,
      p4ChallengeStubCount: soundness.p4ChallengeSorryHits.length,
      sorryAxCount: soundness.sorryAxHits.length,
      admitCount: soundness.admitHits.length,
      customAxiomCount: soundness.customAxiomHits.length,
      nativeDecideCount: soundness.nativeDecideHits.length,
      printAxiomsCount: soundness.printAxiomsHits.length,
      hasAuditEvidence,
      scopedCheckerAvailable: Boolean(evidence?.scopedChecker),
    },
    findings: cat1Findings,
  };

  // --- Category 2: Metaprogramming & Spec Integrity ---
  const cat2Findings: Finding[] = [];
  const libUnsafe = metaprog.unsafeHits.filter((h) => !h.inNonLibraryPath);
  const nonLibUnsafe = metaprog.unsafeHits.filter(
    (h) => h.inNonLibraryPath && !h.standaloneCliUnsafeMain,
  );
  const cliUnsafeMain = metaprog.unsafeHits.filter(
    (h) => h.inNonLibraryPath && h.standaloneCliUnsafeMain,
  );
  const libEval = metaprog.evalHits.filter((h) => !h.inNonLibraryPath && !h.inAuditScript);
  const auditScriptEval = metaprog.evalHits.filter(
    (h) => !h.inNonLibraryPath && h.inAuditScript,
  );
  const libHighRiskMeta = metaprog.highRiskMetaprogHits.filter((h) => !h.inNonLibraryPath);

  for (const h of libUnsafe) {
    cat2Findings.push(
      matchToFinding(
        snapshot,
        'unsafe_in_proof_module',
        'fail',
        '`unsafe`, `@[implemented_by]`, `@[extern]`, or `@[csimp]` bypass in proof module.',
        h,
      ),
    );
  }
  for (const h of nonLibUnsafe) {
    cat2Findings.push(
      matchToFinding(
        snapshot,
        'unsafe_in_non_library',
        'warn',
        '`unsafe`, `@[implemented_by]`, `@[extern]`, or `@[csimp]` inside non-library path.',
        h,
      ),
    );
  }
  if (cliUnsafeMain.length > 0) {
    cat2Findings.push({
      ruleId: 'cli_unsafe_main_in_non_library',
      severity: 'info',
      message: `Detected ${cliUnsafeMain.length} standalone CLI \`unsafe def main\` entrypoint(s) inside unimported non-library tooling (required by Lean 4 for \`enableInitializersExecution\` / \`importModules\`; informational, does not block Gold).`,
      path: cliUnsafeMain[0]?.path,
      line: cliUnsafeMain[0]?.line,
      snippet: cliUnsafeMain[0]?.snippet,
      githubUrl: cliUnsafeMain[0]
        ? buildGithubBlobUrl(snapshot, cliUnsafeMain[0].path, cliUnsafeMain[0].line)
        : undefined,
    });
  }
  for (const h of libEval) {
    cat2Findings.push(
      matchToFinding(
        snapshot,
        'eval_in_proof_module',
        'warn',
        'Compile-time `#eval` / `run_cmd` command in proof module.',
        h,
      ),
    );
  }
  if (auditScriptEval.length > 0) {
    cat2Findings.push({
      ruleId: 'audit_script_eval',
      severity: 'info',
      message: `Detected ${auditScriptEval.length} compile-time \`#eval\` / \`run_cmd\` check(s) in standalone unimported audit/verification script(s) (informational; does not block Gold).`,
      path: auditScriptEval[0]?.path,
      line: auditScriptEval[0]?.line,
      snippet: auditScriptEval[0]?.snippet,
      githubUrl: auditScriptEval[0]
        ? buildGithubBlobUrl(snapshot, auditScriptEval[0].path, auditScriptEval[0].line)
        : undefined,
    });
  }
  for (const hit of metaprog.sourceInputs) {
    cat2Findings.push(matchToFinding(snapshot, hit.affectsGrade ? 'proof_source_input_gate' : 'proof_source_input_read',
      hit.affectsGrade ? 'warn' : 'info', hit.message, hit));
  }
  if (!metaprog.hasPinnedSpecPair && !metaprog.hasComparatorConfig) {
    for (const h of libHighRiskMeta) {
      cat2Findings.push(
        matchToFinding(
          snapshot,
          'high_risk_metaprog_override',
          'warn',
          'Custom `macro`/`macro_rules`/`elab`/`syntax`/global `notation` or fixity (`infix`/`prefix`/`postfix`) override without pinned spec separation.',
          h,
        ),
      );
    }
  }
  if (metaprog.benignNotationHits.length > 0) {
    cat2Findings.push({
      ruleId: 'benign_local_notation',
      severity: 'info',
      message: `Detected ${metaprog.benignNotationHits.length} benign \`local\`/\`scoped\` notation/fixity declaration(s) (informational; does not block Gold).`,
      path: metaprog.benignNotationHits[0]?.path,
      line: metaprog.benignNotationHits[0]?.line,
      githubUrl: metaprog.benignNotationHits[0]
        ? buildGithubBlobUrl(
            snapshot,
            metaprog.benignNotationHits[0].path,
            metaprog.benignNotationHits[0].line,
          )
        : undefined,
    });
  }

  const cat2: CategoryVerdict = {
    id: 2,
    key: GRADING_CATEGORIES[1].key,
    title: GRADING_CATEGORIES[1].title,
    status: deriveStatus(cat2Findings),
    surveyModes: [GRADING_CATEGORIES[1].surveyModes],
    metrics: {
      unsafeCount: metaprog.unsafeHits.length,
      evalCount: metaprog.evalHits.length,
      highRiskMetaprogCount: metaprog.highRiskMetaprogHits.length,
      benignNotationCount: metaprog.benignNotationHits.length,
      hasPinnedSpecPair: metaprog.hasPinnedSpecPair,
      hasComparatorConfig: metaprog.hasComparatorConfig,
    },
    findings: cat2Findings,
  };

  // --- Category 3: Build Reproducibility & Packaging ---
  const cat3Findings: Finding[] = [];
  if (!packaging.hasLeanToolchain) {
    cat3Findings.push({
      ruleId: 'missing_lean_toolchain',
      severity: 'fail',
      message:
        'Missing `lean-toolchain` file — without a pinned Lean compiler version, others cannot reliably rebuild this repository (Paper: Mode #12).',
    });
  } else if (packaging.leanToolchainIsNightly) {
    cat3Findings.push({
      ruleId: 'nightly_lean_toolchain',
      severity: 'warn',
      message: `Pinned to nightly toolchain (${packaging.leanToolchainRaw ?? 'unknown'}); prefer a stable release tag.`,
    });
  } else if (!packaging.leanToolchainValid) {
    cat3Findings.push({
      ruleId: 'unpinned_lean_toolchain',
      severity: 'warn',
      message: /^v4\./.test(packaging.leanToolchainRaw ?? '')
        ? `Use the full toolchain name leanprover/lean4:${packaging.leanToolchainRaw} to enable shared verification.`
        : `Unrecognized or unpinned \`lean-toolchain\` value: "${packaging.leanToolchainRaw ?? ''}".`,
    });
  }

  if (!packaging.hasLakefile) {
    const pinnedStdCoreWithCi =
      semantics.operationalCoreModel &&
      packaging.hasLeanToolchain &&
      packaging.leanToolchainValid &&
      !packaging.leanToolchainIsNightly &&
      packaging.hasCiBuild;
    cat3Findings.push({
      ruleId: 'missing_lakefile',
      severity: pinnedStdCoreWithCi ? 'warn' : 'fail',
      message: pinnedStdCoreWithCi
        ? 'Missing `lakefile.toml` or `lakefile.lean` (downgraded to Warn: pinned `lean-toolchain` + zero-Mathlib Core + Lean CI detected; caps tier at Silver).'
        : 'Missing `lakefile.toml` or `lakefile.lean` — a Lake build manifest is required so `lake build` can reproduce the proofs (Paper: Mode #12).',
    });
  }

  if (packaging.hasLakefile && packaging.declaredLibRoots.length > 0 && !packaging.hasDefaultTarget) {
    const primaryLib = packaging.declaredLibRoots[0]!;
    const fixHint =
      packaging.lakefileKind === 'toml'
        ? `Add \`defaultTargets = ["${primaryLib}"]\` to \`lakefile.toml\``
        : `Add \`@[default_target]\` above \`lean_lib ${primaryLib}\` in \`lakefile.lean\``;
    cat3Findings.push({
      ruleId: 'missing_default_target',
      severity: 'info',
      message: `No default Lake target declared — bare \`lake build\` compiles 0 modules and blocks Stage 2 Verified Gold. ${fixHint}.`,
    });
  }

  for (const dep of packaging.escapingOrMissingRelativeDeps) {
    cat3Findings.push({
      ruleId: 'escaping_relative_dep',
      severity: 'fail',
      message: dep.escapesRepoRoot
        ? `Unbundled relative dependency "${dep.depPath}" points outside this repository root, breaking standalone builds (Paper: Mode #12).`
        : `Local relative dependency "${dep.depPath}" does not exist inside this repository tree, breaking standalone builds (Paper: Mode #12).`,
      path: dep.sourcePath,
      line: dep.line,
      githubUrl: buildGithubBlobUrl(snapshot, dep.sourcePath, dep.line),
    });
  }

  if (packaging.lakeManifestWaivedZeroDep) {
    cat3Findings.push({
      ruleId: 'zero_dep_manifest_waived',
      severity: 'info',
      message:
        'No `lake-manifest.json` required: `lakefile` declares zero external dependencies (zero-dependency Lean 4 Core waiver).',
    });
  } else if (!packaging.hasLakeManifest) {
    cat3Findings.push({
      ruleId: 'missing_lake_manifest',
      severity: 'warn',
      message: 'Missing `lake-manifest.json` to freeze dependency commits (e.g., Mathlib rev).',
    });
  } else if (!packaging.lakeManifestValidJson || packaging.lakeManifestHasUnpinnedRev) {
    cat3Findings.push({
      ruleId: 'unpinned_lake_manifest',
      severity: 'warn',
      message:
        '`lake-manifest.json` is malformed or contains Git dependencies without pinned 40-char commit SHAs.',
    });
  }

  if (packaging.thirdPartyManifestDeps.length > 0) {
    const shown = packaging.thirdPartyManifestDeps.slice(0, 6).map((d) => {
      const shortRev = d.rev && d.rev.length >= 7 ? `@${d.rev.slice(0, 7)}` : '';
      return `\`${d.name}\` (${d.url}${shortRev})`;
    });
    const extraCount = packaging.thirdPartyManifestDeps.length - shown.length;
    const moreSuffix = extraCount > 0 ? ` (+${extraCount} more)` : '';
    cat3Findings.push({
      ruleId: 'third_party_manifest_deps',
      severity: 'info',
      message: `Non-Mathlib / non-\`leanprover-community\` third-party Git dependencies in \`lake-manifest.json\` (${packaging.thirdPartyManifestDeps.length}): ${shown.join(', ')}${moreSuffix}. Review imported packages for unaudited axioms or definitions.`,
      path: packaging.lakeManifestPath,
      githubUrl: packaging.lakeManifestPath
        ? buildGithubBlobUrl(snapshot, packaging.lakeManifestPath)
        : undefined,
    });
  }

  if (!packaging.hasCiBuild) {
    cat3Findings.push({
      ruleId: 'missing_ci_build',
      severity: 'warn',
      message: 'No GitHub Actions / GitLab CI workflow running `lake build` detected.',
    });
  }

  const cat3: CategoryVerdict = {
    id: 3,
    key: GRADING_CATEGORIES[2].key,
    title: GRADING_CATEGORIES[2].title,
    status: deriveStatus(cat3Findings),
    surveyModes: [GRADING_CATEGORIES[2].surveyModes],
    metrics: {
      hasLeanToolchain: packaging.hasLeanToolchain,
      leanToolchain: packaging.leanToolchainRaw ?? null,
      hasLakefile: packaging.hasLakefile,
      hasDefaultTarget: packaging.hasDefaultTarget,
      hasLakeManifest: packaging.hasLakeManifest,
      lakeManifestWaivedZeroDep: packaging.lakeManifestWaivedZeroDep,
      thirdPartyDepCount: packaging.thirdPartyManifestDeps.length,
      escapingRelativeDepCount: packaging.escapingOrMissingRelativeDeps.length,
      hasCiBuild: packaging.hasCiBuild,
      ciSignalCount: packaging.ciSignals.length,
    },
    findings: cat3Findings,
  };

  // --- Category 4: Semantic Grounding & Authoring Paradigm ---
  const cat4Findings: Finding[] = [];
  if (semantics.operationalCoreModel) {
    cat4Findings.push({
      ruleId: 'operational_core_model',
      severity: 'info',
      message:
        'Zero-Mathlib Lean 4 Core model detected (common for software, protocol, and hardware verification): custom definitions are expected here and are not flagged as avoiding standard Mathlib definitions (Paper: §2.1).',
    });
  }
  if (scale.ownedLeanFiles > 0 && semantics.nonVacuityWitnessCount === 0) {
    cat4Findings.push({
      ruleId: 'missing_non_vacuity_witness',
      severity: 'warn',
      message:
        'The static check could not establish that a concrete example satisfies the main theorem hypotheses together (Paper: Mode #4).',
    });
  }
  if (semantics.witnessCandidate || semantics.nonVacuityWitnessCount > 0) {
    const candidate = semantics.witnessCandidate;
    cat4Findings.push({
      ruleId: 'witness_candidate', severity: 'info',
      path: candidate?.path, line: candidate?.line,
      githubUrl: candidate && buildGithubBlobUrl(snapshot, candidate.path, candidate.line),
      message: (candidate ? 'Candidate witness declaration: ' + candidate.name : 'An existential or witness-shaped statement matched') +
        '. Check whether its conclusion supplies the hypotheses of the claimed result together.',
    });
  }
  if (semantics.authoringParadigm === 'P1') {
    cat4Findings.push({
      ruleId: 'post_hoc_paradigm_p1',
      severity: 'warn',
      message:
        'Repository appears formalized independently of a machine-linked spec or blueprint (Paper: Paradigm P1). To help reviewers check that Lean statements match the paper, consider a Lean blueprint linking LaTeX to declarations (P3) or separating fixed theorem statements in a Spec/Challenge file from proofs (P4).',
    });
  }
  if (
    !semantics.operationalCoreModel &&
    semantics.theoremCount > 0 &&
    semantics.defCount / semantics.theoremCount > 3
  ) {
    cat4Findings.push({
      ruleId: 'high_custom_def_ratio',
      severity: 'warn',
      message: `High custom definition-to-theorem ratio (${semantics.defCount} defs vs. ${semantics.theoremCount} theorems); verify core objects are anchored to Mathlib.`,
    });
  }
  if (semantics.totalizationHazards.totalHits > 0) {
    const orderedKinds = (
      Object.entries(semantics.totalizationHazards.byKind) as Array<[TotalizationHazardKind, number]>
    )
      .filter(([, count]) => count > 0)
      .sort(
        ([a], [b]) =>
          TOTALIZATION_HAZARD_META[a].triageRank - TOTALIZATION_HAZARD_META[b].triageRank,
      );
    const kindSummary = orderedKinds
      .slice(0, 6)
      .map(
        ([kind, count]) =>
          `${TOTALIZATION_HAZARD_META[kind].label} (${count}; ${TOTALIZATION_HAZARD_META[kind].defaultBehavior})`,
      )
      .join(', ');
    const moreSuffix = orderedKinds.length > 6 ? `, +${orderedKinds.length - 6} more` : '';
    const leadSample = semantics.totalizationHazards.samples[0];
    cat4Findings.push({
      ruleId: 'totalization_hazards_review',
      severity: 'info',
      message: `Detected ${semantics.totalizationHazards.totalHits} Lean default-value / totalization operation(s) in statement headers & definitions (review triage — informational): ${kindSummary}${moreSuffix}. Verify hypotheses guard denominators, domains, finiteness, and integrability.`,
      path: leadSample?.path,
      line: leadSample?.line,
      snippet: leadSample?.snippet,
      githubUrl: leadSample
        ? buildGithubBlobUrl(snapshot, leadSample.path, leadSample.line)
        : undefined,
    });
  }

  const cat4: CategoryVerdict = {
    id: 4,
    key: GRADING_CATEGORIES[3].key,
    title: GRADING_CATEGORIES[3].title,
    status: deriveStatus(cat4Findings),
    surveyModes: [GRADING_CATEGORIES[3].surveyModes],
    metrics: {
      mathlibImportFiles: semantics.mathlibImportFiles,
      operationalCoreModel: semantics.operationalCoreModel,
      theoremCount: semantics.theoremCount,
      defCount: semantics.defCount,
      nonVacuityWitnessCount: semantics.nonVacuityWitnessCount,
      totalizationHazardCount: semantics.totalizationHazards.totalHits,
      authoringParadigm: semantics.authoringParadigm,
    },
    findings: cat4Findings,
  };

  // --- Category 5: Scale, Modularity & Proof Bloat ---
  const cat5Findings: Finding[] = [];
  if (scale.exceedsBloatThreshold) {
    cat5Findings.push({
      ruleId: 'proof_bloat_over_20k',
      severity: 'warn',
      message: `Paper-owned codebase (${scale.ownedLoc.toLocaleString()} LoC) exceeds 20,000 LoC, which makes independent human inspection difficult — consider separating a concise summary of main statements from lengthy proof scripts (Paper: Mode #10).`,
    });
  } else if (scale.exceedsCompactCeiling && !scale.hasCompactSpecModule) {
    cat5Findings.push({
      ruleId: 'compact_ceiling_without_spec',
      severity: 'warn',
      message: `Paper-owned codebase (${scale.ownedLoc.toLocaleString()} LoC) exceeds 15,000 LoC without a compact (<250-line) spec/statement summary module.`,
    });
  }
  if (scale.largestFileLoc > 3_000 && scale.largestFilePath) {
    cat5Findings.push({
      ruleId: 'monolithic_file',
      severity: 'warn',
      message: `Monolithic Lean module detected: \`${scale.largestFilePath}\` (${scale.largestFileLoc.toLocaleString()} LoC > 3,000 LoC).`,
      path: scale.largestFilePath,
      githubUrl: buildGithubBlobUrl(snapshot, scale.largestFilePath),
    });
  }
  if (scale.excludedLeanFiles > 0) {
    cat5Findings.push({
      ruleId: 'excluded_non_owned_loc',
      severity: 'info',
      message: `Excluded ${scale.excludedLeanFiles} non-owned .lean file(s) (${scale.excludedLoc.toLocaleString()} LoC) under vendored/build/scratch paths.`,
    });
  }

  const cat5: CategoryVerdict = {
    id: 5,
    key: GRADING_CATEGORIES[4].key,
    title: GRADING_CATEGORIES[4].title,
    status: deriveStatus(cat5Findings),
    surveyModes: [GRADING_CATEGORIES[4].surveyModes],
    metrics: {
      ownedLeanFiles: scale.ownedLeanFiles,
      ownedLoc: scale.ownedLoc,
      ownedCodeLoc: scale.ownedCodeLoc,
      excludedLoc: scale.excludedLoc,
      largestFileLoc: scale.largestFileLoc,
      avgLocPerTheorem: scale.avgLocPerTheorem,
      hasCompactSpecModule: scale.hasCompactSpecModule,
    },
    findings: cat5Findings,
  };

  // --- Category 6: Provenance, Scope Transparency & Manuscript Alignment ---
  const cat6Findings: Finding[] = [];
  if (!provenance.hasReadme) {
    cat6Findings.push({
      ruleId: 'missing_readme',
      severity: 'warn',
      message: 'No `README` file found in scope or repository root.',
    });
  }
  if (provenance.hasReadme || provenance.companionDocPaths.length > 0) {
    if (provenance.unresolvedTable) {
      const { path, line } = provenance.unresolvedTable;
      cat6Findings.push({
        ruleId: 'unresolved_correspondence_table', severity: 'warn', path, line,
        githubUrl: buildGithubBlobUrl(snapshot, path, line),
        message: 'A table contains code or file references. Review its connection to a specific paper item and owned declaration.',
      });
    } else if (!provenance.hasCorrespondenceTable) {
      cat6Findings.push({
        ruleId: 'missing_correspondence_table',
        severity: 'warn',
        message:
          'No unambiguous numbered paper item and named owned declaration matched on one documentation line. Review prose mappings and other formats manually.',
      });
    }
    if (provenance.mapping) {
      const { path, line, item, declaration } = provenance.mapping;
      cat6Findings.push({
        ruleId: 'paper_declaration_reference', severity: 'info', path, line,
        githubUrl: buildGithubBlobUrl(snapshot, path, line),
        message: item + ' is listed with ' + declaration.name + ' (' + declaration.path + ':' + declaration.line + '). Review the statements to assess correspondence.',
      });
    }
    if (!provenance.hasScopeNote) {
      cat6Findings.push({
        ruleId: 'missing_scope_note',
        severity: 'info',
        message:
          'No explicit scope/limitations note detected in `README` or companion docs (`SCOPE.md`, `REPRODUCIBILITY.md`, etc.).',
      });
    }
  }

  if (!provenance.hasLicense) {
    cat6Findings.push({
      ruleId: 'missing_license',
      severity: 'warn',
      message: 'No `LICENSE` file or recognized repository license detected.',
    });
  }

  const hasAiDisclosure =
    Boolean(evidence?.authoringMethod) || provenance.hasAiDisclosureInReadme ||
    Boolean(provenance.latex && provenance.latex.agent_tools.length > 0);
  if (!hasAiDisclosure) {
    cat6Findings.push({
      ruleId: 'missing_ai_disclosure',
      severity: 'warn',
      message:
        'No AI-assistance / authoring provenance disclosure detected in README, companion docs, or manuscript.',
    });
  }

  if (provenance.latex && provenance.latex.theorem_envs > 0) {
    if (semantics.theoremCount < Math.ceil(provenance.latex.theorem_envs * 0.5)) {
      cat6Findings.push({
        ruleId: 'latex_theorem_count_gap',
        severity: 'warn',
        message: `Companion LaTeX contains ${provenance.latex.theorem_envs} theorem-like environment(s), while owned Lean source declares ${semantics.theoremCount} theorem/lemma(s).`,
      });
    }
  }

  const cat6: CategoryVerdict = {
    id: 6,
    key: GRADING_CATEGORIES[5].key,
    title: GRADING_CATEGORIES[5].title,
    status: deriveStatus(cat6Findings),
    surveyModes: [GRADING_CATEGORIES[5].surveyModes],
    metrics: {
      hasReadme: provenance.hasReadme,
      companionDocCount: provenance.companionDocPaths.length,
      hasCorrespondenceTable: provenance.hasCorrespondenceTable,
      hasScopeNote: provenance.hasScopeNote,
      hasLicense: provenance.hasLicense,
      hasAiDisclosure,
      reportedAuthoringMethod: evidence?.authoringMethod ?? null,
      latexTheoremEnvs: provenance.latex?.theorem_envs ?? null,
    },
    findings: cat6Findings,
  };

  const categories: CategoryVerdict[] = [cat1, cat2, cat3, cat4, cat5, cat6];

  // --- Overall Tier & Evidence Computation ---
  const incompleteScan = (snapshot.failedFetches?.length ?? 0) > 0;
  const goldEvidence: string[] = [];
  if (sharedAudit) {
    goldEvidence.push(
      'Available pinned checker: ' +
        (evidence?.checkerCommand ?? checkerCommand) +
        ' (permits tagged megatheorems); package axiom report supplied',
    );
  }
  if (packaging.hasCiBuild) goldEvidence.push('CI: lake build (configured)');
  if (packaging.hasCiAuditCheck) goldEvidence.push('CI: kernel/axiom checker (configured)');
  if (soundness.hasAuditScript) goldEvidence.push('Script: #print axioms / collectAxioms');
  if (semantics.authoringParadigm === 'P4') {
    goldEvidence.push('Paradigm P4: pinned spec / comparator');
  } else if (semantics.authoringParadigm === 'P3') {
    goldEvidence.push('Paradigm P3: synchronized blueprint');
  }

  const anyFail = categories.some((c) => c.status === 'Fail');
  const anySoundnessBypassAnywhere =
    soundness.sorryHits.length > 0 ||
    soundness.sorryAxHits.length > 0 ||
    soundness.admitHits.length > 0 ||
    soundness.nativeDecideHits.length > 0 ||
    soundness.customAxiomHits.length > 0;
  const cat2Clean = cat2.status === 'Pass';
  const buildPinningComplete =
    packaging.hasLeanToolchain &&
    packaging.leanToolchainValid &&
    !packaging.leanToolchainIsNightly &&
    packaging.hasLakefile &&
    packaging.escapingOrMissingRelativeDeps.length === 0 &&
    (packaging.lakeManifestWaivedZeroDep ||
      (packaging.hasLakeManifest &&
        packaging.lakeManifestValidJson &&
        !packaging.lakeManifestHasUnpinnedRev));

  const decisionReasons: string[] = [];
  if (anyFail) {
    for (const category of categories.filter(c => c.status === 'Fail')) {
      const blockers = [
        ...new Set(
          category.findings
            .filter(f => f.severity === 'fail')
            .map(f => BLOCKER_REASON_LABELS[f.ruleId] ?? f.ruleId.replaceAll('_', ' ')),
        ),
      ];
      decisionReasons.push(category.title + ' blocking issues: ' + blockers.join(', '));
    }
  } else {
    if (evidence?.reportedSorryCount) decisionReasons.push('Package reports unresolved proof placeholders');
    if (incompleteScan) decisionReasons.push('Incomplete scan');
    if (anySoundnessBypassAnywhere) decisionReasons.push('Soundness bypass or custom axiom in owned source');
    const assumptions = new Set([...(evidence?.extraAxioms ?? []), ...(evidence?.sourceReferences.map(r => r.name) ?? [])]);
    if (assumptions.size) decisionReasons.push('Additional package assumptions reported or referenced: ' + [...assumptions].join(', '));
    if (!cat2Clean) decisionReasons.push('Metaprogramming or specification integrity finding');
    if (!buildPinningComplete) decisionReasons.push('Incomplete build or dependency pinning');
    if (!goldEvidence.length) decisionReasons.push('No qualifying Gold evidence route detected (one route suffices)');
  }
  const tier: HygieneTier = anyFail ? 'Bronze' : decisionReasons.length ? 'Silver' : 'Gold';
  if (tier === 'Gold') decisionReasons.push('Qualifying static evidence: ' + goldEvidence.join(' / '));

  // Optional v2 Sigstore / Worker-verified dynamic upgrade
  const hasVerifiedDynamic =
    tier === 'Gold' &&
    !incompleteScan &&
    isCryptographicallyVerifiedAttestation(snapshot.dynamicAttestation, snapshot);

  const verificationScope = hasVerifiedDynamic ? 'dynamic-verified' : 'static';
  const badgeLabel = hasVerifiedDynamic
    ? 'cLEANsheet Verified Gold'
    : incompleteScan
      ? `cLEANsheet Provisional Static ${tier} (Incomplete Scan)`
      : `cLEANsheet Static ${tier}`;

  return {
    categories,
    tier,
    verificationScope,
    badgeLabel,
    goldEvidence,
    decisionReasons,
    incompleteScan,
  };
}
