import { CITATION_META, TOOL_META } from '../../core/metadata';
import { h } from '../dom';

/**
 * Renders a collapsed-by-default, clearly discoverable "Scope Boundaries & Limitations"
 * disclosure panel grounded in Moeller & Krishnamachari (2026) and docs/product-description.md §7.
 */
export function renderLimitationsPanel(): HTMLElement {
  return h(
    'details',
    { className: 'card limitations-box', id: 'scope-limitations' },
    h(
      'summary',
      { className: 'limitations-summary' },
      h(
        'div',
        { className: 'limitations-summary-left' },
        h('span', { className: 'pill limitations-pill' }, 'Scope & Limitations'),
        h(
          'span',
          { className: 'limitations-teaser' },
          'Static hygiene ≠ compiling proof or prose equivalence',
        ),
      ),
      h('span', { className: 'limitations-toggle' }, 'Read limitations'),
    ),
    h(
      'div',
      { className: 'limitations-body' },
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
          '. Full kernel ground truth requires offline clean-room dynamic replay (v2).',
        ),
        h(
          'li',
          null,
          h('strong', null, 'Clean Kernel ≠ Semantic Fidelity (Layer A Boundary): '),
          'Even a compiling, axiom-clean Gold repository can exhibit Type (i) autoformalization drift—proving a weakened theorem or silently strengthening hypotheses relative to manuscript prose (Moeller & Krishnamachari, 2026; Bastounis et al., 2026). cLEANsheet grades structural proxies (Mathlib anchoring, non-vacuity witnesses, P3/P4 blueprint or spec-lock adoption, and README correspondence tables), but human or blueprint-synchronized statement review remains indispensable.',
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
    ),
  );
}
