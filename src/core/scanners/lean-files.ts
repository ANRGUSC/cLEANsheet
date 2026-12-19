import { declarationPattern } from '../lexer/lean';
import {
  buildLineIndex,
  countMatches,
  extractLineSnippet,
  LEAN_CODE_PATTERNS,
  offsetToLine,
  scanTotalizationHazardsInFile,
  stripLeanComments,
  TOTALIZATION_HAZARD_META,
} from '../lexer/lean';
import { indexDeclarations, type DeclarationIndex } from './declaration-index';
import { scanSourceInputs, supportedPlatforms, type SourceInput } from './source-inputs';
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
  TotalizationHazardHit,
  TotalizationHazardKind,
} from '../types';

const DEDICATED_AXIOMS_FILE_RE = /^axioms?\.lean$/i;
const AUDIT_VERIFICATION_FILE_RE =
  /^(?:audit|verify|verification|axiom_?audit|axiom_?check|check_?axioms|axiom_?coverage|reachability|names_?check)\.lean$/i;
const AUDIT_VERIFICATION_DIR_SEGMENTS = new Set(['audit', 'audits', 'verification', 'verify']);
const CLI_TOOL_DIR_SEGMENTS = new Set(['tool', 'tools', 'cli', 'script', 'scripts']);
const STANDALONE_UNSAFE_MAIN_RE =
  /^[ \t]*(?:(?:public|private|protected|meta)[ \t]+)*unsafe[ \t]+def[ \t]+main\b/;
const COLLECT_AXIOMS_HELPER_RE = /\bCollectAxioms\.collect\b/;
const CHALLENGE_FILE_RE = /challenge\.lean$/i;
const SOLUTION_FILE_RE = /solution\.lean$/i;
const COMPARATOR_CHALLENGES_DIR_RE = /(?:^|\/)comparator\/challenges\//i;
const IMPORT_MOD_RE = /^[ \t]*(?:(?:public|private|meta)[ \t]+)*import[ \t]+([A-Za-z0-9_'.]+)/gm;
const COMPACT_SPEC_FILE_RE =
  /^(?:spec|specification|maintheorems|statements|challenge|theoremstatements|interface)\.lean$/i;
const THEOREM_NAME_RE = declarationPattern('theorem|lemma');
const DECL_NAME_RE = declarationPattern('theorem|lemma|def|abbrev');

function extractNames(cleaned: string, re: RegExp): Set<string> {
  const names = new Set<string>();
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    if (m[1]) {
      const full = m[1];
      names.add(full);
      const dot = full.lastIndexOf('.');
      if (dot !== -1) names.add(full.slice(dot + 1));
    }
  }
  return names;
}

function extractImportedModules(cleaned: string): string[] {
  const mods: string[] = [];
  IMPORT_MOD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMPORT_MOD_RE.exec(cleaned)) !== null) {
    if (m[1]) mods.push(m[1]);
  }
  return mods;
}

function shortDeclName(qualified: string): string {
  const idx = qualified.lastIndexOf('.');
  return idx === -1 ? qualified : qualified.slice(idx + 1);
}

function resolveModuleInOwned(
  baseDir: string,
  modName: string,
  ownedPathSet: Set<string>,
): string | undefined {
  const rel = `${modName.replace(/\./g, '/')}.lean`;
  const direct = baseDir ? `${baseDir}/${rel}` : rel;
  if (ownedPathSet.has(direct)) return direct;
  if (ownedPathSet.has(rel)) return rel;
  return undefined;
}

function relativeSegments(filePath: string, packageDir: string): string[] {
  const norm = filePath.replace(/^\/+/, '');
  const pkgPrefix = packageDir ? `${packageDir.replace(/^\/+|\/+$/g, '')}/` : '';
  const rel = pkgPrefix && norm.startsWith(pkgPrefix) ? norm.slice(pkgPrefix.length) : norm;
  return rel.split('/');
}

function isAuditVerificationPath(filePath: string, packageDir: string): boolean {
  const base = basenamePosix(filePath);
  if (AUDIT_VERIFICATION_FILE_RE.test(base)) return true;
  const dirSegments = relativeSegments(filePath, packageDir).slice(0, -1);
  return dirSegments.some((seg) => AUDIT_VERIFICATION_DIR_SEGMENTS.has(seg.toLowerCase()));
}

function isCliToolPath(filePath: string, packageDir: string): boolean {
  const dirSegments = relativeSegments(filePath, packageDir).slice(0, -1);
  return dirSegments.some((seg) => CLI_TOOL_DIR_SEGMENTS.has(seg.toLowerCase()));
}

/**
 * Returns the subset of `candidatePaths` that are NOT transitively imported by any
 * owned `.lean` file outside `candidatePaths`.
 */
function findIsolatedCandidatePaths(
  ownedLeanPaths: readonly string[],
  candidatePaths: ReadonlySet<string>,
  packageDir: string,
  getCleaned: (path: string) => string,
): Set<string> {
  if (candidatePaths.size === 0) return new Set();
  const ownedPathSet = new Set(ownedLeanPaths);
  const rootSet = new Set<string>([packageDir, '']);
  for (const p of candidatePaths) {
    rootSet.add(dirnamePosix(p));
  }
  const roots = Array.from(rootSet);

  const importedFrom = new Map<string, string[]>();
  const getImports = (p: string): string[] => {
    let deps = importedFrom.get(p);
    if (deps) return deps;
    deps = [];
    for (const mod of extractImportedModules(getCleaned(p))) {
      for (const root of roots) {
        const resolved = resolveModuleInOwned(root, mod, ownedPathSet);
        if (resolved && resolved !== p) {
          deps.push(resolved);
        }
      }
    }
    importedFrom.set(p, deps);
    return deps;
  };

  const reachableFromNonCandidate = new Set<string>();
  const queue: string[] = [];
  for (const p of ownedLeanPaths) {
    if (!candidatePaths.has(p)) {
      reachableFromNonCandidate.add(p);
      queue.push(p);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const dep of getImports(cur)) {
      if (!reachableFromNonCandidate.has(dep)) {
        reachableFromNonCandidate.add(dep);
        queue.push(dep);
      }
    }
  }

  const isolated = new Set<string>();
  for (const p of candidatePaths) {
    if (!reachableFromNonCandidate.has(p)) {
      isolated.add(p);
    }
  }
  return isolated;
}

function onlyTacticRules(lines: string[], first: number): boolean {
  const header = lines[first] ?? '';
  if (!/^\s*(?:local\s+|scoped\s+)?macro_rules\b/.test(header)) return false;
  const clauses = [header.replace(/^.*?macro_rules\s*/, '')];
  for (let i = first + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\S/.test(line) && !line.startsWith('|')) break;
    if (line.trim()) clauses.push(line.trim());
    if (clauses.length > 64) return false;
  }
  const patterns = clauses.filter(s => s.startsWith('|'));
  return patterns.length > 0 && patterns.every(s => /^\|\s*\x60\(tactic\s*\|/.test(s));
}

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
  declarations: DeclarationIndex;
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
  const p4ChallengeSorryHits: CodeMatch[] = [];
  const sorryAxHits: CodeMatch[] = [];
  const admitHits: CodeMatch[] = [];
  const customAxiomHits: CodeMatch[] = [];
  const nativeDecideHits: CodeMatch[] = [];
  const printAxiomsHits: CodeMatch[] = [];
  const collectAxiomsHits: CodeMatch[] = [];

  // Lightweight per-file soundness tracking so P4 challenge-stub verification uses
  // near-zero extra memory unless a candidate challenge file actually contains `sorry`.
  const hasAnyP4Signal =
    workspace.hasChallengeFile ||
    workspace.comparatorConfigPaths.length > 0 ||
    packaging.comparatorSpecs.length > 0;
  const filesWithSorry = new Map<string, CodeMatch[]>();
  const filesWithOtherBypass = new Set<string>();
  const dirtyFiles = new Set<string>();

  const unsafeHits: CodeMatch[] = [];
  const evalHits: CodeMatch[] = [];
  const sourceInputs: SourceInput[] = [];
  const hosts = supportedPlatforms(workspace.readmePaths.map(p => snapshot.files[p] ?? '').join('\n'));
  const highRiskMetaprogHits: CodeMatch[] = [];
  const benignNotationHits: CodeMatch[] = [];
  const candidateAuditEvalPaths = new Set<string>();
  const candidateCliUnsafeMainPaths = new Set<string>();
  const candidateCliUnsafeMainHits: CodeMatch[] = [];
  let hasCollectAxiomsHelper = false;

  let hasDedicatedAxiomsFile = false;
  const declarations: DeclarationIndex = new Map();
  const auditTargets = new Set<string>();
  let hasSpecModule = false;

  let mathlibImportFiles = 0;
  let theoremCount = 0;
  const theoremLocations: Array<{ name: string; path: string }> = [];
  let defCount = 0;
  let nonVacuityWitnessCount = 0;
  let witnessCandidate: SemanticsSignals['witnessCandidate'];
  let blueprintAttrCount = 0;
  const totalizationByKind: Partial<Record<TotalizationHazardKind, number>> = {};
  const totalizationSamplesByKind = new Map<TotalizationHazardKind, TotalizationHazardHit[]>();
  let totalizationTotalHits = 0;
  const sampleTheoremNameSet = new Set<string>();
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
    if (COMPACT_SPEC_FILE_RE.test(base)) hasSpecModule = true;

    const cleaned = stripLeanComments(code);
    for (const match of cleaned.matchAll(/^[ \t]*#print[ \t]+axioms[ \t]+([\p{L}_][\p{L}\p{N}_'.]*)/gmu)) {
      auditTargets.add(match[1]!.replace(/^_root_\./, ''));
    }
    const originalLines = code.split(/\r?\n/);
    const cleanedLines = cleaned.split(/\r?\n/);
    indexDeclarations(cleanedLines, path, declarations, theoremLocations);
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
    const fileSorryHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.sorry(),
      inNonLib,
    );
    const fileSorryAxHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.sorry_ax(),
      inNonLib,
    );
    const fileAdmitHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.admit(),
      inNonLib,
    );
    const fileCustomAxiomHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.custom_axiom(),
      inNonLib,
    );
    const fileNativeDecideHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.native_decide(),
      inNonLib,
    );

    const isChallengeNamed =
      CHALLENGE_FILE_RE.test(base) ||
      (workspace.comparatorConfigPaths.length > 0 && COMPARATOR_CHALLENGES_DIR_RE.test(path));

    if (hasAnyP4Signal) {
      const hasOtherBypass =
        fileSorryAxHits.length > 0 ||
        fileAdmitHits.length > 0 ||
        fileCustomAxiomHits.length > 0 ||
        fileNativeDecideHits.length > 0;
      if (hasOtherBypass) {
        filesWithOtherBypass.add(path);
        dirtyFiles.add(path);
      }
      if (fileSorryHits.length > 0) {
        filesWithSorry.set(path, fileSorryHits);
        dirtyFiles.add(path);
      }
    } else {
      sorryHits.push(...fileSorryHits);
    }

    sorryAxHits.push(...fileSorryAxHits);
    admitHits.push(...fileAdmitHits);
    customAxiomHits.push(...fileCustomAxiomHits);
    nativeDecideHits.push(...fileNativeDecideHits);
    const filePrintAxiomsHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.print_axioms(),
      inNonLib,
    );
    const fileCollectAxiomsHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.collect_axioms(),
      inNonLib,
    );
    printAxiomsHits.push(...filePrintAxiomsHits);
    collectAxiomsHits.push(...fileCollectAxiomsHits);
    const fileHasCollectAxiomsHelper = COLLECT_AXIOMS_HELPER_RE.test(cleaned);
    if (fileHasCollectAxiomsHelper) hasCollectAxiomsHelper = true;

    const fileSourceInputs: SourceInput[] = [];
    if (/\b(?:System\.Platform|Std\.Time|IO\.getEnv)\b/.test(cleaned) && /\b(?:elab|macro)\b/.test(cleaned)) {
      const uncommented = stripLeanComments(code, { stripStrings: false }).split(/\r?\n/);
      fileSourceInputs.push(...scanSourceInputs(cleaned, originalLines, uncommented, path, inNonLib, hosts));
      sourceInputs.push(...fileSourceInputs);
    }

    // Category 2: Metaprogramming & Spec Integrity
    const fileUnsafeHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.unsafe_or_impl_by(),
      inNonLib,
    );
    const fileEvalHits = findCodeMatches(
      cleaned,
      originalLines,
      lineStarts,
      path,
      LEAN_CODE_PATTERNS.eval_cmd(),
      inNonLib,
    );
    unsafeHits.push(...fileUnsafeHits);
    evalHits.push(...fileEvalHits);
    highRiskMetaprogHits.push(
      ...findCodeMatches(
        cleaned,
        originalLines,
        lineStarts,
        path,
        LEAN_CODE_PATTERNS.high_risk_metaprog(),
        inNonLib,
      ).filter(h => !onlyTacticRules(cleanedLines, h.line - 1)),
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
    const fileTheoremCount = countMatches(cleaned, LEAN_CODE_PATTERNS.theorem_decl());
    theoremCount += fileTheoremCount;

    const fileSoundnessClean =
      fileSorryHits.length === 0 &&
      fileSorryAxHits.length === 0 &&
      fileAdmitHits.length === 0 &&
      fileCustomAxiomHits.length === 0 &&
      fileNativeDecideHits.length === 0 &&
      fileSourceInputs.length === 0;

    if (
      !inNonLib &&
      fileTheoremCount === 0 &&
      fileSoundnessClean &&
      fileUnsafeHits.length === 0 &&
      (isAuditVerificationPath(path, packageDir) ||
        filePrintAxiomsHits.length > 0 ||
        fileCollectAxiomsHits.length > 0 ||
        fileHasCollectAxiomsHelper)
    ) {
      candidateAuditEvalPaths.add(path);
    }

    if (inNonLib && isCliToolPath(path, packageDir) && fileTheoremCount === 0 && fileSoundnessClean) {
      for (const h of fileUnsafeHits) {
        if (STANDALONE_UNSAFE_MAIN_RE.test(cleanedLines[h.line - 1] ?? '')) {
          candidateCliUnsafeMainPaths.add(path);
          candidateCliUnsafeMainHits.push(h);
        }
      }
    }
    defCount += countMatches(cleaned, LEAN_CODE_PATTERNS.def_decl());
    nonVacuityWitnessCount +=
      countMatches(cleaned, LEAN_CODE_PATTERNS.non_vacuity_example()) +
      countMatches(cleaned, LEAN_CODE_PATTERNS.non_vacuity_witness_thm());

    if (!witnessCandidate) {
      for (const m of cleaned.matchAll(THEOREM_NAME_RE)) {
        const name = m[1]!;
        if (!/witness|(?:^|\.)(?:exists|nonempty)_/i.test(name)) continue;
        const statement = cleaned.slice(m.index, m.index + 800);
        if (!/:\s*(?:∃|Exists\b|Nonempty\b|let\s+\w+\s*:)/u.test(statement.split(/\n(?=\S)/)[0]!)) continue;
        witnessCandidate = { path, line: offsetToLine(lineStarts, m.index), name };
        break;
      }
    }
    const bpCleaned = countMatches(cleaned, LEAN_CODE_PATTERNS.blueprint_attr());
    const bpRaw = countMatches(code, LEAN_CODE_PATTERNS.blueprint_attr());
    blueprintAttrCount += Math.max(bpCleaned, bpRaw);

    if (!inNonLib) {
      const fileHazards = scanTotalizationHazardsInFile(
        cleaned,
        originalLines,
        lineStarts,
        path,
        inNonLib,
      );
      const isSpecFile = COMPACT_SPEC_FILE_RE.test(base);
      for (const hit of fileHazards) {
        totalizationTotalHits++;
        totalizationByKind[hit.kind] = (totalizationByKind[hit.kind] ?? 0) + 1;
        const bucket = totalizationSamplesByKind.get(hit.kind) ?? [];
        const alreadySameLine = bucket.some((b) => b.path === hit.path && b.line === hit.line);
        if (!alreadySameLine) {
          if (bucket.length < 2) {
            bucket.push(hit);
          } else if (isSpecFile && !COMPACT_SPEC_FILE_RE.test(basenamePosix(bucket[1]!.path))) {
            bucket[1] = hit;
          }
          totalizationSamplesByKind.set(hit.kind, bucket);
        }
      }
    }

    if (!isChallengeNamed && sampleTheoremNames.length < 5) {
      THEOREM_NAME_RE.lastIndex = 0;
      let tm: RegExpExecArray | null;
      while ((tm = THEOREM_NAME_RE.exec(cleaned)) !== null && sampleTheoremNames.length < 5) {
        if (tm[1] && !sampleTheoremNameSet.has(tm[1])) {
          sampleTheoremNameSet.add(tm[1]);
          sampleTheoremNames.push(tm[1]);
        }
      }
    }
  }

  // Classify P4 Challenge `sorry` hits under strict soundness guards:
  // (1) File belongs to a paired Challenge/Solution, Comparator/Challenges/*, or comparator.json challenge closure;
  // (2) No non-challenge owned module imports any file in the challenge closure;
  // (3) Paired Solution / proof modules are soundness-clean and declare every challenged theorem.
  // Only executes when at least one owned file actually has `sorry` (zero overhead on clean repos).
  if (hasAnyP4Signal && filesWithSorry.size > 0) {
    const ownedPathSet = new Set(workspace.ownedLeanPaths);
    const cleanedCache = new Map<string, string>();
    const getCleaned = (p: string): string => {
      let c = cleanedCache.get(p);
      if (c === undefined) {
        c = stripLeanComments(snapshot.files[p] ?? '');
        cleanedCache.set(p, c);
      }
      return c;
    };

    const candidateChallengeGroups: Array<{
      paths: Set<string>;
      baseDir: string;
      solutionPaths: string[];
      explicitTheoremNames?: string[];
      requireSolutionFile: boolean;
    }> = [];

    // Type A: `*Challenge.lean` paired with `*Solution.lean`
    const allSolutionPaths = workspace.ownedLeanPaths.filter((p) =>
      SOLUTION_FILE_RE.test(basenamePosix(p)),
    );
    for (const chPath of filesWithSorry.keys()) {
      const base = basenamePosix(chPath);
      if (!CHALLENGE_FILE_RE.test(base)) continue;
      const dir = dirnamePosix(chPath);
      const expectedSolBase = base.replace(/challenge\.lean$/i, 'solution.lean').toLowerCase();
      const matchedSols = allSolutionPaths.filter((sp) => {
        const sb = basenamePosix(sp);
        return (
          dirnamePosix(sp) === dir &&
          (sb.toLowerCase() === expectedSolBase || /^solution\.lean$/i.test(sb))
        );
      });
      const fallbackSols = matchedSols.length > 0 ? matchedSols : allSolutionPaths;
      candidateChallengeGroups.push({
        paths: new Set([chPath]),
        baseDir: dir,
        solutionPaths: fallbackSols,
        requireSolutionFile: true,
      });
    }

    // Type B: `Comparator/Challenges/*.lean` paired with `Comparator/*.json`
    if (workspace.comparatorConfigPaths.length > 0) {
      const compChallengePaths = new Set<string>();
      for (const p of workspace.ownedLeanPaths) {
        if (COMPARATOR_CHALLENGES_DIR_RE.test(p)) {
          compChallengePaths.add(p);
        }
      }
      if (compChallengePaths.size > 0) {
        candidateChallengeGroups.push({
          paths: compChallengePaths,
          baseDir: packageDir,
          solutionPaths: [],
          requireSolutionFile: false,
        });
      }
    }

    // Type C: Explicit `comparator.json` specifying `challenge_module` & `solution_module`
    for (const spec of packaging.comparatorSpecs) {
      if (!spec.challengeModule || !spec.solutionModule) continue;
      const specDir = dirnamePosix(spec.path);
      const chPath = resolveModuleInOwned(specDir, spec.challengeModule, ownedPathSet);
      const solPath = resolveModuleInOwned(specDir, spec.solutionModule, ownedPathSet);
      if (!chPath || !solPath) continue;

      // Walk the reachable import graph from `chPath` (excluding `solPath`), then restrict the
      // challenge group strictly to files that contain `sorry` or transitively import a `sorry`
      // file. Clean shared definition modules (e.g., `Definitions.lean` imported by both Challenge
      // and Solution) stay outside the challenge closure so they do not falsely trigger
      // `importedByNonChallenge` rejection (T20 / CompactSVGD regression).
      const reachable = new Set<string>([chPath]);
      const importedByInReachable = new Map<string, Set<string>>();
      const queue = [chPath];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const mod of extractImportedModules(getCleaned(cur))) {
          const depPath = resolveModuleInOwned(specDir, mod, ownedPathSet);
          if (depPath && depPath !== solPath) {
            let parents = importedByInReachable.get(depPath);
            if (!parents) {
              parents = new Set<string>();
              importedByInReachable.set(depPath, parents);
            }
            parents.add(cur);
            if (!reachable.has(depPath)) {
              reachable.add(depPath);
              queue.push(depPath);
            }
          }
        }
      }

      const sorryTaintedClosure = new Set<string>();
      const taintQueue: string[] = [];
      for (const p of reachable) {
        if (filesWithSorry.has(p)) {
          sorryTaintedClosure.add(p);
          taintQueue.push(p);
        }
      }
      while (taintQueue.length > 0) {
        const cur = taintQueue.shift()!;
        for (const parent of importedByInReachable.get(cur) ?? []) {
          if (!sorryTaintedClosure.has(parent)) {
            sorryTaintedClosure.add(parent);
            taintQueue.push(parent);
          }
        }
      }

      if (sorryTaintedClosure.size > 0) {
        candidateChallengeGroups.push({
          paths: sorryTaintedClosure,
          baseDir: specDir,
          solutionPaths: [solPath],
          explicitTheoremNames: spec.theoremNames.length > 0 ? spec.theoremNames : undefined,
          requireSolutionFile: true,
        });
      }
    }

    const allCandidateChallengePaths = new Set<string>();
    for (const g of candidateChallengeGroups) {
      for (const p of g.paths) allCandidateChallengePaths.add(p);
    }

    if (allCandidateChallengePaths.size > 0) {
      // Collect only the specific unqualified declaration names required by candidate challenge groups
      const groupRequired = new Map<number, Set<string>>();
      const neededDeclNames = new Set<string>();
      for (let gi = 0; gi < candidateChallengeGroups.length; gi++) {
        const g = candidateChallengeGroups[gi]!;
        const req = new Set<string>();
        if (g.explicitTheoremNames) {
          for (const t of g.explicitTheoremNames) req.add(shortDeclName(t));
        } else {
          for (const p of g.paths) {
            if (!filesWithSorry.has(p)) continue;
            THEOREM_NAME_RE.lastIndex = 0;
            let tm: RegExpExecArray | null;
            const chClean = getCleaned(p);
            while ((tm = THEOREM_NAME_RE.exec(chClean)) !== null) {
              if (tm[1]) req.add(shortDeclName(tm[1]));
            }
          }
        }
        groupRequired.set(gi, req);
        for (const r of req) neededDeclNames.add(r);
      }

      // Build candidate package roots for exact module-import resolution (avoiding false collisions
      // between e.g. `Comparator/Challenges/Foo.lean` and `MyLib/Foo.lean`).
      const resolutionRoots = new Set<string>([packageDir, '']);
      for (const g of candidateChallengeGroups) {
        resolutionRoots.add(g.baseDir);
        if (g.baseDir) resolutionRoots.add(`${g.baseDir}/Comparator`);
        resolutionRoots.add('Comparator');
      }
      const rootList = Array.from(resolutionRoots);

      // Single lightweight pass over non-challenge files: check import isolation and match needed names
      const importedByNonChallenge = new Set<string>();
      const matchedCleanDecls = new Set<string>();
      for (const p of workspace.ownedLeanPaths) {
        if (allCandidateChallengePaths.has(p)) continue;
        const cleaned = stripLeanComments(snapshot.files[p] ?? '');
        for (const mod of extractImportedModules(cleaned)) {
          for (const root of rootList) {
            const resolved = resolveModuleInOwned(root, mod, ownedPathSet);
            if (resolved && allCandidateChallengePaths.has(resolved)) {
              importedByNonChallenge.add(resolved);
            }
          }
        }
        if (!dirtyFiles.has(p) && matchedCleanDecls.size < neededDeclNames.size) {
          DECL_NAME_RE.lastIndex = 0;
          let dm: RegExpExecArray | null;
          while ((dm = DECL_NAME_RE.exec(cleaned)) !== null) {
            const full = dm[1];
            if (!full) continue;
            const short = shortDeclName(full);
            if (neededDeclNames.has(short)) matchedCleanDecls.add(short);
          }
        }
      }

      const verifiedChallengePaths = new Set<string>();
      for (let gi = 0; gi < candidateChallengeGroups.length; gi++) {
        const g = candidateChallengeGroups[gi]!;
        const groupPaths = Array.from(g.paths);
        if (groupPaths.some((p) => importedByNonChallenge.has(p))) continue;
        if (groupPaths.some((p) => filesWithOtherBypass.has(p))) continue;

        const required = groupRequired.get(gi)!;
        if (required.size === 0) continue;

        if (g.requireSolutionFile) {
          const cleanSols = g.solutionPaths.filter((sp) => !dirtyFiles.has(sp));
          if (cleanSols.length === 0) continue;

          const solDeclNames = new Set<string>();
          let solImportsLocalModule = false;
          for (const sp of cleanSols) {
            const sClean = getCleaned(sp);
            for (const d of extractNames(sClean, DECL_NAME_RE)) solDeclNames.add(d);
            const sDir = dirnamePosix(sp);
            for (const mod of extractImportedModules(sClean)) {
              if (
                resolveModuleInOwned(sDir, mod, ownedPathSet) ||
                resolveModuleInOwned(g.baseDir, mod, ownedPathSet)
              ) {
                solImportsLocalModule = true;
              }
            }
          }

          const lookupSet = solImportsLocalModule ? matchedCleanDecls : solDeclNames;
          if (!Array.from(required).every((t) => lookupSet.has(t))) continue;
        } else {
          if (!Array.from(required).every((t) => matchedCleanDecls.has(t))) continue;
        }

        for (const p of groupPaths) verifiedChallengePaths.add(p);
      }

      for (const [p, hits] of filesWithSorry.entries()) {
        if (verifiedChallengePaths.has(p)) {
          p4ChallengeSorryHits.push(...hits);
        } else {
          sorryHits.push(...hits);
        }
      }
    } else {
      for (const hits of filesWithSorry.values()) {
        sorryHits.push(...hits);
      }
    }
  }

  const hasCandidateAuditEvalHits =
    theoremCount > 0 &&
    candidateAuditEvalPaths.size > 0 &&
    evalHits.some((h) => !h.inNonLibraryPath && candidateAuditEvalPaths.has(h.path));
  const hasCandidateCliUnsafeMainHits = candidateCliUnsafeMainHits.length > 0;

  if (hasCandidateAuditEvalHits || hasCandidateCliUnsafeMainHits) {
    const isolationCleanedCache = new Map<string, string>();
    const getCleanedForIsolation = (p: string): string => {
      let c = isolationCleanedCache.get(p);
      if (c === undefined) {
        c = stripLeanComments(snapshot.files[p] ?? '');
        isolationCleanedCache.set(p, c);
      }
      return c;
    };

    if (hasCandidateAuditEvalHits) {
      const isolatedAuditPaths = findIsolatedCandidatePaths(
        workspace.ownedLeanPaths,
        candidateAuditEvalPaths,
        packageDir,
        getCleanedForIsolation,
      );
      for (const h of evalHits) {
        if (!h.inNonLibraryPath && isolatedAuditPaths.has(h.path)) {
          h.inAuditScript = true;
        }
      }
    }

    if (hasCandidateCliUnsafeMainHits) {
      const isolatedCliPaths = findIsolatedCandidatePaths(
        workspace.ownedLeanPaths,
        candidateCliUnsafeMainPaths,
        packageDir,
        getCleanedForIsolation,
      );
      for (const h of candidateCliUnsafeMainHits) {
        if (isolatedCliPaths.has(h.path)) {
          h.standaloneCliUnsafeMain = true;
        }
      }
    }
  }

  const hasAuditScript =
    collectAxiomsHits.length > 0 ||
    hasCollectAxiomsHelper ||
    [...auditTargets].some(name => declarations.has(name));

  const allCustomAxiomsInDedicatedFile =
    customAxiomHits.length > 0 &&
    customAxiomHits.every((h) => DEDICATED_AXIOMS_FILE_RE.test(basenamePosix(h.path)));

  const hasPinnedSpecPair = workspace.hasChallengeFile && workspace.hasSolutionFile;
  const hasComparatorConfig =
    packaging.ciSignals.includes('comparator') || workspace.comparatorConfigPaths.length > 0;

  const operationalCoreModel =
    workspace.ownedLeanPaths.length > 0 &&
    mathlibImportFiles === 0 &&
    !packaging.hasMathlibDep;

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

  const totalizationSamples: TotalizationHazardHit[] = Array.from(
    totalizationSamplesByKind.entries(),
  )
    .sort(([a], [b]) => TOTALIZATION_HAZARD_META[a].triageRank - TOTALIZATION_HAZARD_META[b].triageRank)
    .flatMap(([, list]) => list);

  return {
    declarations,
    soundness: {
      sorryHits,
      p4ChallengeSorryHits,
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
      sourceInputs,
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
      witnessCandidate,
      blueprintAttrCount,
      hasBlueprintDir: workspace.hasBlueprintDir,
      authoringParadigm,
      theoremLocations,
      sampleTheoremNames,
      totalizationHazards: {
        totalHits: totalizationTotalHits,
        byKind: totalizationByKind,
        samples: totalizationSamples,
      },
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
