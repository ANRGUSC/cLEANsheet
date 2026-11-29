import { CITATION_META, TOOL_META } from '../../core/metadata';
import { h } from '../dom';

/**
 * Helper to open and smoothly scroll to the Paper Terminology & Certification Guide
 * from any contextual citation link on the page.
 */
export function openGlossaryPanel(): void {
  const panel = document.getElementById('paper-glossary') as HTMLDetailsElement | null;
  if (panel) {
    panel.open = true;
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

/**
 * Renders a collapsed-by-default expandable glossary explaining cLEANsheet's two-stage
 * certification ladder and the terminology from Moeller & Krishnamachari (2026),
 * "Lean Adoption in Engineering Research".
 */
export function renderGlossaryPanel(): HTMLElement {
  return h(
    'details',
    { className: 'card quiet-details glossary-box', id: 'paper-glossary' },
    h(
      'summary',
      { className: 'quiet-summary' },
      h(
        'div',
        { className: 'glossary-summary-left' },
        h('span', { className: 'pill' }, 'Terminology & Guide'),
        h(
          'span',
          { className: 'glossary-teaser' },
          'Static vs. Verified Gold · Trust Layers A–C · Failure Modes #1–#12 · P1 / P3 / P4',
        ),
      ),
      h('span', { className: 'quiet-toggle' }, 'Expand'),
    ),
    h(
      'div',
      { className: 'quiet-body glossary-body' },
      h(
        'div',
        { className: 'glossary-paper-bar' },
        h(
          'span',
          null,
          'Terminology is defined in ',
          h('strong', null, `${CITATION_META.authors} (${CITATION_META.year})`),
          ', ',
          h('em', null, `"${CITATION_META.shortTitle}"`),
          '.',
        ),
        h(
          'div',
          { className: 'inline-actions' },
          h(
            'a',
            {
              className: 'btn btn-small btn-secondary',
              href: TOOL_META.paperPdfUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            'Read Paper PDF ↗',
          ),
          h(
            'a',
            {
              className: 'btn btn-small btn-ghost',
              href: TOOL_META.taxonomyUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            '12-Mode Taxonomy ↗',
          ),
          h(
            'a',
            {
              className: 'btn btn-small btn-ghost',
              href: TOOL_META.studyRepoUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            'Replication Repo ↗',
          ),
        ),
      ),

      h(
        'div',
        { className: 'glossary-grid' },
        h(
          'section',
          { className: 'glossary-group' },
          h('h3', { className: 'glossary-group-title' }, 'Certification Ladder (Stages 1 & 2)'),
          h(
            'dl',
            { className: 'glossary-dl' },
            h('dt', null, 'cLEANsheet Static Bronze / Silver / Gold (Stage 1)'),
            h(
              'dd',
              null,
              'Instant in-browser hygiene grade across 6 deterministic source checks. Static Gold means zero detected source red flags—it is Stage 1, not the highest certification.',
            ),
            h('dt', null, 'cLEANsheet Verified Gold (Stage 2 — Highest Certification)'),
            h(
              'dd',
              null,
              'Awarded only after Static Gold PLUS an isolated offline clean-room lake build (--network=none) and Lean.collectAxioms check backed by GitHub OIDC + Sigstore attestation.',
            ),
            h('dt', null, 'Self-Reported Dynamic Result'),
            h(
              'dd',
              null,
              'Dynamic build JSON uploaded from a local Docker run without Sigstore OIDC provenance; inspected side-by-side but never promoted to Verified Gold.',
            ),
          ),
        ),

        h(
          'section',
          { className: 'glossary-group' },
          h('h3', { className: 'glossary-group-title' }, 'Three Trust Layers & Failure Modes'),
          h(
            'dl',
            { className: 'glossary-dl' },
            h('dt', null, 'Layer A — Semantic Fidelity (Modes #1–#4)'),
            h(
              'dd',
              null,
              'Does the Lean statement match the paper? Mode #1: statement/proof drift; Mode #2: scope downgrading; Mode #3: definition smuggling (loss of Mathlib anchoring); Mode #4: junk values (e.g., 1/0 = 0) & vacuous truth.',
            ),
            h('dt', null, 'Layer B — Kernel & Soundness Integrity (Modes #5–#7)'),
            h(
              'dd',
              null,
              'Was it legitimately proved? Mode #5: notation/harness hijacking; Mode #6: sorry, transitive sorryAx, custom axioms, or native_decide; Mode #7: unsafe, implemented_by, or compile-time #eval bypasses.',
            ),
            h('dt', null, 'Layer C — Reproducibility & Maintainability (Modes #10, #12)'),
            h(
              'dd',
              null,
              'Can others rebuild and inspect it? Mode #10: proof bloat & intelligibility debt (>15k LoC); Mode #12: packaging omissions (missing lean-toolchain, lakefile, pinned lake-manifest.json, or escaping ../ paths).',
            ),
          ),
        ),

        h(
          'section',
          { className: 'glossary-group' },
          h('h3', { className: 'glossary-group-title' }, 'Authoring Paradigms'),
          h(
            'dl',
            { className: 'glossary-dl' },
            h('dt', null, 'Standard / Paper-First (P1)'),
            h(
              'dd',
              null,
              'Informal mathematical arguments are written first, then formalized into a companion Lean repository.',
            ),
            h('dt', null, 'Synchronized Blueprint (P3)'),
            h(
              'dd',
              null,
              'Uses a Lean blueprint (\\leanok, \\uses, dependency graph) linking manuscript exposition directly to Lean declarations.',
            ),
            h('dt', null, 'Pinned Specification (P4)'),
            h(
              'dd',
              null,
              'Fixes target theorem signatures up front in a Spec / Challenge file before proof search in Solution (checked with comparator).',
            ),
            h('dt', null, 'Zero-Mathlib Core Model'),
            h(
              'dd',
              null,
              'Operational software, protocol, or hardware verification written in pure Lean 4 Core without Mathlib dependencies.',
            ),
          ),
        ),
      ),
    ),
  );
}
