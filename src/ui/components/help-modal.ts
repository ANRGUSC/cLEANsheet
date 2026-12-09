import {
  CITATION_META,
  formatBibtexCitation,
  formatPlainTextCitation,
  TOOL_META,
} from '../../core/metadata';
import { clearNode, copyToClipboard, flashButtonLabel, h } from '../dom';

export type HelpModalTab = 'glossary' | 'limitations' | 'cite';

const MODAL_ID = 'cleansheet-help-modal';
let currentTab: HelpModalTab = 'glossary';
let keydownBound = false;

export function buildGlossaryContent(): HTMLElement {
  return h(
    'div',
    { className: 'glossary-body', id: 'paper-glossary' },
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
        h(
          'a',
          {
            className: 'btn btn-small btn-ghost',
            href: TOOL_META.proofRosettaRepoUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            title: 'Companion skill for statement-locked formalization and Folio proof explorers',
          },
          'Proof Rosetta ↗',
        ),
      ),
    ),
    h(
      'div',
      { className: 'glossary-grid' },
      h(
        'section',
        { className: 'glossary-group' },
        h('h3', { className: 'glossary-group-title' }, 'Certification Ladder (Steps 1 & 2)'),
        h(
          'dl',
          { className: 'glossary-dl' },
          h('dt', null, 'Step 1 · Static Bronze / Silver / Gold'),
          h(
            'dd',
            null,
            'Instant in-browser hygiene grade across 6 deterministic source checks. Static Gold means zero detected source red flags—it is Step 1 of 2.',
          ),
          h('dt', null, 'Step 2 · cLEANsheet Verified Gold (Highest)'),
          h(
            'dd',
            null,
            'Awarded only after completing BOTH Step 1 (Static Gold) AND Step 2 (offline clean-room lake build --network=none + Lean.collectAxioms backed by GitHub OIDC + Sigstore attestation).',
          ),
          h('dt', null, 'Sigstore / Cryptographic Build Attestation'),
          h(
            'dd',
            null,
            'GitHub Actions signs the clean-room build output using short-lived OIDC identity tokens and Sigstore transparency logs, cryptographically binding the exact commit SHA, offline Docker build result, and Lean.collectAxioms output to the ANRGUSC/cLEANsheet workflow. Reviewers can independently verify the result without having to trust third-party claims.',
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
            'Can others rebuild and inspect it? Mode #10: proof bloat & intelligibility debt (>15k LoC); Mode #12: packaging omissions (missing lean-toolchain, lakefile, default target, pinned lake-manifest.json, or escaping ../ paths).',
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
  );
}

export function buildLimitationsContent(): HTMLElement {
  return h(
    'div',
    { className: 'limitations-body', id: 'scope-limitations' },
    h(
      'p',
      { className: 'limitations-intro' },
      'Grounded in ',
      h(
        'a',
        { href: TOOL_META.paperPdfUrl, target: '_blank', rel: 'noopener noreferrer' },
        `${CITATION_META.authors} (${CITATION_META.year}), "${CITATION_META.shortTitle}" (PDF ↗)`,
      ),
      ' and its ',
      h(
        'a',
        { href: TOOL_META.taxonomyUrl, target: '_blank', rel: 'noopener noreferrer' },
        '12-mode failure taxonomy ↗',
      ),
      ', cLEANsheet surfaces four explicit boundaries:',
    ),
    h(
      'ol',
      { className: 'limitations-list' },
      h(
        'li',
        null,
        h('strong', null, 'Static Hygiene ≠ Compiling Proof (v1 Boundary): '),
        'Passing all v1 static checks confirms the absence of overt textual red flags (',
        h('code', null, 'sorry'),
        ', ',
        h('code', null, 'admit'),
        ', ',
        h('code', null, 'native_decide'),
        ', undisclosed custom axioms, ',
        h('code', null, 'unsafe'),
        ') and strong packaging hygiene, but does not execute ',
        h('code', null, 'lake build'),
        ' or prove that imported external packages are free of transitive ',
        h('code', null, 'sorryAx'),
        '. Full kernel ground truth requires offline clean-room dynamic replay (Step 2).',
      ),
      h(
        'li',
        null,
        h('strong', null, 'Clean Kernel ≠ Semantic Fidelity (Layer A Boundary): '),
        'Even a compiling, axiom-clean Gold repository can exhibit Type (i) autoformalization drift—proving a weakened theorem or silently strengthening hypotheses relative to manuscript prose (Moeller & Krishnamachari, 2026; Bastounis et al., 2026). cLEANsheet grades structural proxies (Mathlib anchoring, non-vacuity witnesses, P3/P4 blueprint or spec-lock adoption, and README correspondence tables), while human or blueprint-synchronized statement review remains indispensable—see our companion authoring & review workflow ',
        h(
          'a',
          { href: TOOL_META.proofRosettaRepoUrl, target: '_blank', rel: 'noopener noreferrer' },
          'Proof Rosetta ↗',
        ),
        '.',
      ),
      h(
        'li',
        null,
        h('strong', null, 'Operational System-Verification Caveat (Zero-Mathlib Core): '),
        'Repositories verifying software, databases, hardware, or concurrency protocols in pure Lean 4 Core intentionally avoid Mathlib and carry distinct failure modes (model-to-implementation refinement gaps, environment/fault assumptions, safety-without-liveness). When zero Mathlib imports are present, cLEANsheet notes this explicitly rather than penalizing custom definitions as mathematical "definition smuggling."',
      ),
      h(
        'li',
        null,
        h('strong', null, 'Static Badges, Regex Scope & Privacy: '),
        'Static README badges link to an immutable 40-char commit SHA—always click through to verify against the latest default branch. Heuristic static lexing can occasionally encounter novel Lean 4 syntax edge cases; use any "Report false positive" link to file a reproducible issue on ',
        h(
          'a',
          { href: TOOL_META.repoUrl, target: '_blank', rel: 'noopener noreferrer' },
          'ANRGUSC/cLEANsheet',
        ),
        '. All v1 scanning and local ',
        h('code', null, '.zip'),
        ' / ',
        h('code', null, '.tex'),
        ' uploads run strictly inside your browser with zero server logging.',
      ),
    ),
  );
}

export function buildCiteContent(): HTMLElement {
  const plainCitation = formatPlainTextCitation();
  const bibtex = formatBibtexCitation();

  let copyTextBtn: HTMLButtonElement | null = null;
  copyTextBtn = h(
    'button',
    {
      id: 'cite-copy-text-btn',
      className: 'btn btn-small btn-secondary',
      type: 'button',
      onClick: async () => {
        if (copyTextBtn && (await copyToClipboard(plainCitation))) {
          flashButtonLabel(copyTextBtn, 'Citation copied!');
        }
      },
    },
    'Copy Citation',
  );

  let copyBibtexBtn: HTMLButtonElement | null = null;
  copyBibtexBtn = h(
    'button',
    {
      id: 'cite-copy-bibtex-btn',
      className: 'btn btn-small btn-primary',
      type: 'button',
      onClick: async () => {
        if (copyBibtexBtn && (await copyToClipboard(bibtex))) {
          flashButtonLabel(copyBibtexBtn, 'BibTeX copied!');
        }
      },
    },
    'Copy BibTeX',
  );

  return h(
    'div',
    { className: 'cite-body', id: 'cite-cleansheet' },
    h(
      'div',
      { className: 'glossary-paper-bar' },
      h(
        'span',
        null,
        'If you use ',
        h('strong', null, TOOL_META.name),
        ' in your research, artifact evaluation, or paper workflow, please cite the companion empirical study:',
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
            href: TOOL_META.studyRepoUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          'Replication Repo ↗',
        ),
        h(
          'a',
          {
            className: 'btn btn-small btn-ghost',
            href: TOOL_META.repoUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          'GitHub Repo ↗',
        ),
      ),
    ),
    h(
      'section',
      { className: 'cite-section' },
      h(
        'div',
        { className: 'cite-section-header' },
        h('h3', { className: 'glossary-group-title' }, 'BibTeX'),
        copyBibtexBtn,
      ),
      h('pre', { className: 'template-pre cite-bibtex-pre' }, h('code', null, bibtex)),
    ),
    h(
      'section',
      { className: 'cite-section' },
      h(
        'div',
        { className: 'cite-section-header' },
        h('h3', { className: 'glossary-group-title' }, 'Plain Text'),
        copyTextBtn,
      ),
      h('p', { className: 'cite-plain-box' }, plainCitation),
    ),
  );
}

export function closeHelpModal(): void {
  const existing = document.getElementById(MODAL_ID);
  if (existing) existing.remove();
}

function renderHelpModalDialog(tab: HelpModalTab): HTMLElement {
  currentTab = tab;

  const overlay = h(
    'div',
    {
      id: MODAL_ID,
      className: 'help-modal-backdrop',
      role: 'dialog',
      ariaLabel: tab === 'glossary' ? 'Terminology & Guide' : 'Scope & Limitations',
      onClick: (e) => {
        if (e.target === overlay) closeHelpModal();
      },
    },
    h(
      'div',
      { className: 'help-modal-dialog' },
      h(
        'div',
        { className: 'help-modal-header' },
        h(
          'div',
          { className: 'help-modal-tabs', role: 'tablist', ariaLabel: 'Reference Guide Sections' },
          h(
            'button',
            {
              id: 'help-tab-glossary',
              className: `help-modal-tab${tab === 'glossary' ? ' active' : ''}`,
              type: 'button',
              role: 'tab',
              ariaSelected: tab === 'glossary' ? 'true' : 'false',
              onClick: () => openHelpModal('glossary'),
            },
            'Terminology & Guide',
          ),
          h(
            'button',
            {
              id: 'help-tab-limitations',
              className: `help-modal-tab${tab === 'limitations' ? ' active' : ''}`,
              type: 'button',
              role: 'tab',
              ariaSelected: tab === 'limitations' ? 'true' : 'false',
              onClick: () => openHelpModal('limitations'),
            },
            'Scope & Limitations',
          ),
          h(
            'button',
            {
              id: 'help-tab-cite',
              className: `help-modal-tab${tab === 'cite' ? ' active' : ''}`,
              type: 'button',
              role: 'tab',
              ariaSelected: tab === 'cite' ? 'true' : 'false',
              onClick: () => openHelpModal('cite'),
            },
            'Cite',
          ),
        ),
        h(
          'button',
          {
            id: 'help-modal-close-btn',
            className: 'btn btn-small btn-ghost help-modal-close',
            type: 'button',
            ariaLabel: 'Close guide',
            onClick: () => closeHelpModal(),
          },
          '✕ Close',
        ),
      ),
      h(
        'div',
        { className: 'help-modal-content' },
        tab === 'glossary'
          ? buildGlossaryContent()
          : tab === 'limitations'
            ? buildLimitationsContent()
            : buildCiteContent(),
      ),
    ),
  );

  overlay.setAttribute('aria-modal', 'true');
  return overlay;
}

/**
 * Opens an in-place, accessible reference modal for either `Terminology & Guide`
 * or `Scope & Limitations` without cluttering the bottom of the scorecard.
 */
export function openHelpModal(tab: HelpModalTab = currentTab): void {
  if (!keydownBound) {
    keydownBound = true;
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && document.getElementById(MODAL_ID)) {
        closeHelpModal();
      }
    });
  }

  const existing = document.getElementById(MODAL_ID);
  const next = renderHelpModalDialog(tab);
  if (existing) {
    clearNode(existing);
    existing.replaceWith(next);
  } else {
    document.body.appendChild(next);
  }
}
