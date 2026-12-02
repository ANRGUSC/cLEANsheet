import { TOOL_META } from '../../core/metadata';
import { copyToClipboard, flashButtonLabel, h } from '../dom';

export type PublicRole4Way =
  | 'eng_algorithmic_proof'
  | 'operational_system_fv'
  | 'pure_math_or_tcs'
  | 'meta_formalization_system'
  | 'unclassified';

export interface PublicFeedEntry {
  id: string;
  shortId: string;
  arxivId: string;
  arxivVersion: number;
  arxivUrl: string;
  isRetroactiveAddition: boolean;
  submittedAt: string;
  updatedAt: string;
  discoveredAt: string;
  primaryCategory: string;
  categories: string[];
  title: string;
  authors: string[];
  repoOwner: string;
  repoName: string;
  commitSha: string;
  subdir: string;
  repoUrl: string;
  leanToolchain: string | null;
  ownedLoc: number;
  ownedLeanFiles: number;
  paradigm: string | null;
  staticTier: string;
  dynamicStatus: string;
  dynamicVerifierVersion: string | null;
  checkedTheorems: number | null;
  axiomClean: boolean | null;
  attestationUrl: string | null;
  permalinkUrl: string;
  shortPermalinkUrl: string;
  role4way: PublicRole4Way;
}

export interface PublicFeedResponse {
  schemaVersion: 'cleansheet-feed.v1';
  generatedAt: string;
  count: number;
  entries: PublicFeedEntry[];
}

export interface ExamplesFeedState {
  loading: boolean;
  error?: string;
  entries: PublicFeedEntry[];
  selectedRole: 'all' | PublicRole4Way;
  generatedAt?: string;
}

export interface ExamplesFeedCallbacks {
  onSelectRole: (role: 'all' | PublicRole4Way) => void;
  onOpenScorecard: (entry: PublicFeedEntry) => void;
  onRetry: () => void;
  onBackToAuditor: () => void;
}

const ROLE_FILTER_LABELS: Record<'all' | PublicRole4Way, string> = {
  all: 'All Domains',
  eng_algorithmic_proof: 'Engineering & Algorithmic Proofs',
  operational_system_fv: 'Operational System Verification',
  meta_formalization_system: 'Meta-Formalization Systems',
  pure_math_or_tcs: 'Pure Math & TCS',
  unclassified: 'Other / Unclassified',
};

const ROLE_FILTER_ORDER: ReadonlyArray<'all' | PublicRole4Way> = [
  'all',
  'eng_algorithmic_proof',
  'operational_system_fv',
  'meta_formalization_system',
  'pure_math_or_tcs',
  'unclassified',
];

export function buildVerifiedGoldBadgeMarkdown(
  entry: Pick<PublicFeedEntry, 'permalinkUrl'>,
): string {
  const imgUrl =
    'https://img.shields.io/badge/cLEANsheet_Verified-Gold-D4AF37?style=flat-square';
  return `[![cLEANsheet Verified: Gold](${imgUrl})](${entry.permalinkUrl})`;
}

export async function fetchVerifiedGoldExamples(
  feedBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PublicFeedResponse> {
  const base = feedBaseUrl.replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/feed.json?status=verified_gold&limit=50`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Feed request failed (HTTP ${res.status})`);
  }
  const data = (await res.json()) as Partial<PublicFeedResponse>;
  if (!data || !Array.isArray(data.entries)) {
    throw new Error('Malformed feed response.');
  }
  return {
    schemaVersion: 'cleansheet-feed.v1',
    generatedAt: typeof data.generatedAt === 'string' ? data.generatedAt : new Date().toISOString(),
    count: typeof data.count === 'number' ? data.count : data.entries.length,
    entries: data.entries,
  };
}

function formatAuthorsShort(authors: readonly string[]): string {
  if (authors.length === 0) return 'Unknown authors';
  if (authors.length <= 4) return authors.join(', ');
  return `${authors.slice(0, 4).join(', ')} et al.`;
}

function formatDateShort(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso.slice(0, 10);
  return new Date(parsed).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function renderExampleCard(
  entry: PublicFeedEntry,
  cb: ExamplesFeedCallbacks,
): HTMLElement {
  const shortSha = entry.commitSha.slice(0, 7);
  const repoLabel = `${entry.repoOwner}/${entry.repoName}${entry.subdir ? `/${entry.subdir}` : ''}`;
  const badgeMd = buildVerifiedGoldBadgeMarkdown(entry);

  let copyBadgeBtn: HTMLButtonElement | null = null;
  copyBadgeBtn = h(
    'button',
    {
      className: 'btn btn-small btn-secondary example-copy-badge-btn',
      type: 'button',
      title: 'Copy Verified Gold Shields.io Markdown badge linked to this commit-pinned scorecard',
      onClick: async () => {
        if (copyBadgeBtn && (await copyToClipboard(badgeMd))) {
          flashButtonLabel(copyBadgeBtn, 'Badge Copied!');
        }
      },
    },
    'Copy Verified Gold Badge',
  );

  return h(
    'article',
    { className: 'card example-card' },
    h(
      'div',
      { className: 'example-card-meta' },
      h('span', { className: 'tier tier-gold example-tier-pill' }, 'cLEANsheet Verified Gold'),
      h(
        'a',
        {
          className: 'example-arxiv-link',
          href: entry.arxivUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        `arXiv:${entry.arxivId}v${entry.arxivVersion}`,
      ),
      h('span', { className: 'example-chip' }, entry.primaryCategory),
      entry.role4way !== 'unclassified'
        ? h('span', { className: 'example-chip example-role-chip' }, ROLE_FILTER_LABELS[entry.role4way])
        : null,
      entry.isRetroactiveAddition
        ? h('span', { className: 'status-pill status-info' }, 'Retroactive v2+')
        : null,
      h(
        'span',
        { className: 'example-date', title: `Audited ${entry.discoveredAt}` },
        formatDateShort(entry.discoveredAt),
      ),
    ),
    h('h3', { className: 'example-title' }, entry.title),
    h('p', { className: 'example-authors' }, formatAuthorsShort(entry.authors)),
    h(
      'div',
      { className: 'example-metrics' },
      h(
        'a',
        {
          className: 'example-repo-link mono',
          href: entry.repoUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        `${repoLabel}@${shortSha}`,
      ),
      entry.checkedTheorems !== null && entry.checkedTheorems > 0
        ? h(
            'span',
            { className: 'evidence-pill' },
            `${entry.checkedTheorems.toLocaleString()} audited theorem${entry.checkedTheorems === 1 ? '' : 's'}`,
          )
        : null,
      entry.ownedLoc > 0
        ? h('span', { className: 'example-chip mono' }, `${entry.ownedLoc.toLocaleString()} LoC`)
        : null,
      entry.leanToolchain
        ? h('span', { className: 'example-chip mono' }, entry.leanToolchain)
        : null,
    ),
    h(
      'div',
      { className: 'example-actions' },
      h(
        'button',
        {
          className: 'btn btn-small btn-primary example-open-scorecard-btn',
          type: 'button',
          onClick: () => cb.onOpenScorecard(entry),
        },
        'Open Scorecard',
      ),
      copyBadgeBtn,
      entry.attestationUrl
        ? h(
            'a',
            {
              className: 'btn btn-small btn-ghost',
              href: entry.attestationUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
            'Attestation Run ↗',
          )
        : null,
    ),
  );
}

/**
 * Renders the chronological, non-competitive "Good Examples to Follow" showcase
 * of cLEANsheet Verified Gold repositories discovered from arXiv (T13).
 */
export function renderExamplesFeed(
  state: ExamplesFeedState,
  cb: ExamplesFeedCallbacks,
): HTMLElement {
  const counts = new Map<'all' | PublicRole4Way, number>();
  counts.set('all', state.entries.length);
  for (const e of state.entries) {
    counts.set(e.role4way, (counts.get(e.role4way) ?? 0) + 1);
  }

  const visibleEntries =
    state.selectedRole === 'all'
      ? state.entries
      : state.entries.filter((e) => e.role4way === state.selectedRole);

  const filterButtons = ROLE_FILTER_ORDER.filter(
    (role) => role === 'all' || (counts.get(role) ?? 0) > 0 || state.selectedRole === role,
  ).map((role) => {
    const count = counts.get(role) ?? 0;
    const isActive = state.selectedRole === role;
    return h(
      'button',
      {
        className: `btn btn-small ${isActive ? 'btn-primary' : 'btn-ghost'} example-filter-btn`,
        type: 'button',
        ariaSelected: isActive ? 'true' : 'false',
        onClick: () => cb.onSelectRole(role),
      },
      `${ROLE_FILTER_LABELS[role]} (${count})`,
    );
  });

  let bodyNode: HTMLElement;
  if (state.loading) {
    bodyNode = h(
      'div',
      { className: 'card examples-state-card', role: 'status' },
      h('p', { className: 'examples-state-text' }, 'Loading recent Verified Gold repositories…'),
    );
  } else if (state.error) {
    bodyNode = h(
      'div',
      { className: 'card examples-state-card', role: 'alert' },
      h('p', { className: 'examples-state-text' }, `Could not load the live showcase feed: ${state.error}`),
      h(
        'button',
        { className: 'btn btn-small btn-secondary', type: 'button', onClick: cb.onRetry },
        'Retry',
      ),
    );
  } else if (visibleEntries.length === 0) {
    bodyNode = h(
      'div',
      { className: 'card examples-state-card' },
      h(
        'p',
        { className: 'examples-state-text' },
        state.selectedRole === 'all'
          ? 'No Verified Gold examples are published yet. Check back after the next daily arXiv monitor run.'
          : `No Verified Gold examples in ${ROLE_FILTER_LABELS[state.selectedRole]} yet.`,
      ),
    );
  } else {
    bodyNode = h(
      'div',
      { className: 'examples-list' },
      ...visibleEntries.map((entry) => renderExampleCard(entry, cb)),
    );
  }

  return h(
    'section',
    { className: 'examples-section', ariaLabel: 'Good Examples to Follow' },
    h(
      'div',
      { className: 'card examples-header-card' },
      h(
        'div',
        { className: 'examples-header-top' },
        h(
          'div',
          null,
          h('h2', { className: 'examples-heading' }, 'Good Examples to Follow'),
          h(
            'p',
            { className: 'examples-intro' },
            'A chronological showcase of recent arXiv Lean 4 repositories that passed both Stage 1 static hygiene checks and Stage 2 offline clean-room kernel verification (',
            h('strong', null, 'cLEANsheet Verified Gold'),
            '). Listed strictly in reverse chronological order as practical reference templates — never a ranking or leaderboard.',
          ),
        ),
        h(
          'button',
          {
            className: 'btn btn-small btn-secondary',
            type: 'button',
            onClick: cb.onBackToAuditor,
          },
          '← Audit a Repo',
        ),
      ),
      h(
        'div',
        { className: 'examples-filter-bar', role: 'tablist', ariaLabel: 'Filter examples by domain' },
        ...filterButtons,
      ),
      h(
        'p',
        { className: 'examples-footnote' },
        'Want your repository listed? Audit any public Lean 4 repo with ',
        h(
          'a',
          { href: TOOL_META.repoUrl, target: '_blank', rel: 'noopener noreferrer' },
          'cLEANsheet',
        ),
        ' and complete clean-room kernel verification.',
      ),
    ),
    bodyNode,
  );
}
