import './styles/main.css';
import { CITATION_META, GRADING_CATEGORIES, TOOL_META } from '../core/metadata';
import { clearNode, h } from './dom';

const ANRG_LOGO_SRC = `${import.meta.env.BASE_URL}anrg-logo.png`;

function renderShell(root: HTMLElement): void {
  clearNode(root);

  const anrgBar = h(
    'div',
    { className: 'anrg-bar', role: 'banner' },
    h(
      'div',
      { className: 'anrg-bar-inner' },
      h(
        'a',
        {
          className: 'anrg-bar-brand',
          href: TOOL_META.anrgUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        'ANRG · Autonomous Networks Research Group',
        h('span', { className: 'anrg-bar-sub' }, '— USC Viterbi'),
      ),
      h(
        'nav',
        { className: 'anrg-bar-nav', ariaLabel: 'ANRG and Project Links' },
        h(
          'a',
          { href: TOOL_META.anrgUrl, target: '_blank', rel: 'noopener noreferrer' },
          'anrg.usc.edu',
        ),
        h(
          'a',
          { href: TOOL_META.studyRepoUrl, target: '_blank', rel: 'noopener noreferrer' },
          'Survey Study',
        ),
        h(
          'a',
          { href: TOOL_META.repoUrl, target: '_blank', rel: 'noopener noreferrer' },
          'GitHub',
        ),
      ),
    ),
  );

  const hero = h(
    'header',
    { className: 'hero' },
    h(
      'div',
      { className: 'hero-top' },
      h(
        'div',
        { className: 'hero-brand-group' },
        h('h1', { className: 'brand' }, TOOL_META.name),
        h('span', { className: 'pill' }, `v${TOOL_META.version} · Rubric ${TOOL_META.rubricVersion}`),
      ),
      h(
        'a',
        {
          className: 'anrg-logo-badge',
          href: TOOL_META.anrgUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          title: 'Autonomous Networks Research Group (ANRG), USC',
        },
        h('img', {
          className: 'anrg-logo-img',
          src: ANRG_LOGO_SRC,
          alt: 'ANRG — Autonomous Networks Research Group, USC',
          width: 53,
          height: 44,
        }),
      ),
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
      'Core static engine (M1) is complete and verified. Hybrid GitHub + local .zip ingestion (M2) and the interactive scorecard UI (M3) are next.',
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
      { className: 'footer-anrg' },
      h(
        'div',
        { className: 'footer-lab-lockup' },
        h(
          'a',
          {
            className: 'anrg-logo-badge',
            href: TOOL_META.anrgUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          h('img', {
            className: 'footer-logo-img',
            src: ANRG_LOGO_SRC,
            alt: 'ANRG USC',
            width: 36,
            height: 30,
          }),
        ),
        h(
          'span',
          null,
          'Developed by the ',
          h(
            'a',
            { href: TOOL_META.anrgUrl, target: '_blank', rel: 'noopener noreferrer' },
            'Autonomous Networks Research Group (ANRG)',
          ),
          ', University of Southern California.',
        ),
      ),
      h(
        'div',
        { className: 'footer-links' },
        h(
          'a',
          { href: TOOL_META.orgUrl, target: '_blank', rel: 'noopener noreferrer' },
          'ANRGUSC GitHub',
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
    ),
  );

  root.appendChild(anrgBar);
  root.appendChild(h('main', { className: 'shell' }, hero, categoriesCard, footer));
}

const mount = document.getElementById('app');
if (mount) {
  renderShell(mount);
}
