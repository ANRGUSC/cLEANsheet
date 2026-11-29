import './styles/main.css';
import { buildIssueReportUrl } from '../core/export';
import { CITATION_META, GRADING_CATEGORIES, TOOL_META } from '../core/metadata';
import type { ScorecardReportV1 } from '../core/types';
import type { WorkerRequest, WorkerResponse } from '../worker/protocol';
import { renderActionPlan } from './components/action-plan';
import { renderExportBar } from './components/export-bar';
import { renderInputForm, type FormValues } from './components/input-form';
import { renderLimitationsPanel } from './components/limitations';
import { renderScorecard } from './components/scorecard';
import { renderSubdirPicker, type SubdirPickerState } from './components/subdir-picker';
import { clearNode, h } from './dom';

const ANRG_LOGO_SRC = `${import.meta.env.BASE_URL}anrg-logo.png`;
const WORKER_URL = (import.meta.env.VITE_WORKER_URL as string | undefined)?.trim() || undefined;

type ViewState =
  | { kind: 'idle' }
  | { kind: 'scanning'; phase: string; completed: number; total: number; message: string }
  | { kind: 'budget'; data: SubdirPickerState }
  | { kind: 'result'; report: ScorecardReportV1; notices: string[] }
  | { kind: 'error'; code: string; message: string; rateLimitResetEpoch?: number };

const formValues: FormValues = {
  repoInput: '',
  ref: '',
  subdir: '',
  companionTexPath: '',
  arxivId: '',
  pat: '',
  companionTexFileName: undefined,
};

let companionTexFile: File | null = null;
let lastSourceKind: 'github-public' | 'github-private' | 'local-zip' = 'github-public';
let advancedOpen = false;
let viewState: ViewState = { kind: 'idle' };
let activeRequestId = 0;

const scanWorker = new Worker(new URL('../worker/scan.worker.ts', import.meta.url), {
  type: 'module',
});

function readUrlParams(): boolean {
  const params = new URLSearchParams(window.location.search);
  const repo = params.get('repo')?.trim();
  const ref = params.get('ref')?.trim();
  const subdir = params.get('subdir')?.trim();
  const tex = params.get('tex')?.trim();
  const arxiv = params.get('arxiv')?.trim();

  if (repo) formValues.repoInput = repo;
  if (ref) formValues.ref = ref;
  if (subdir) formValues.subdir = subdir;
  if (tex) formValues.companionTexPath = tex;
  if (arxiv) formValues.arxivId = arxiv;
  if (ref || subdir || tex || arxiv) advancedOpen = true;

  return Boolean(repo);
}

function syncCanonicalUrl(report: ScorecardReportV1): void {
  if (report.target.sourceKind === 'local-zip' || !report.target.owner || !report.target.repo) {
    return;
  }
  const params = new URLSearchParams();
  params.set('repo', `${report.target.owner}/${report.target.repo}`);
  params.set('ref', report.target.commitSha);
  if (report.target.subdir) params.set('subdir', report.target.subdir);
  if (report.target.companionTexPath) params.set('tex', report.target.companionTexPath);
  if (report.target.arxivId) params.set('arxiv', report.target.arxivId);

  const nextUrl = `${window.location.pathname}?${params.toString()}`;
  window.history.replaceState(null, '', nextUrl);
}

async function startGithubScan(allowOverSoftBudget = false): Promise<void> {
  const repoInput = formValues.repoInput.trim();
  if (!repoInput) {
    viewState = {
      kind: 'error',
      code: 'INVALID_INPUT',
      message: 'Please enter a GitHub repository URL or owner/repo shorthand.',
    };
    renderApp();
    return;
  }

  const requestId = ++activeRequestId;
  lastSourceKind = formValues.pat ? 'github-private' : 'github-public';
  viewState = {
    kind: 'scanning',
    phase: 'metadata',
    completed: 0,
    total: 3,
    message: 'Starting deterministic repository scan…',
  };
  renderApp();

  let companionTexUpload: { filename: string; bytes: ArrayBuffer } | undefined;
  const transferables: Transferable[] = [];
  if (companionTexFile) {
    const bytes = await companionTexFile.arrayBuffer();
    companionTexUpload = { filename: companionTexFile.name, bytes };
    transferables.push(bytes);
  }

  const msg: WorkerRequest = {
    type: 'scan_github',
    requestId,
    repoInput,
    ref: formValues.ref.trim() || undefined,
    subdir: formValues.subdir.trim() || undefined,
    companionTexPath: formValues.companionTexPath.trim() || undefined,
    arxivId: formValues.arxivId.trim() || undefined,
    pat: formValues.pat.trim() || undefined,
    workerUrl: WORKER_URL,
    allowOverSoftBudget,
    companionTexUpload,
  };

  scanWorker.postMessage(msg, transferables);
}

async function startLocalZipScan(file: File): Promise<void> {
  const requestId = ++activeRequestId;
  lastSourceKind = 'local-zip';
  viewState = {
    kind: 'scanning',
    phase: 'extract',
    completed: 0,
    total: 2,
    message: `Reading ${file.name} locally in browser…`,
  };
  renderApp();

  const bytes = await file.arrayBuffer();
  const transferables: Transferable[] = [bytes];
  let companionTexUpload: { filename: string; bytes: ArrayBuffer } | undefined;
  if (companionTexFile) {
    const texBytes = await companionTexFile.arrayBuffer();
    companionTexUpload = { filename: companionTexFile.name, bytes: texBytes };
    transferables.push(texBytes);
  }

  const msg: WorkerRequest = {
    type: 'scan_local_zip',
    requestId,
    archive: { filename: file.name, bytes },
    subdir: formValues.subdir.trim() || undefined,
    companionTexPath: formValues.companionTexPath.trim() || undefined,
    companionTexUpload,
  };

  scanWorker.postMessage(msg, transferables);
}

function cancelActiveScan(): void {
  if (viewState.kind !== 'scanning') return;
  const msg: WorkerRequest = { type: 'cancel', requestId: activeRequestId };
  scanWorker.postMessage(msg);
  activeRequestId++;
  viewState = { kind: 'idle' };
  renderApp();
}

scanWorker.addEventListener('message', (event: MessageEvent<WorkerResponse>) => {
  const msg = event.data;
  if (msg.requestId !== activeRequestId) return;

  if (msg.type === 'progress') {
    viewState = {
      kind: 'scanning',
      phase: msg.phase,
      completed: msg.completed,
      total: msg.total,
      message: msg.message,
    };
    renderApp();
    return;
  }

  if (msg.type === 'budget_exceeded') {
    viewState = {
      kind: 'budget',
      data: {
        message: msg.message,
        ownedLeanCount: msg.ownedLeanCount,
        ownedLeanBytes: msg.ownedLeanBytes,
        candidateSubdirs: msg.candidateSubdirs,
      },
    };
    renderApp();
    return;
  }

  if (msg.type === 'result') {
    lastSourceKind = msg.report.target.sourceKind;
    if (msg.report.target.sourceKind !== 'local-zip') {
      formValues.ref = msg.report.target.commitSha;
      if (msg.report.target.subdir) formValues.subdir = msg.report.target.subdir;
    }
    syncCanonicalUrl(msg.report);
    viewState = { kind: 'result', report: msg.report, notices: msg.notices };
    renderApp();
    return;
  }

  if (msg.type === 'error') {
    viewState = {
      kind: 'error',
      code: msg.code,
      message: msg.message,
      rateLimitResetEpoch: msg.rateLimitResetEpoch,
    };
    renderApp();
  }
});

function renderAnrgBar(): HTMLElement {
  return h(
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
}

function renderHero(): HTMLElement {
  return h(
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
  );
}

function renderProgressCard(state: Extract<ViewState, { kind: 'scanning' }>): HTMLElement {
  const pct = state.total > 0 ? Math.min(100, Math.round((state.completed / state.total) * 100)) : 20;
  const bar = h('div', { className: 'progress-fill' });
  bar.style.width = `${Math.max(8, pct)}%`;

  return h(
    'section',
    { className: 'card progress-card', role: 'status', ariaLabel: 'Scan progress' },
    h(
      'div',
      { className: 'progress-head' },
      h('span', { className: 'progress-msg' }, state.message),
      h(
        'button',
        { className: 'btn btn-small btn-ghost', type: 'button', onClick: cancelActiveScan },
        'Cancel',
      ),
    ),
    h('div', { className: 'progress-track' }, bar),
  );
}

function renderErrorCard(state: Extract<ViewState, { kind: 'error' }>): HTMLElement {
  const resetText = state.rateLimitResetEpoch
    ? ` Quota resets at ${new Date(state.rateLimitResetEpoch * 1000).toLocaleTimeString()}.`
    : '';

  const issueUrl = buildIssueReportUrl({
    errorContext: {
      sourceKind: lastSourceKind,
      targetInput: formValues.repoInput.trim() || undefined,
      commitSha: formValues.ref.trim() || undefined,
      subdir: formValues.subdir.trim() || undefined,
      errorCode: state.code,
      errorMessage: state.message,
    },
  });

  return h(
    'section',
    { className: 'card error-card', role: 'alert' },
    h('h2', { className: 'error-title' }, `Audit Failed (${state.code})`),
    h('p', { className: 'error-msg' }, `${state.message}${resetText}`),
    h(
      'div',
      { className: 'inline-actions' },
      state.code === 'RATE_LIMITED'
        ? h(
            'button',
            {
              className: 'btn btn-small btn-secondary',
              type: 'button',
              onClick: () => {
                advancedOpen = true;
                renderApp();
                document.getElementById('pat-input')?.focus();
              },
            },
            'Add Temporary Read-Only PAT',
          )
        : null,
      h(
        'a',
        {
          className: 'btn btn-small btn-ghost',
          href: issueUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
        },
        'Report This Error on GitHub',
      ),
    ),
  );
}

function renderIdleOverview(): HTMLElement {
  return h(
    'section',
    { className: 'card', ariaLabel: 'Six Deterministic Grading Categories' },
    h('h2', null, 'What cLEANsheet Grades (6 Deterministic Categories)'),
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
}

function renderFooter(): HTMLElement {
  return h(
    'footer',
    { className: 'footer' },
    h(
      'div',
      null,
      'Trust boundary: v1 certifies deterministic static hygiene only—not dynamic compilation (v2) or semantic equivalence with prose (Layer A human/blueprint audit).',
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
}

function renderApp(): void {
  const root = document.getElementById('app');
  if (!root) return;
  clearNode(root);

  const busy = viewState.kind === 'scanning';

  const inputCard = renderInputForm(
    formValues,
    {
      busy,
      workerConfigured: Boolean(WORKER_URL),
      advancedOpen,
    },
    {
      onChangeValues: (patch) => {
        Object.assign(formValues, patch);
        // Only re-render when clearing PAT explicitly (so button disappears); avoid focus loss on typing
        if ('pat' in patch && patch.pat === '') {
          renderApp();
        }
      },
      onSubmitGithub: () => {
        void startGithubScan(false);
      },
      onSelectLocalZip: (file) => {
        void startLocalZipScan(file);
      },
      onSelectCompanionTex: (file) => {
        companionTexFile = file;
        formValues.companionTexFileName = file?.name;
        advancedOpen = true;
        renderApp();
      },
    },
  );

  const contentNodes: HTMLElement[] = [renderHero(), inputCard];

  if (viewState.kind === 'scanning') {
    contentNodes.push(renderProgressCard(viewState));
  } else if (viewState.kind === 'error') {
    contentNodes.push(renderErrorCard(viewState));
  } else if (viewState.kind === 'budget') {
    contentNodes.push(
      renderSubdirPicker(
        viewState.data,
        (pickedSubdir) => {
          formValues.subdir = pickedSubdir;
          advancedOpen = true;
          void startGithubScan(false);
        },
        () => {
          void startGithubScan(true);
        },
      ),
    );
  } else if (viewState.kind === 'result') {
    const { report, notices } = viewState;
    if (notices.length > 0) {
      contentNodes.push(
        h(
          'div',
          { className: 'callout callout-info' },
          ...notices.map((n) => h('div', null, n)),
        ),
      );
    }
    contentNodes.push(renderExportBar(report));
    contentNodes.push(
      renderScorecard(report, {
        onAuditLatestHead: (defaultBranch) => {
          formValues.ref = defaultBranch;
          void startGithubScan(false);
        },
      }),
    );
    contentNodes.push(renderActionPlan(report.remediation));
  } else {
    contentNodes.push(renderIdleOverview());
  }

  contentNodes.push(renderLimitationsPanel());
  contentNodes.push(renderFooter());

  root.appendChild(renderAnrgBar());
  root.appendChild(h('main', { className: 'shell' }, ...contentNodes));
}

// Initial mount + auto-run permalink if `?repo=...` is present
const hasInitialRepo = readUrlParams();
renderApp();
if (hasInitialRepo) {
  void startGithubScan(false);
}
