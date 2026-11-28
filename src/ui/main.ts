import './styles/main.css';
import { CITATION_META, GRADING_CATEGORIES, TOOL_META } from '../core/metadata';
import { clearNode, h } from './dom';

function renderShell(root: HTMLElement): void {
  clearNode(root);

  const hero = h(
    'header',
    { className: 'hero' },
    h(
      'div',
      { className: 'hero-top' },
      h('h1', { className: 'brand' }, TOOL_META.name),
      h('span', { className: 'pill' }, `v${TOOL_META.version} · Rubric ${TOOL_META.rubricVersion}`),
    ),
    h('p', { className: 'tagline' }, TOOL_META.tagline),
    h(
      'div',
      { className: 'tier-strip', role: 'list', ariaLabel: 'Verification Hygiene Tiers' },
      h('span', { className: 'tier tier-gold', role: 'listitem' }, 'cLEANsheet Static: Gold'),
      h('span', { className: 'tier tier-silver', role: 'listitem' }, 'cLEANsheet Static: Silver'),
      h('span', { className: 'tier tier-bronze', role: 'listitem' }, 'cLEANsheet Static: Bronze'),
    ),
    h(
      'p',
      { className: 'status-note' },
      'Milestone M0 deployment shell is live. The pure TypeScript static engine (M1), hybrid GitHub + local .zip ingestion (M2), and interactive scorecard (M3) are actively under construction.',
    ),
  );

  const categoriesCard = h(
    'section',
    { className: 'card', ariaLabel: 'Six Deterministic Grading Categories' },
    h('h2', null, 'Six Deterministic Static Grading Categories'),
    h(
      'div',
      { className: 'category-grid' },
      ...GRADING_CATEGORIES.map((cat) =>
        h(
          'article',
          { className: 'category-item' },
          h(
            'div',
            { className: 'category-header' },
            h('span', { className: 'category-title' }, `${cat.id}. ${cat.title}`),
            h('span', { className: 'category-mode' }, cat.surveyModes),
          ),
          h('p', { className: 'category-summary' }, cat.summary),
        ),
      ),
    ),
  );

  const footer = h(
    'footer',
    { className: 'footer' },
    h(
      'div',
      null,
      `Trust boundary: v1 performs deterministic client-side static hygiene analysis only—it does not execute lake build or verify semantic equivalence with manuscript prose.`,
    ),
    h(
      'div',
      null,
      `Scientific basis: ${CITATION_META.authors} (${CITATION_META.year}), "${CITATION_META.title}" [arXiv:${CITATION_META.arxivId}].`,
    ),
    h(
      'div',
      { className: 'footer-links' },
      h(
        'a',
        { href: TOOL_META.repoUrl, target: '_blank', rel: 'noopener noreferrer' },
        'GitHub Repository',
      ),
      h(
        'a',
        { href: TOOL_META.studyRepoUrl, target: '_blank', rel: 'noopener noreferrer' },
        'Companion Study Repo',
      ),
      h(
        'a',
        {
          href: `${TOOL_META.repoUrl}/issues/new?template=bug-report.yml`,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        'Report Bug / False Positive',
      ),
      h('span', null, `${TOOL_META.copyright} · ${TOOL_META.license}`),
    ),
  );

  root.appendChild(h('main', { className: 'shell' }, hero, categoriesCard, footer));
}

const mount = document.getElementById('app');
if (mount) {
  renderShell(mount);
}
