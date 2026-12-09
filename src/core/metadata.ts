export const TOOL_META = {
  name: 'cLEANsheet',
  tagline: 'Deterministic, zero-LLM auditor for Lean 4 GitHub repositories',
  version: '2.11.0',
  schemaVersion: 'cleansheet-report.v1' as const,
  dynamicSchemaVersion: 'cleansheet-dynamic.v2' as const,
  rubricVersion: '1.1.0' as const,
  verifierVersion: '2.2.0',
  sandboxImage: 'ghcr.io/anrgusc/cleansheet-sandbox:v2',
  verifyWorkflowPath: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml',
  verifyWorkflowRef: 'ANRGUSC/cLEANsheet/.github/workflows/verify.yml@v2',
  reviewerForkTemplateUrl: 'https://github.com/ANRGUSC/cLEANsheet/tree/main/v2/reviewer-fork',
  compactCeilingLoc: 15_000,
  repoOwner: 'ANRGUSC',
  repoName: 'cLEANsheet',
  repoUrl: 'https://github.com/ANRGUSC/cLEANsheet',
  orgUrl: 'https://github.com/ANRGUSC',
  anrgUrl: 'https://anrg.usc.edu/',
  pagesUrl: 'https://anrgusc.github.io/cLEANsheet/',
  citeUrl: 'https://anrgusc.github.io/cLEANsheet/?cite=1',
  proofRosettaRepoUrl: 'https://github.com/ANRGUSC/proof-rosetta',
  proofRosettaDemoUrl: 'https://anrgusc.github.io/markov-block-hierarchy-proof-atlas/',
  studyRepoUrl: 'https://github.com/ANRGUSC/lean-engineering-study',
  arxivId: '2612.09157',
  paperUrl: 'https://arxiv.org/abs/2612.09157',
  paperPdfUrl: 'https://arxiv.org/pdf/2612.09157',
  taxonomyUrl:
    'https://github.com/ANRGUSC/lean-engineering-study/blob/main/docs/proof-methods.md',
  license: 'BSD-3-Clause',
  copyright: 'Copyright (c) 2026, ANRG USC',
} as const;

export const CITATION_META = {
  authors: 'Scott Moeller and Bhaskar Krishnamachari',
  bibtexAuthors: 'Moeller, Scott and Krishnamachari, Bhaskar',
  shortTitle: 'Lean Adoption in Engineering Research',
  title:
    'Lean Adoption in Engineering Research: A Longitudinal Empirical Study of arXiv Preprints and Formal Proof Artifacts',
  year: 2026,
  arxivId: TOOL_META.arxivId,
  primaryClass: 'cs.SE',
  /** Permanent arXiv abstract page (used in citations). */
  paperUrl: TOOL_META.paperUrl,
  /** arXiv PDF (used for direct "PDF" links in the UI). */
  paperPdfUrl: TOOL_META.paperPdfUrl,
  studyUrl: TOOL_META.studyRepoUrl,
} as const;

export function formatPlainTextCitation(): string {
  return `${CITATION_META.authors} (${CITATION_META.year}). "${CITATION_META.title}." arXiv:${CITATION_META.arxivId} [${CITATION_META.primaryClass}]. ${CITATION_META.paperUrl}`;
}

export function formatBibtexCitation(): string {
  return [
    '@misc{moeller2026lean_engineering,',
    `  author        = {${CITATION_META.bibtexAuthors}},`,
    `  title         = {${CITATION_META.title}},`,
    `  year          = {${CITATION_META.year}},`,
    `  eprint        = {${CITATION_META.arxivId}},`,
    '  archivePrefix = {arXiv},',
    `  primaryClass  = {${CITATION_META.primaryClass}},`,
    `  howpublished  = {arXiv:${CITATION_META.arxivId} [${CITATION_META.primaryClass}]},`,
    `  url           = {${CITATION_META.paperUrl}}`,
    '}',
  ].join('\n');
}

export const GRADING_CATEGORIES = [
  {
    id: 1,
    key: 'soundness_tcb',
    title: 'Soundness & TCB Hygiene',
    surveyModes: 'Layer B — Mode #6',
    summary: 'Checks sorry, tactic admit, custom axioms, native_decide, and axiom audit scripts.',
  },
  {
    id: 2,
    key: 'metaprogramming_spec',
    title: 'Metaprogramming & Spec Integrity',
    surveyModes: 'Layer B — Modes #5 & #7',
    summary: 'Flags unsafe, implemented_by/extern/csimp, compile-time #eval/run_cmd, macro/elab/fixity overrides, and P4 spec locks.',
  },
  {
    id: 3,
    key: 'build_packaging',
    title: 'Build Reproducibility & Packaging',
    surveyModes: 'Layer C — Mode #12',
    summary: 'Verifies lean-toolchain, lakefile.*, lake-manifest.json, escaping relative paths, and CI.',
  },
  {
    id: 4,
    key: 'semantic_grounding',
    title: 'Semantic Grounding & Authoring Paradigm',
    surveyModes: 'Layer A Proxies — Modes #1, #3, #4',
    summary: 'Measures Mathlib anchoring (with Core-model guard), non-vacuity witnesses, default-value totalization hazards, and P1/P3/P4 signals.',
  },
  {
    id: 5,
    key: 'scale_modularity',
    title: 'Scale, Modularity & Proof Bloat',
    surveyModes: 'Layer C — Mode #10',
    summary: 'Computes paper-owned LoC (excluding vendored/scratch trees), spec isolation, and bloat thresholds.',
  },
  {
    id: 6,
    key: 'provenance_alignment',
    title: 'Provenance, Scope & Manuscript Alignment',
    surveyModes: 'Layer A/C — Modes #2 & #12',
    summary: 'Checks README theorem correspondence tables, license, AI disclosure, and optional LaTeX parity.',
  },
] as const;
