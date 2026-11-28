import {
  buildLineIndex,
  countMatches,
  extractLineSnippet,
  LEAN_CODE_PATTERNS,
  offsetToLine,
  stripLeanComments,
} from '../lexer/lean';
import { basenamePosix, dirnamePosix, isNonLibraryLeanPath } from '../scope';
import type {
  AuthoringParadigm,
  CodeMatch,
  MetaprogSignals,
  PackagingSignals,
  RepoSnapshot,
  ScaleSignals,
  ScopedWorkspace,
  SemanticsSignals,
  SoundnessSignals,
} from '../types';

const DEDICATED_AXIOMS_FILE_RE = /^axioms?\.lean$/i;
const AUDIT_SCRIPT_FILE_RE = /^(?:audit|check_axioms|verify_axioms)\.lean$/i;
const COMPACT_SPEC_FILE_RE =
  /^(?:spec|specification|maintheorems|statements|challenge|theoremstatements|interface)\.lean$/i;
const THEOREM_NAME_RE =
  /^\s*(?:private\s+|protected\s+)?(?:theorem|lemma)\s+([A-Za-z0-9_'.]+)/gm;

function findCodeMatches(
  cleaned: string,
  originalLines: string[],
  lineStarts: number[],
  path: string,
  pattern: RegExp,
  inNonLibraryPath: boolean,
): CodeMatch[] {
  const hits: CodeMatch[] = [];
  pattern.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(cleaned)) !== null) {
    const line = offsetToLine(lineStarts, m.index);
    hits.push({
      path,
      line,
      snippet: extractLineSnippet(originalLines, line),
      inNonLibraryPath,
    });
  }
  return hits;
}

export interface LeanCorpusScanResult {
  soundness: SoundnessSignals;
  metaprog: MetaprogSignals;
  semantics: SemanticsSignals;
  scale: ScaleSignals;
}

/**
 * Single-pass deterministic static scan over all paper-owned `.lean` files,
 * producing signals for Categories 1, 2, 4, and 5.
 */
export function scanLeanCorpus(
  snapshot: RepoSnapshot,
  workspace: ScopedWorkspace,
  packaging: PackagingSignals,
): LeanCorpusScanResult {
  const packageDir = workspace.lakefilePath
    ? dirnamePosix(workspace.lakefilePath)
    : workspace.subdirPrefix.replace(/\/$/, '');

  // If every single owned .lean file would be classified as non-library (e.g. a repo whose
  // primary code lives inside `examples/`), treat them all as library files to avoid hiding hits.
  const rawNonLibFlags = workspace.ownedLeanPaths.map((p) =>
    isNonLibraryLeanPath(p, packageDir, packaging.declaredLibRoots),
  );
  const allAreNonLib =
    rawNonLibFlags.length > 0 && rawNonLibFlags.every((flag) => flag === true);

  const sorryHits: CodeMatch[] = [];
  const sorryAxHits: CodeMatch[] = [];
  const admitHits: CodeMatch[] = [];
  const customAxiomHits: CodeMatch[] = [];
  const nativeDecideHits: CodeMatch[] = [];
  const printAxiomsHits: CodeMatch[] = [];
  const collectAxiomsHits: CodeMatch[] = [];

  const unsafeHits: CodeMatch[] = [];
  const evalHits: CodeMatch[] = [];
  const highRiskMetaprogHits: CodeMatch[] = [];
  const benignNotationHits: CodeMatch[] = [];

  let hasDedicatedAxiomsFile = false;
  let hasAuditScript = false;
  let hasSpecModule = false;

  let mathlibImportFiles = 0;
  let theoremCount = 0;
  let defCount = 0;
  let nonVacuityWitnessCount = 0;
  let blueprintAttrCount = 0;
  const sampleTheoremNames: string[] = [];

  let ownedLoc = 0;
  let ownedCodeLoc = 0;
  let largestFilePath: string | undefined;
  let largestFileLoc = 0;
  let hasCompactSpecModule = false;
  let compactSpecModulePath: string | undefined;

  for (let idx = 0; idx < workspace.ownedLeanPaths.length; idx++) {
    const path = workspace.ownedLeanPaths[idx]!;
    const code = snapshot.files[path] ?? '';
    const base = basenamePosix(path);
    const inNonLib = allAreNonLib ? false : (rawNonLibFlags[idx] ?? false);

    if (DEDICATED_AXIOMS_FILE_RE.test(base)) hasDedicatedAxiomsFile = true;
    if (AUDIT_SCRIPT_FILE_RE.test(base)) hasAuditScript = true;
    if (COMPACT_SPEC_FILE_RE.test(base)) hasSpecModule = true;

    const cleaned = stripLeanComments(code);
    const originalLines = code.split(/\r?\n/);
    const cleanedLines = cleaned.split(/\r?\n/);
    const lineStarts = buildLineIndex(cleaned);

    const fileNonEmptyLoc = originalLines.filter((ln) => ln.trim().length > 0).length;
    const fileCodeLoc = cleanedLines.filter((ln) => ln.trim().length > 0).length;
    ownedLoc += fileNonEmptyLoc;
    ownedCodeLoc += fileCodeLoc;

    if (fileNonEmptyLoc > largestFileLoc) {
      largestFileLoc = fileNonEmptyLoc;
      largestFilePath = path;
    }

    if (COMPACT_SPEC_FILE_RE.test(base) && fileNonEmptyLoc > 0 && fileNonEmptyLoc <= 250) {
      hasCompactSpecModule = true;
      compactSpecModulePath = compactSpecModulePath ?? path;
    }

    // Category 1: Soundness & TCB
    sorryHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.sorry(),
        inNonLib,
      ),
    );
    sorryAxHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.sorry_ax(),
        inNonLib,
      ),
    );
    admitHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.admit(),
        inNonLib,
      ),
    );
    customAxiomHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.custom_axiom(),
        inNonLib,
      ),
    );
    nativeDecideHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.native_decide(),
        inNonLib,
      ),
    );
    printAxiomsHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.print_axioms(),
        inNonLib,
      ),
    );
    collectAxiomsHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.collect_axioms(),
        inNonLib,
      ),
    );

    // Category 2: Metaprogramming & Spec Integrity
    unsafeHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.unsafe_or_impl_by(),
        inNonLib,
      ),
    );
    evalHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.eval_cmd(),
        inNonLib,
      ),
    );
    highRiskMetaprogHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.high_risk_metaprog(),
        inNonLib,
      ),
    );
    benignNotationHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.benign_notation(),
        inNonLib,
      ),
    );

    // Category 4: Semantic Grounding & Authoring Paradigm
    if (countMatches(cleaned, LEAN_CODE_PATTERNS.mathlib_import()) > 0) {
      mathlibImportFiles++;
    }
    theoremCount += countMatches(cleaned, LEAN_CODE_PATTERNS.theorem_decl());
    defCount += countMatches(cleaned, LEAN_CODE_PATTERNS.def_decl());
    nonVacuityWitnessCount += countMatches(cleaned, LEAN_CODE_PATTERNS.non_vacuity_example());

    const bpCleaned = countMatches(cleaned, LEAN_CODE_PATTERNS.blueprint_attr());
    const bpRaw = countMatches(code, LEAN_CODE_PATTERNS.blueprint_attr());
    blueprintAttrCount += Math.max(bpCleaned, bpRaw);

    if (sampleTheoremNames.length < 5) {
      THEOREM_NAME_RE.lastIndex = 0;
      let tm: RegExpExecArray | null;
      while ((tm = THEOREM_NAME_RE.exec(cleaned)) !== null && sampleTheoremNames.length < 5) {
        if (tm[1]) sampleTheoremNames.push(tm[1]);
      }
    }
  }

  if (printAxiomsHits.length > 0 || collectAxiomsHits.length > 0) {
    hasAuditScript = true;
  }

  const allCustomAxiomsInDedicatedFile =
    customAxiomHits.length > 0 &&
    customAxiomHits.every((h) => DEDICATED_AXIOMS_FILE_RE.test(basenamePosix(h.path)));

  const hasPinnedSpecPair = workspace.hasChallengeFile && workspace.hasSolutionFile;
  const hasComparatorConfig = packaging.ciSignals.includes('comparator');

  const operationalCoreModel =
    workspace.ownedLeanPaths.length > 0 && mathlibImportFiles === 0;

  let authoringParadigm: AuthoringParadigm = 'unknown';
  if (workspace.ownedLeanPaths.length > 0) {
    if (hasPinnedSpecPair || hasComparatorConfig) {
      authoringParadigm = 'P4';
    } else if (blueprintAttrCount > 0 || workspace.hasBlueprintDir) {
      authoringParadigm = 'P3';
    } else {
      authoringParadigm = 'P1';
    }
  }

  const excludedLoc = workspace.excludedLeanFiles.reduce((acc, f) => acc + f.loc, 0);
  const avgLocPerTheorem =
    theoremCount > 0 ? Math.round((ownedLoc / theoremCount) * 10) / 10 : null;

  return {
    soundness: {
      sorryHits,
      sorryAxHits,
      admitHits,
      customAxiomHits,
      nativeDecideHits,
      printAxiomsHits,
      collectAxiomsHits,
      hasDedicatedAxiomsFile,
      allCustomAxiomsInDedicatedFile,
      hasAuditScript,
    },
    metaprog: {
      unsafeHits,
      evalHits,
      highRiskMetaprogHits,
      benignNotationHits,
      hasPinnedSpecPair,
      hasSpecModule,
      hasComparatorConfig,
    },
    semantics: {
      mathlibImportFiles,
      operationalCoreModel,
      theoremCount,
      defCount,
      nonVacuityWitnessCount,
      blueprintAttrCount,
      hasBlueprintDir: workspace.hasBlueprintDir,
      authoringParadigm,
      sampleTheoremNames,
    },
    scale: {
      ownedLeanFiles: workspace.ownedLeanPaths.length,
      ownedLoc,
      ownedCodeLoc,
      excludedLeanFiles: workspace.excludedLeanFiles.length,
      excludedLoc,
      largestFilePath,
      largestFileLoc,
      avgLocPerTheorem,
      hasCompactSpecModule,
      compactSpecModulePath,
      exceedsCompactCeiling: ownedLoc > 15_000,
      exceedsBloatThreshold: ownedLoc > 20_000,
    },
  };
}
