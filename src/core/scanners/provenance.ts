import { scanLatexSource } from '../lexer/latex';
import type { LatexSignals, ProvenanceSignals, RepoSnapshot, ScopedWorkspace } from '../types';

import type { DeclarationIndex } from './declaration-index';

const PAPER_ITEM = /\b(?:theorem|lemma|proposition|corollary|definition|algorithm|equation|section)\s+(?:[A-Z]\.)?\d+(?:\.\d+)*/gi;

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
  const readmeTexts = workspace.readmePaths
    .map((p) => snapshot.files[p] ?? '')
    .filter((t) => t.trim().length > 0);
  const companionDocPaths = workspace.companionDocPaths.filter(
    (p) => (snapshot.files[p] ?? '').trim().length > 0,
  );
  const companionDocTexts = companionDocPaths.map((p) => snapshot.files[p] ?? '');
  const allDocTexts = [...readmeTexts, ...companionDocTexts];
  const combinedDocs = allDocTexts.join('\n\n');
  const hasReadme = readmeTexts.length > 0;

  let mapping: ProvenanceSignals['mapping'];
  let unresolvedTable: ProvenanceSignals['unresolvedTable'];
  for (const path of [...workspace.readmePaths, ...companionDocPaths]) {
    // A monorepo README can describe a sibling paper.
    if (workspace.subdirPrefix && !path.startsWith(workspace.subdirPrefix)) continue;
    const lines = (snapshot.files[path] ?? '').split(/\r?\n/);
    for (const [i, line] of lines.entries()) {
      if (/^\s*#/.test(line)) continue;
      const cells = line.trim().startsWith('|') ? line.trim().slice(1).split('|') : undefined;
      const label = cells?.[0] ?? line;
      const references = cells ? cells.slice(1).join('|') : line;
      const items = label.match(PAPER_ITEM) ?? [];
      // In a table, "Section 1, Theorem 2" identifies the theorem in context.
      const specific = items.filter(s => !/^section/i.test(s));
      const labels = cells ? label.match(/\b(?:thm|lem|prop|cor|eq|def):[\w.-]+/gi) ?? [] : [];
      const candidates = specific.length ? specific : items.length ? items : labels;
      if (cells && /(?:\x60|\.lean\b)/.test(references) && /\w/.test(label) && !unresolvedTable) {
        unresolvedTable = { path, line: i + 1 };
      }
      if (candidates.length !== 1) continue;
      const refs = [...references.matchAll(/\x60([\p{L}_][\p{L}\p{N}_'.]*)\x60/gu)]
        .map(m => declarations.get(m[1]!)).filter(d => d != null);
      if (!refs.length || (refs.length > 1 && !cells)) continue;
      mapping = { path, line: i + 1, item: candidates[0]!, declaration: refs[0]! };
      break;
    }
    if (mapping) break;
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
    unresolvedTable: mapping ? undefined : unresolvedTable,
    hasScopeNote,
    hasAiDisclosureInReadme,
    readmeDisclosesAxioms,
    hasLicense,
    licenseSpdx: snapshot.githubLicenseSpdx ?? undefined,
    latex,
  };
}
