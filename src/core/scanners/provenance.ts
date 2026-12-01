import { scanLatexSource } from '../lexer/latex';
import type { LatexSignals, ProvenanceSignals, RepoSnapshot, ScopedWorkspace } from '../types';

const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{2,}:?\s*\|/m;
const TABLE_THEOREM_ROW_RE =
  /\|[^\n]*(?:\btheorem\b|\blemma\b|\bproposition\b|\bcorollary\b|\bthm\.?\b|\bclaim\b)[^\n]*\|/i;
const TABLE_LEAN_REF_RE = /\|[^\n]*(?:\.lean\b|`[A-Za-z0-9_'.]+`)[^\n]*\|/i;

const SCOPE_NOTE_RE =
  /\b(?:scope|limitations?|caveats?|assumptions?|not\s+formalized|unformalized|partially\s+formalized|remaining\s+gaps?|trust\s+boundar(?:y|ies)|manuscript\s+findings?|known\s+(?:issues?|gaps?|differences?)|pending\s+(?:co-?author\s+)?review)\b/i;

const AI_DISCLOSURE_RE =
  /\b(?:Claude|GPT-[456]|o[134]-|Gemini|DeepSeek|Aristotle|AlphaProof|LeanCopilot|Goedel-Prover|Kimina|Harmonic|Cursor|Codex|Antigravity|autoformaliz\w*|AI[- ]assisted|LLM[- ]assisted|large\s+language\s+model|human\s+audit|provenance)\b/i;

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

  const hasCorrespondenceTable = allDocTexts.some(
    (doc) =>
      TABLE_SEPARATOR_RE.test(doc) &&
      TABLE_THEOREM_ROW_RE.test(doc) &&
      TABLE_LEAN_REF_RE.test(doc),
  );

  const hasScopeNote = SCOPE_NOTE_RE.test(combinedDocs);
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
    hasScopeNote,
    hasAiDisclosureInReadme,
    readmeDisclosesAxioms,
    hasLicense,
    licenseSpdx: snapshot.githubLicenseSpdx ?? undefined,
    latex,
  };
}
