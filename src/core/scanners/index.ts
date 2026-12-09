import { scanLeanCorpus } from './lean-files';
import { buildAxiomAuditTemplate } from './axiom-template';
import { scanPackageEvidence } from './package-evidence';
import { scanPackaging } from './packaging';
import { scanProvenance } from './provenance';
import type { ExtractedSignals, RepoSnapshot, ScopedWorkspace } from '../types';

export { scanPackaging };

/**
 * Runs all six deterministic scanners over a scoped repository workspace.
 */
export function extractAllSignals(
  snapshot: RepoSnapshot,
  workspace: ScopedWorkspace,
): ExtractedSignals {
  const packaging = scanPackaging(snapshot, workspace);
  const corpus = scanLeanCorpus(snapshot, workspace, packaging);
  const provenance = scanProvenance(snapshot, workspace, corpus.declarations);

  // Upgrade paradigm to P3 if companion LaTeX carries synchronized blueprint macros
  if (
    corpus.semantics.authoringParadigm === 'P1' &&
    provenance.latex &&
    (provenance.latex.inputleannode > 0 ||
      provenance.latex.lean_macro > 0 ||
      provenance.latex.leanblueprint_pkg > 0)
  ) {
    corpus.semantics.authoringParadigm = 'P3';
  }

  const axiomAudit = buildAxiomAuditTemplate(
    snapshot,
    workspace,
    packaging,
    corpus.declarations,
    provenance.mappedTheorems,
  );

  return {
    axiomAuditTemplate: axiomAudit.content,
    axiomAuditTargets: axiomAudit.targets,
    packageEvidence: scanPackageEvidence(snapshot, workspace, corpus.semantics.theoremCount),
    soundness: corpus.soundness,
    metaprog: corpus.metaprog,
    packaging,
    semantics: corpus.semantics,
    scale: corpus.scale,
    provenance,
  };
}
