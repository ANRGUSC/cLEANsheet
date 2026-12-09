import { scanLatexSource } from '../lexer/latex';
import { basenamePosix, classifyExcludedPath, dirnamePosix, normalizePosixPath } from '../scope';
import type { LatexSignals, ProvenanceSignals, RepoSnapshot, ScopedWorkspace } from '../types';

import type { DeclarationIndex } from './declaration-index';

const PAPER_ITEM = /\b(?:theorem|lemma|proposition|corollary|definition|algorithm|equation|section)\s+(?:[A-Z]\.)?\d+(?:\.\d+)*/gi;
const PAPER_LABEL_RE = /\b(?:thm|lem|prop|cor|eq|def):[\w.-]+/gi;
const CORRESPONDENCE_LABEL_HINT_RE =
  /\b(?:theorem|lemma|proposition|corollary|definition|algorithm|equation|section|claim|result|thm|lem|prop|cor|eq|def)\b/i;

const SINGLE_PAPER_CODE_SUBDIR_RE =
  /^(?:lean|lean4|lean[-_]proofs|formalization|formalizations|proofs?|formal|verification|src|code)(?:\/[^/]+)?$/i;
const GENERIC_SUBDIR_LEAVES = new Set([
  'lean',
  'lean4',
  'lean-proofs',
  'lean_proofs',
  'formalization',
  'formalizations',
  'proof',
  'proofs',
  'formal',
  'verification',
  'src',
  'code',
  'main',
]);
const MULTI_PAPER_ROOT_DOC_RE =
  /\b(?:formal-papers|monorepo|collection\s+of\s+(?:formalized\s+)?papers|multiple\s+papers|papers\s+in\s+this\s+repository)\b/i;
const APPLIES_TO_ALL_PACKAGES_RE =
  /\b(?:all|every|each)\s+(?:the\s+)?(?:packages?|papers?|formalizations?|subdirectories|artifacts?)\b/i;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasSiblingPackageOutsideSubdir(allPaths: string[], subdirPrefix: string): boolean {
  const subdir = subdirPrefix.replace(/\/$/, '');
  const isSinglePaperCodeDir = SINGLE_PAPER_CODE_SUBDIR_RE.test(subdir);
  const topSegment = subdir.split('/')[0] ?? '';

  for (const raw of allPaths) {
    const p = normalizePosixPath(raw);
    if (classifyExcludedPath(p) || p.startsWith(subdirPrefix)) continue;
    const base = basenamePosix(p).toLowerCase();
    const isPkgMarker =
      base === 'lakefile.toml' || base === 'lakefile.lean' || base === 'formalization.yaml';
    if (!isPkgMarker && !p.endsWith('.lean')) continue;
    const dir = dirnamePosix(p);
    if (!dir || subdirPrefix.startsWith(`${dir}/`)) continue;
    if (!isPkgMarker && isSinglePaperCodeDir && (dir === topSegment || dir.startsWith(`${topSegment}/`))) {
      continue;
    }
    return true;
  }
  return false;
}

function scopedAncestorText(
  text: string,
  snapshot: RepoSnapshot,
  workspace: ScopedWorkspace,
  hasSibling: boolean,
): string {
  const subdir = workspace.subdirPrefix.replace(/\/$/, '');
  const hasPackageManifest = snapshot.allPaths.some(
    (p) => normalizePosixPath(p) === `${workspace.subdirPrefix}formalization.yaml`,
  );
  const isSinglePaperLayout =
    SINGLE_PAPER_CODE_SUBDIR_RE.test(subdir) &&
    !hasSibling &&
    !hasPackageManifest &&
    !MULTI_PAPER_ROOT_DOC_RE.test(text);
  if (isSinglePaperLayout) return text;

  const targets: string[] = [subdir];
  if (snapshot.arxivId?.trim()) targets.push(snapshot.arxivId.trim());
  const leaf = basenamePosix(subdir);
  if (leaf.length >= 4 && !GENERIC_SUBDIR_LEAVES.has(leaf.toLowerCase())) {
    targets.push(leaf);
  }
  // A final period is punctuation. A dot followed by another name component
  // belongs to the identifier (e.g. "paper.extra").
  const targetNames = targets.map(escapeRegExp).join('|');
  const target = new RegExp(`(?<![\\w.-])(?:${targetNames})(?![\\w-]|\\.[\\w-])`, 'i');
  const scopeLabel = new RegExp(
    `^\\s*For\\s+(?:\x60?(?:${targetNames})\x60?(?:\\s+only)?|${APPLIES_TO_ALL_PACKAGES_RE.source}(?:\\s+in\\s+this\\s+repository)?)[.:]\\s*$`, 'i',
  );
  const applies = (s: string) => target.test(s) || APPLIES_TO_ALL_PACKAGES_RE.test(s);
  if (!applies(text)) return '';

  // A scope heading or a standalone "For …:" label owns its following text.
  // An ordinary sentence about all packages contributes only its own evidence.
  // Keep the original line positions for the scorecard's source links.
  let sectionApplies = false;
  return text.split(/\r?\n/).map(line => {
    const parts = line.split(/(?<=[.!?;])\s+/);
    return parts.filter(part => {
      const explicit = applies(part);
      if (/^\s*#{1,6}\s/.test(part)) {
        sectionApplies = explicit;
      } else if (/^\s*For\s/i.test(part)) {
        sectionApplies = scopeLabel.test(part);
      }
      return explicit || sectionApplies;
    }).join(' ');
  }).join('\n');
}

const SCOPE_NOTE_RE =
  /\b(?:scope|limitations?|caveats?|assumptions?|not\s+formalized|unformalized|partially\s+formalized|remaining\s+gaps?|trust\s+boundar(?:y|ies)|manuscript\s+findings?|known\s+(?:issues?|gaps?|differences?)|pending\s+(?:co-?author\s+)?review)\b/i;

const AI_DISCLOSURE_RE =
  /\b(?:Claude|GPT-[456]|o[134]-|Gemini|DeepSeek|Aristotle|AlphaProof|LeanCopilot|Goedel-Prover|Kimina|Harmonic|Cursor|Codex|Antigravity|autoformaliz\w*|AI[- ]generated\s+(?:(?:Lean\s*4|mathematical)\s+)?formalization|AI[- ]assisted|LLM[- ]assisted|large\s+language\s+model|human\s+audit|provenance)\b/i;

const AXIOM_DISCLOSURE_RE =
  /\b(?:Axioms?\.lean|custom\s+axioms?|external\s+axioms?|additional\s+axioms?|oracle\s+axiom|postulated\s+axioms?|declared\s+axioms?)\b/i;

/**
 * Extracts Category 6 (Provenance, Scope Transparency & Manuscript Alignment) signals
 * from README*, companion scope/correspondence docs (SCOPE.md, REPRODUCIBILITY.md,
 * THEOREMS.md, COVERAGE.md, AUDIT.md), LICENSE*, and optional companion `.tex` files.
 */
export function scanProvenance(
  snapshot: RepoSnapshot,
  workspace: ScopedWorkspace,
  declarations: DeclarationIndex,
): ProvenanceSignals {
  const hasSibling = workspace.subdirPrefix
    ? hasSiblingPackageOutsideSubdir(snapshot.allPaths, workspace.subdirPrefix)
    : false;
  const scopedText = (docPath: string): string => {
    const text = snapshot.files[docPath] ?? '';
    if (!workspace.subdirPrefix || docPath.startsWith(workspace.subdirPrefix)) return text;
    return scopedAncestorText(text, snapshot, workspace, hasSibling);
  };
  const docs = new Map<string, string>();
  for (const path of [...workspace.readmePaths, ...workspace.companionDocPaths]) {
    const text = scopedText(path);
    if (text.trim()) docs.set(path, text);
  }
  const hasReadme = workspace.readmePaths.some(p => docs.has(p));
  const companionDocPaths = workspace.companionDocPaths.filter(p => docs.has(p));
  const combinedDocs = [...docs.values()].join('\n\n');

  let mapping: ProvenanceSignals['mapping'];
  const mappedTheorems: string[] = [];
  const seenMapped = new Set<string>();
  const addMappedTheorem = (name: string): void => {
    const clean = name.replace(/^_root_\./, '');
    if (!clean || seenMapped.has(clean)) return;
    seenMapped.add(clean);
    mappedTheorems.push(clean);
  };
  let unresolvedTable: ProvenanceSignals['unresolvedTable'];
  for (const [path, text] of docs) {
    const lines = text.split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      if (/^\s*#/.test(line)) continue;
      const trimmed = line.trim();
      const rawCells = trimmed.startsWith('|') ? trimmed.slice(1).split('|') : undefined;
      const cells = rawCells && rawCells.at(-1)?.trim() === '' ? rawCells.slice(0, -1) : rawCells;
      let label = cells?.[0] ?? line;
      let references = cells ? cells.slice(1).join('|') : line;
      if (cells && cells.length > 1) {
        const hasItemOrLabel = (cell: string) =>
          Boolean(cell.match(PAPER_ITEM)?.length || cell.match(PAPER_LABEL_RE)?.length);
        if (!hasItemOrLabel(label)) {
          const itemIdx = cells.findIndex((c, idx) => idx > 0 && hasItemOrLabel(c));
          if (itemIdx > 0) {
            label = cells[itemIdx]!;
            references = cells.filter((_, idx) => idx !== itemIdx).join('|');
          }
        }
      }
      const items = label.match(PAPER_ITEM) ?? [];
      // In a table, "Section 1, Theorem 2" identifies the theorem in context.
      const specific = items.filter(s => !/^section/i.test(s));
      const labels = cells ? label.match(PAPER_LABEL_RE) ?? [] : [];
      const candidates = specific.length ? specific : items.length ? items : labels;
      const codeRefs = [...references.matchAll(/\x60([\p{L}_][\p{L}\p{N}_'.]*)\x60/gu)]
        .map(m => m[1]!.replace(/^_root_\./, ''));
      const hasLeanFileRef = /\.lean\b/i.test(references);
      const hasOwnedDeclRef = codeRefs.some(name => declarations.has(name));
      if (
        cells &&
        /\w/.test(label) &&
        !unresolvedTable &&
        (hasLeanFileRef ||
          hasOwnedDeclRef ||
          (/\x60/.test(references) && CORRESPONDENCE_LABEL_HINT_RE.test(label)))
      ) {
        unresolvedTable = { path, line: i + 1 };
      }
      if (candidates.length !== 1) continue;
      const refs = codeRefs.map(name => declarations.get(name)).filter(d => d != null);
      if (refs.length && (refs.length === 1 || cells)) {
        if (!mapping) {
          mapping = { path, line: i + 1, item: candidates[0]!, declaration: refs[0]! };
        }
      }
      const isTheoremClaim = /^(?:theorem|lemma|proposition|corollary|thm:|lem:|prop:|cor:)/i.test(candidates[0]!);
      const exportedRefs = refs.filter(d => d.exportedTheorem);
      if (exportedRefs.length && (refs.length === 1 || cells)) {
        for (const thm of exportedRefs) addMappedTheorem(thm.name);
      } else if (isTheoremClaim) {
        const declCodeRefs = codeRefs.filter(name => !/\.lean$/i.test(name));
        for (const ref of declCodeRefs) {
          if (cells || declarations.has(ref)) {
            addMappedTheorem(ref);
          }
        }
      }
    }
  }
  const hasCorrespondenceTable = Boolean(mapping);

  const hasScopeNote = combinedDocs.split(/\r?\n/).some((line, i, lines) => {
    if (!SCOPE_NOTE_RE.test(line)) return false;
    if (!/^\s*#/.test(line)) return line.trim().split(/\s+/).length >= 3;
    const body = lines.slice(i + 1, i + 5).find(s => s.trim());
    return Boolean(body && !/^\s*#/.test(body) && body.trim().split(/\s+/).length >= 4);
  });
  const hasAiDisclosureInReadme = AI_DISCLOSURE_RE.test(combinedDocs);
  const readmeDisclosesAxioms = AXIOM_DISCLOSURE_RE.test(combinedDocs);

  const hasLicense =
    workspace.licensePaths.length > 0 ||
    Boolean(snapshot.githubLicenseSpdx && snapshot.githubLicenseSpdx !== 'NOASSERTION');

  // Aggregate companion .tex files (both in-repo and external from arXiv/dropzone)
  const texSources: string[] = [];
  for (const p of workspace.inRepoTexPaths) {
    const txt = snapshot.files[p];
    if (txt) texSources.push(txt);
  }
  if (snapshot.externalTexFiles) {
    for (const txt of Object.values(snapshot.externalTexFiles)) {
      if (txt) texSources.push(txt);
    }
  }

  let latex: LatexSignals | undefined;
  if (texSources.length > 0) {
    let inputleannode = 0;
    let lean_macro = 0;
    let blueprint_uses = 0;
    let leanblueprint_pkg = 0;
    let theorem_envs = 0;
    const agentSet = new Set<string>();

    for (const tex of texSources) {
      const s = scanLatexSource(tex);
      inputleannode += s.inputleannode;
      lean_macro += s.lean_macro;
      blueprint_uses += s.blueprint_uses;
      leanblueprint_pkg += s.leanblueprint_pkg;
      theorem_envs += s.theorem_envs;
      for (const tool of s.agent_tools) {
        agentSet.add(tool);
      }
    }

    latex = {
      texFileCount: texSources.length,
      inputleannode,
      lean_macro,
      blueprint_uses,
      leanblueprint_pkg,
      theorem_envs,
      agent_tools: Array.from(agentSet).sort(),
    };
  }

  return {
    hasReadme,
    companionDocPaths,
    hasCorrespondenceTable,
    mapping,
    mappedTheorems: mappedTheorems.length ? mappedTheorems : undefined,
    unresolvedTable: mapping ? undefined : unresolvedTable,
    hasScopeNote,
    hasAiDisclosureInReadme,
    readmeDisclosesAxioms,
    hasLicense,
    licenseSpdx: snapshot.githubLicenseSpdx ?? undefined,
    latex,
  };
}
