import './styles/main.css';
import { buildDynamicCacheKey, matchesAuditTarget, applyDynamicAttestation, parseDynamicReportV2, rejectedCheck } from '../core/dynamic';
import { buildIssueReportUrl } from '../core/export';
import { CITATION_META, GRADING_CATEGORIES, TOOL_META } from '../core/metadata';
import type { ScorecardReportV1 } from '../core/types';
import {
  computeFileSha256Hex,
  dispatchReviewerForkVerification,
  dispatchWorkerVerification,
  fetchGithubDynamicAttestation,
  fetchWorkerDynamicStatus,
} from '../github/dynamic-bridge';
import { parseGithubInput } from '../github/url-parser';
import type { WorkerRequest, WorkerResponse } from '../worker/protocol';
import {
  formatElapsedTime,
  renderDynamicPanel,
  renderWorkspaceTabs,
  resolveAsyncPhase,
  type DynamicPanelState,
  type GitHubOAuthSession,
  type InFlightDynamicJob,
  type WorkspaceTab,
} from './components/dynamic-panel';
import { renderFindingsAndFixes } from './components/findings-panel';
import { countActiveOptions, renderInputForm, type FormValues } from './components/input-form';
import {
  fetchVerifiedGoldExamples,
  renderExamplesFeed,
  type ExamplesFeedState,
  type PublicFeedEntry,
} from './components/examples-feed';
import { openGlossaryPanel } from './components/glossary';
import { openHelpModal } from './components/help-modal';
import { openLimitationsPanel } from './components/limitations';
import { renderVerdictCard } from './components/scorecard';
import { renderSubdirPicker, type SubdirPickerState } from './components/subdir-picker';
import { clearNode, h } from './dom';
import {
  buildOAuthReturnUrl,
  finishAttempt,
  conflictingTarget,
  discardTabSession,
  extractOAuthReturnTarget,
  loadStoredOAuthSession,
  mergeOAuthRedirectSearch,
  OAUTH_SESSION_STORAGE_KEY,
  parseStoredOAuthSession,
  rememberAttempt,
  saveStoredOAuthSession,
} from './oauth-session';

const ANRG_LOGO_SRC = `${import.meta.env.BASE_URL}anrg-logo.png`;
const WORKER_URL = (import.meta.env.VITE_WORKER_URL as string | undefined)?.trim() || undefined;
const DEFAULT_MONITOR_FEED_URL = 'https://cleansheet-monitor.northernlightssoftware.workers.dev';
const MONITOR_FEED_URL =
  (import.meta.env.VITE_MONITOR_URL as string | undefined)?.trim() || DEFAULT_MONITOR_FEED_URL;
const WORKER_ORIGIN = (() => {
  if (!WORKER_URL) return undefined;
  try {
    return new URL(WORKER_URL).origin;
  } catch {
    return undefined;
  }
})();
const PENDING_JOBS_STORAGE_KEY = 'cleansheet.pendingDynamicJobs.v1';
const PENDING_JOB_TTL_MS = 30 * 60 * 1000;
const POLL_INTERVAL_SEC = 10;

type ViewState =
  | { kind: 'idle' }
  | { kind: 'scanning'; phase: string; completed: number; total: number; message: string }
  | { kind: 'budget'; data: SubdirPickerState }
  | { kind: 'result'; report: ScorecardReportV1; notices: string[] }
  | { kind: 'error'; code: string; message: string; rateLimitResetEpoch?: number };

interface StoredPendingJob {
  method: 'cloud' | 'fork';
  startedAtMs: number;
  actionsUrl?: string;
  forkRepo?: string;
}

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
let activeRepoKey: string | null = null;
let lastSourceKind: 'github-public' | 'github-private' | 'local-zip' = 'github-public';
let advancedOpen = false;
let pageView: 'auditor' | 'examples' = 'auditor';
let activeTab: WorkspaceTab = 'static';
let openKernelTabAfterScan = false;
let viewState: ViewState = { kind: 'idle' };
const examplesState: ExamplesFeedState = {
  loading: false,
  error: undefined,
  entries: [],
  selectedRole: 'all',
  generatedAt: undefined,
};
let examplesLoadedOnce = false;
let activeRequestId = 0;
let pollTickTimer: number | null = null;
let pollInProgress = false;
let lastRenderedPhaseIndex: number | null = null;

const dynamicState: DynamicPanelState = {
  busy: false,
  workerConfigured: Boolean(WORKER_URL),
  selectedMethod: undefined,
  oauthSession: loadStoredOAuthSession(),
  passcodeOpen: false,
  passcode: '',
  oauthToken: '',
  forkRepo: '',
  forkPat: '',
  statusMessage: undefined,
  statusCode: undefined,
  statusKind: undefined,
  queuedActionsUrl: undefined,
  highlightFallback: undefined,
  uploadedFileSha256: undefined,
  inFlight: undefined,
  pollCountdownSec: POLL_INTERVAL_SEC,
};

function pendingJobKey(report: ScorecardReportV1): string | undefined {
  if (report.target.sourceKind !== 'github-public' || !report.target.owner || !report.target.repo) {
    return undefined;
  }
  const { owner, repo, commitSha, subdir } = report.target;
  return buildDynamicCacheKey(owner, repo, commitSha, subdir);
}

function readStoredPendingJobs(): Record<string, StoredPendingJob> {
  try {
    const raw = window.localStorage.getItem(PENDING_JOBS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StoredPendingJob>;
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const fresh: Record<string, StoredPendingJob> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v.startedAtMs === 'number' && now - v.startedAtMs < PENDING_JOB_TTL_MS) {
        fresh[k] = v;
      }
    }
    return fresh;
  } catch {
    return {};
  }
}

function saveStoredPendingJob(report: ScorecardReportV1, job: InFlightDynamicJob): void {
  const key = pendingJobKey(report);
  if (!key) return;
  try {
    const jobs = readStoredPendingJobs();
    jobs[key] = {
      method: job.method,
      startedAtMs: job.startedAtMs,
      actionsUrl: job.actionsUrl,
      forkRepo: job.forkRepo,
    };
    window.localStorage.setItem(PENDING_JOBS_STORAGE_KEY, JSON.stringify(jobs));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

function loadStoredPendingJob(report: ScorecardReportV1): StoredPendingJob | undefined {
  const key = pendingJobKey(report);
  if (!key) return undefined;
  return readStoredPendingJobs()[key];
}

function clearStoredPendingJob(report: ScorecardReportV1): void {
  const key = pendingJobKey(report);
  if (!key) return;
  try {
    const jobs = readStoredPendingJobs();
    if (key in jobs) {
      delete jobs[key];
      window.localStorage.setItem(PENDING_JOBS_STORAGE_KEY, JSON.stringify(jobs));
    }
  } catch {
    // Ignore storage errors
  }
}

function stopDynamicPolling(): void {
  if (pollTickTimer !== null) {
    window.clearInterval(pollTickTimer);
    pollTickTimer = null;
  }
  pollInProgress = false;
  lastRenderedPhaseIndex = null;
}

function updateLiveTimersInDom(): void {
  if (!dynamicState.inFlight) return;
  const elapsedSec = Math.max(0, Math.floor((Date.now() - dynamicState.inFlight.startedAtMs) / 1000));
  const resolved = resolveAsyncPhase(dynamicState.inFlight, elapsedSec);

  // Automatically re-render when the active stage advances (e.g. estimated fallback or live phase shift)
  if (lastRenderedPhaseIndex !== null && resolved.index !== lastRenderedPhaseIndex) {
    lastRenderedPhaseIndex = resolved.index;
    renderApp();
    return;
  }
  lastRenderedPhaseIndex = resolved.index;

  const formatted = formatElapsedTime(elapsedSec);
  const countdown = `${dynamicState.pollCountdownSec ?? POLL_INTERVAL_SEC}s`;

  document.querySelectorAll('[data-live-elapsed]').forEach((el) => {
    el.textContent = formatted;
  });
  document.querySelectorAll('[data-live-tab-elapsed]').forEach((el) => {
    el.textContent = formatted;
  });
  document.querySelectorAll('[data-live-countdown]').forEach((el) => {
    el.textContent = countdown;
  });
}

async function pollInFlightDynamicJob(manual = false): Promise<void> {
  if (viewState.kind !== 'result' || !dynamicState.inFlight || pollInProgress) return;
  const { report } = viewState;
  const request = activeRequestId;
  const job = dynamicState.inFlight;
  const commitSha = report.target.commitSha;
  let shouldRerender = manual;

  pollInProgress = true;
  if (manual) {
    dynamicState.busy = true;
    renderApp();
  }

  try {
    if (job.method === 'cloud' && WORKER_URL) {
      const status = await fetchWorkerDynamicStatus({
        workerUrl: WORKER_URL,
        owner: report.target.owner,
        repo: report.target.repo,
        commitSha,
        subdir: report.target.subdir,
      });

      if (viewState.kind !== 'result' || request !== activeRequestId || viewState.report !== report || dynamicState.inFlight !== job) return;

      if (status.status === 'cached' && status.attestation) {
        stopDynamicPolling();
        clearStoredPendingJob(viewState.report);
        dynamicState.inFlight = undefined;
        dynamicState.busy = false;
        dynamicState.queuedActionsUrl = undefined;
        const passed =
          status.attestation.buildPassed &&
          status.attestation.axiomClean &&
          !rejectedCheck(status.attestation.verificationEvidence);
        dynamicState.statusMessage = passed
          ? 'Clean-room verification complete. See runner provenance and replay coverage.'
          : undefined;
        dynamicState.statusKind = passed ? 'success' : undefined;
        viewState = {
          ...viewState,
          report: applyDynamicAttestation(viewState.report, status.attestation),
        };
        renderApp();
        return;
      }

      if (status.status === 'failed') {
        stopDynamicPolling();
        clearStoredPendingJob(viewState.report);
        dynamicState.inFlight = undefined;
        dynamicState.busy = false;
        dynamicState.queuedActionsUrl = status.actionsUrl ?? job.actionsUrl;
        dynamicState.statusCode = 'RUNNER_FAILED';
        dynamicState.statusMessage =
          status.error ||
          status.phaseMessage ||
          'Clean-room verification failed on the runner. Inspect the Actions log for details.';
        dynamicState.statusKind = 'error';
        renderApp();
        return;
      }

      if (status.status === 'queued') {
        const nextActionsUrl = status.actionsUrl || job.actionsUrl;
        const phaseChanged =
          status.phase !== job.livePhase ||
          status.phaseMessage !== job.livePhaseMessage ||
          status.phaseUpdatedAt !== job.livePhaseUpdatedAt ||
          status.buildPassed !== job.liveBuildPassed ||
          nextActionsUrl !== job.actionsUrl;
        if (phaseChanged) {
          job.livePhase = status.phase ?? job.livePhase;
          job.livePhaseMessage = status.phaseMessage ?? job.livePhaseMessage;
          job.livePhaseUpdatedAt = status.phaseUpdatedAt ?? job.livePhaseUpdatedAt;
          if (typeof status.buildPassed === 'boolean') {
            job.liveBuildPassed = status.buildPassed;
          }
          job.actionsUrl = nextActionsUrl;
          dynamicState.queuedActionsUrl = nextActionsUrl;
          saveStoredPendingJob(viewState.report, job);
          shouldRerender = true;
        }
      }
    } else if (job.method === 'fork') {
      const res = await fetchGithubDynamicAttestation({
        owner: report.target.owner,
        repo: report.target.repo,
        commitSha,
        attestationRepo: job.forkRepo,
        pat: formValues.pat || dynamicState.forkPat || undefined,
      });

      if (viewState.kind !== 'result' || request !== activeRequestId || viewState.report !== report || dynamicState.inFlight !== job) return;

      if (res.attestation && matchesAuditTarget(res.attestation, report.target)) {
        stopDynamicPolling();
        clearStoredPendingJob(viewState.report);
        dynamicState.inFlight = undefined;
        dynamicState.busy = false;
        dynamicState.queuedActionsUrl = undefined;
        dynamicState.statusMessage = res.provenanceNote;
        dynamicState.statusKind =
          res.attestation.source === 'github-sigstore-attestation' ? 'success' : 'info';
        viewState = {
          ...viewState,
          report: applyDynamicAttestation(viewState.report, res.attestation),
        };
        renderApp();
        return;
      }
    }
  } finally {
    if (request === activeRequestId && dynamicState.inFlight === job) {
      pollInProgress = false;
      dynamicState.pollCountdownSec = POLL_INTERVAL_SEC;
      if (manual) {
        dynamicState.busy = false;
      }
      if (shouldRerender) {
        if (dynamicState.inFlight) {
          const elapsedSec = Math.max(
            0,
            Math.floor((Date.now() - dynamicState.inFlight.startedAtMs) / 1000),
          );
          lastRenderedPhaseIndex = resolveAsyncPhase(dynamicState.inFlight, elapsedSec).index;
        }
        renderApp();
      } else {
        updateLiveTimersInDom();
      }
    }
  }
}

function startDynamicPolling(): void {
  stopDynamicPolling();
  if (!dynamicState.inFlight) return;
  const elapsedSec = Math.max(
    0,
    Math.floor((Date.now() - dynamicState.inFlight.startedAtMs) / 1000),
  );
  lastRenderedPhaseIndex = resolveAsyncPhase(dynamicState.inFlight, elapsedSec).index;
  dynamicState.pollCountdownSec = POLL_INTERVAL_SEC;
  pollTickTimer = window.setInterval(() => {
    if (!dynamicState.inFlight || viewState.kind !== 'result') {
      stopDynamicPolling();
      return;
    }
    if (document.hidden) return;
    const next = (dynamicState.pollCountdownSec ?? POLL_INTERVAL_SEC) - 1;
    dynamicState.pollCountdownSec = Math.max(0, next);
    updateLiveTimersInDom();
    if (dynamicState.pollCountdownSec <= 0) {
      dynamicState.pollCountdownSec = POLL_INTERVAL_SEC;
      void pollInFlightDynamicJob(false);
    }
  }, 1000);
}

function resetDynamicTransientStatus(): void {
  stopDynamicPolling();
  dynamicState.busy = false;
  dynamicState.selectedMethod = undefined;
  dynamicState.altMethodsOpen = false;
  dynamicState.rerunOpen = false;
  dynamicState.statusMessage = undefined;
  dynamicState.statusCode = undefined;
  dynamicState.statusKind = undefined;
  dynamicState.queuedActionsUrl = undefined;
  dynamicState.highlightFallback = undefined;
  dynamicState.uploadedFileSha256 = undefined;
  dynamicState.inFlight = undefined;
  dynamicState.pollCountdownSec = POLL_INTERVAL_SEC;
}

function createScanWorker(): Worker {
  const worker = new Worker(new URL('../worker/scan.worker.ts', import.meta.url), { type: 'module' });
  worker.addEventListener('message', onScanMessage);
  return worker;
}

let scanWorker = createScanWorker();

// A synchronous inflater cannot process a queued cancel message.
function interruptScan(): void {
  scanWorker.terminate();
  scanWorker = createScanWorker();
}

// Close open Export dropdown menus on outside click or Escape
document.addEventListener('click', (event) => {
  const target = event.target as Node | null;
  document.querySelectorAll<HTMLDetailsElement>('details.export-dropdown[open]').forEach((el) => {
    if (!target || !el.contains(target)) {
      el.open = false;
    }
  });
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    document.querySelectorAll<HTMLDetailsElement>('details.export-dropdown[open]').forEach((el) => {
      el.open = false;
    });
  }
});

let loginPopup: { handle: Window; attempt: string; request: number } | undefined;
let expiryTimer: number | undefined;

function updateSession(session?: GitHubOAuthSession): void {
  window.clearTimeout(expiryTimer);
  dynamicState.oauthSession = session;
  if (dynamicState.statusMessage?.startsWith('Signed in as @')) {
    dynamicState.statusMessage = undefined;
    dynamicState.statusKind = undefined;
  }
  if (session?.expiresAt) {
    expiryTimer = window.setTimeout(() => {
      const current = loadStoredOAuthSession();
      updateSession(current);
      renderApp();
    }, Math.max(0, Math.min(86400000, Date.parse(session.expiresAt) - Date.now())));
  }
}

updateSession(dynamicState.oauthSession);

window.addEventListener('message', (event: MessageEvent) => {
  const data = event.data;
  const popup = loginPopup;
  if (!popup || event.source !== popup.handle || !WORKER_ORIGIN || event.origin !== WORKER_ORIGIN ||
      data?.type !== 'cleansheet:oauth' || data.attempt !== popup.attempt) return;
  loginPopup = undefined;
  finishAttempt(popup.attempt);
  const { session } = parseStoredOAuthSession(JSON.stringify(data));
  if (data.ok && session) {
    updateSession(session);
    saveStoredOAuthSession(session);
  }
  if (popup.request !== activeRequestId) {
    renderApp();
    return;
  }
  if (!data.ok || !session) {
    dynamicState.statusMessage = data.error || 'GitHub sign-in did not complete.';
    dynamicState.statusKind = 'warn';
    if (data.code === 'ACCOUNT_TOO_NEW') {
      dynamicState.highlightFallback = 'reviewer-fork';
      dynamicState.selectedMethod = 'fork';
    }
  }
  activeTab = 'kernel';
  renderApp();
});

// Shared identity never changes another tab's navigation or running job.
window.addEventListener('storage', (event: StorageEvent) => {
  if (event.key !== OAUTH_SESSION_STORAGE_KEY && event.key !== null) return;
  discardTabSession();
  updateSession(loadStoredOAuthSession());
  renderApp();
});

function consumeOAuthRedirectHash(): void {
  const { hash, pathname, search } = window.location;
  if (!/^#cs_auth(?:_error)?=/.test(hash)) return;
  const params = new URLSearchParams(hash.slice(1));
  const raw = params.get('cs_auth');
  let attempt = params.get('attempt') ?? undefined;
  let restored = search;
  try {
    if (raw) attempt = JSON.parse(raw).attempt;
    const pending = finishAttempt(attempt);
    if ((pending && conflictingTarget(search, pending)) || (attempt && !pending) ||
        (!attempt && (!new URLSearchParams(search).get('ref') || !new URLSearchParams(search).get('repo')))) {
      viewState = { kind: 'error', code: 'INVALID_INPUT',
        message: 'Could not confirm the original sign-in target. Check the repository, commit and package before scanning again.' };
      restored = '';
      return;
    }
    const { session } = parseStoredOAuthSession(raw);
    if (session) {
      updateSession(session);
      saveStoredOAuthSession(session);
    } else {
      dynamicState.statusMessage = params.get('cs_auth_error') || 'GitHub sign-in did not complete.';
      dynamicState.statusKind = 'warn';
    }
    openKernelTabAfterScan = true;
    restored = mergeOAuthRedirectSearch(search, pending);
  } catch {
    restored = '';
  } finally {
    window.history.replaceState(null, '', pathname + restored);
  }
}

function handleSignInGithub(): void {
  if (!WORKER_URL) return;
  const baseUrl = WORKER_URL.replace(/\/+$/, '');
  const target = extractOAuthReturnTarget(
    viewState.kind === 'result' ? viewState.report : undefined,
    formValues,
    window.location.search,
  );
  const returnTo = buildOAuthReturnUrl(
    window.location.origin,
    window.location.pathname,
    window.location.search,
    target,
  );
  if (!target.repo) return;
  const attempt = rememberAttempt(target);
  const popupUrl = `${baseUrl}/auth/github/start?returnTo=${encodeURIComponent(returnTo)}&attempt=${attempt}&mode=popup`;

  const w = 540;
  const h = 680;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
  const popup = window.open(
    popupUrl,
    'cleansheet_github_oauth_' + attempt,
    `popup=yes,width=${w},height=${h},left=${left},top=${top}`,
  );

  if (!popup) {
    // Popup blocked -> seamless redirect fallback preserving current permalink
    const redirectUrl = `${baseUrl}/auth/github/start?returnTo=${encodeURIComponent(returnTo)}&attempt=${attempt}&mode=redirect`;
    window.location.assign(redirectUrl);
    return;
  }
  loginPopup = { handle: popup, attempt, request: activeRequestId };
  popup.focus();
}

function handleSignOutGithub(): void {
  updateSession(undefined);
  saveStoredOAuthSession(undefined);
  dynamicState.statusMessage = 'Signed out of GitHub.';
  dynamicState.statusKind = 'info';
  renderApp();
}

// Immediately check in-flight verification when returning to a backgrounded tab
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && dynamicState.inFlight && viewState.kind === 'result') {
    void pollInFlightDynamicJob(false);
  }
});

function canonicalRepoKey(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    const parsed = parseGithubInput(trimmed);
    return `${parsed.owner.toLowerCase()}/${parsed.repo.toLowerCase()}`;
  } catch {
    return null;
  }
}

function clearRepoScopedFormValues(): void {
  formValues.ref = '';
  formValues.subdir = '';
  formValues.companionTexPath = '';
  formValues.arxivId = '';
  formValues.companionTexFileName = undefined;
  companionTexFile = null;
}

function syncRepoScopedInputsInDom(): void {
  const syncInput = (id: string, value: string): void => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el && el.value !== value) el.value = value;
  };
  syncInput('ref-input', formValues.ref);
  syncInput('subdir-input', formValues.subdir);
  syncInput('tex-path-input', formValues.companionTexPath);
  syncInput('arxiv-input', formValues.arxivId);
  const optBtn = document.getElementById('options-toggle-btn');
  if (optBtn) {
    const activeCount = countActiveOptions(formValues);
    optBtn.textContent = activeCount > 0 ? `Options (${activeCount})` : 'Options';
  }
}

function reconcileRepoTargetChange(nextRepoInput: string): boolean {
  const nextKey = canonicalRepoKey(nextRepoInput);
  if (!nextKey) return false;
  let cleared = false;
  if (activeRepoKey && nextKey !== activeRepoKey) {
    clearRepoScopedFormValues();
    cleared = true;
  } else {
    // If user pastes a full /tree/<ref>/<subdir> URL for the same repo, let URL ref/subdir win
    try {
      const parsed = parseGithubInput(nextRepoInput);
      if (parsed.ref && formValues.ref.trim() && parsed.ref !== formValues.ref.trim()) {
        formValues.ref = '';
        cleared = true;
      }
      if (parsed.subdir && formValues.subdir.trim() && parsed.subdir !== formValues.subdir.trim()) {
        formValues.subdir = '';
        cleared = true;
      }
    } catch {
      // ignore
    }
  }
  activeRepoKey = nextKey;
  return cleared;
}

function readUrlParams(): { hasRepo: boolean; wantsExamples: boolean; wantsCite: boolean } {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view')?.trim().toLowerCase();
  const citeParam = params.get('cite')?.trim().toLowerCase();
  const repo = params.get('repo')?.trim();
  const ref = params.get('ref')?.trim();
  const subdir = params.get('subdir')?.trim();
  const tex = params.get('tex')?.trim();
  const arxiv = params.get('arxiv')?.trim();

  if (repo) {
    formValues.repoInput = repo;
    activeRepoKey = canonicalRepoKey(repo);
  }
  if (ref) formValues.ref = ref;
  if (subdir) formValues.subdir = subdir;
  if (tex) formValues.companionTexPath = tex;
  if (arxiv) formValues.arxivId = arxiv;

  const wantsExamples = !repo && (view === 'examples' || window.location.hash === '#examples');
  const wantsCite =
    citeParam === '1' ||
    citeParam === 'true' ||
    view === 'cite' ||
    window.location.hash === '#cite';
  return { hasRepo: Boolean(repo), wantsExamples, wantsCite };
}

async function loadExamplesFeed(force = false): Promise<void> {
  if (examplesState.loading) return;
  if (examplesLoadedOnce && !force && !examplesState.error) return;
  examplesState.loading = true;
  examplesState.error = undefined;
  renderApp();
  try {
    const res = await fetchVerifiedGoldExamples(MONITOR_FEED_URL);
    examplesState.entries = res.entries;
    examplesState.generatedAt = res.generatedAt;
    examplesLoadedOnce = true;
  } catch (err) {
    examplesState.error = err instanceof Error ? err.message : String(err);
  } finally {
    examplesState.loading = false;
    renderApp();
  }
}

function openExamplesView(updateHistory = true): void {
  pageView = 'examples';
  if (updateHistory) {
    window.history.replaceState(null, '', `${window.location.pathname}?view=examples`);
  }
  renderApp();
  void loadExamplesFeed(false);
}

function openScorecardFromExample(entry: PublicFeedEntry): void {
  pageView = 'auditor';
  clearRepoScopedFormValues();
  formValues.repoInput = `${entry.repoOwner}/${entry.repoName}`;
  formValues.ref = entry.commitSha;
  formValues.subdir = entry.subdir || '';
  formValues.arxivId = entry.arxivId || '';
  activeRepoKey = `${entry.repoOwner.toLowerCase()}/${entry.repoName.toLowerCase()}`;
  void startGithubScan(false);
}

function syncCanonicalUrl(report: ScorecardReportV1): void {
  if (report.target.sourceKind !== 'github-public' || !report.target.owner || !report.target.repo) {
    window.history.replaceState(null, '', window.location.pathname);
    return;
  }
  activeRepoKey = `${report.target.owner.toLowerCase()}/${report.target.repo.toLowerCase()}`;
  const params = new URLSearchParams();
  params.set('repo', `${report.target.owner}/${report.target.repo}`);
  params.set('ref', report.target.commitSha);
  if (report.target.subdir) params.set('subdir', report.target.subdir);
  if (report.target.companionTexPath) params.set('tex', report.target.companionTexPath);
  if (report.target.arxivId) params.set('arxiv', report.target.arxivId);

  const nextUrl = `${window.location.pathname}?${params.toString()}`;
  window.history.replaceState(null, '', nextUrl);
}

function resetToHome(): void {
  if (viewState.kind === 'scanning') {
    interruptScan();
  }
  stopDynamicPolling();
  activeRequestId++;
  pageView = 'auditor';
  formValues.repoInput = '';
  clearRepoScopedFormValues();
  activeRepoKey = null;
  viewState = { kind: 'idle' };
  activeTab = 'static';
  advancedOpen = false;
  window.history.replaceState(null, '', window.location.pathname);
  renderApp();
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

  reconcileRepoTargetChange(repoInput);

  stopDynamicPolling();
  const requestId = ++activeRequestId;
  if (formValues.pat) window.history.replaceState(null, '', window.location.pathname);
  lastSourceKind = formValues.pat ? 'github-private' : 'github-public';
  advancedOpen = false;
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
    if (requestId !== activeRequestId) return;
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
  stopDynamicPolling();
  const requestId = ++activeRequestId;
  lastSourceKind = 'local-zip';
  advancedOpen = false;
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
    if (requestId !== activeRequestId) return;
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
  interruptScan();
  activeRequestId++;
  viewState = { kind: 'idle' };
  renderApp();
}

function onScanMessage(event: MessageEvent<WorkerResponse>): void {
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
    const preservedOAuthNotice = openKernelTabAfterScan ? dynamicState.statusMessage : undefined;
    const preservedOAuthKind = openKernelTabAfterScan ? dynamicState.statusKind : undefined;
    resetDynamicTransientStatus();
    if (preservedOAuthNotice) {
      dynamicState.statusMessage = preservedOAuthNotice;
      dynamicState.statusKind = preservedOAuthKind;
    }
    activeTab = openKernelTabAfterScan ? 'kernel' : 'static';
    openKernelTabAfterScan = false;
    lastSourceKind = msg.report.target.sourceKind;
    if (msg.report.target.sourceKind !== 'local-zip') {
      formValues.ref = msg.report.target.commitSha;
      formValues.subdir = msg.report.target.subdir ?? '';
    }
    syncCanonicalUrl(msg.report);

    // Reconcile cached results vs. in-flight verification jobs (for reload recovery)
    if (msg.report.dynamicAttestation) {
      clearStoredPendingJob(msg.report);
    } else if (msg.pendingDynamicJob) {
      if (msg.pendingDynamicJob.phase === 'failed') {
        clearStoredPendingJob(msg.report);
        dynamicState.queuedActionsUrl = msg.pendingDynamicJob.actionsUrl;
        dynamicState.statusCode = 'RUNNER_FAILED';
        dynamicState.statusMessage =
          msg.pendingDynamicJob.failedError ||
          msg.pendingDynamicJob.phaseMessage ||
          'Previous clean-room verification run failed on the runner. Inspect the Actions log or retry.';
        dynamicState.statusKind = 'error';
      } else {
        const parsedStart = msg.pendingDynamicJob.queuedAt
          ? Date.parse(msg.pendingDynamicJob.queuedAt)
          : NaN;
        const stored = loadStoredPendingJob(msg.report);
        const job: InFlightDynamicJob = {
          method: 'cloud',
          startedAtMs: Number.isFinite(parsedStart)
            ? parsedStart
            : stored?.startedAtMs ?? Date.now(),
          actionsUrl: msg.pendingDynamicJob.actionsUrl ?? stored?.actionsUrl,
          recoveredFromReload: true,
          livePhase: msg.pendingDynamicJob.phase,
          livePhaseMessage: msg.pendingDynamicJob.phaseMessage,
          livePhaseUpdatedAt: msg.pendingDynamicJob.phaseUpdatedAt,
          liveBuildPassed: msg.pendingDynamicJob.buildPassed,
        };
        dynamicState.inFlight = job;
        dynamicState.queuedActionsUrl = job.actionsUrl;
        saveStoredPendingJob(msg.report, job);
        startDynamicPolling();
      }
    } else {
      const stored = loadStoredPendingJob(msg.report);
      if (stored) {
        const job: InFlightDynamicJob = {
          method: stored.method,
          startedAtMs: stored.startedAtMs,
          actionsUrl: stored.actionsUrl,
          forkRepo: stored.forkRepo,
          recoveredFromReload: true,
        };
        dynamicState.inFlight = job;
        dynamicState.queuedActionsUrl = job.actionsUrl;
        if (stored.forkRepo && !dynamicState.forkRepo) {
          dynamicState.forkRepo = stored.forkRepo;
        }
        startDynamicPolling();
      }
    }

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
}

function scrollDynamicStatusIntoView(): void {
  const el = document.getElementById('dynamic-status-callout');
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

async function handleDispatchPublicPool(mode: 'oauth' | 'passcode' = 'oauth'): Promise<void> {
  if (viewState.kind !== 'result' || !WORKER_URL) return;
  const { report } = viewState;
  const request = activeRequestId;
  activeTab = 'kernel';
  dynamicState.busy = true;
  dynamicState.statusMessage = 'Checking cache, static pre-gate & dispatching to clean-room runner…';
  dynamicState.statusCode = undefined;
  dynamicState.statusKind = 'info';
  dynamicState.highlightFallback = undefined;
  renderApp();

  const passcode = mode === 'passcode' ? dynamicState.passcode || undefined : undefined;
  const oauthToken =
    mode === 'oauth'
      ? dynamicState.oauthSession?.sessionToken || dynamicState.oauthToken || formValues.pat || undefined
      : undefined;

  const outcome = await dispatchWorkerVerification({
    workerUrl: WORKER_URL,
    owner: report.target.owner,
    repo: report.target.repo,
    commitSha: report.target.commitSha,
    subdir: report.target.subdir,
    passcode,
    oauthToken,
  });

  if (viewState.kind !== 'result' || request !== activeRequestId || viewState.report !== report) return;
  dynamicState.busy = false;

  if (outcome.code === 'SESSION_EXPIRED' && oauthToken && oauthToken === dynamicState.oauthSession?.sessionToken) {
    updateSession(undefined);
    saveStoredOAuthSession(undefined);
  }

  let shouldScrollStatus = false;
  if (outcome.kind === 'cached' && outcome.attestation) {
    stopDynamicPolling();
    clearStoredPendingJob(viewState.report);
    dynamicState.inFlight = undefined;
    viewState = {
      ...viewState,
      report: applyDynamicAttestation(viewState.report, outcome.attestation),
    };
    dynamicState.statusMessage = outcome.message;
    dynamicState.statusCode = undefined;
    dynamicState.statusKind = 'success';
  } else if (outcome.kind === 'queued') {
    const job: InFlightDynamicJob = {
      method: 'cloud',
      startedAtMs: Date.now(),
      actionsUrl: outcome.actionsUrl,
      recoveredFromReload: false,
      livePhase: outcome.phase ?? 'queued',
      livePhaseMessage: outcome.phaseMessage,
      livePhaseUpdatedAt: outcome.phaseUpdatedAt,
    };
    dynamicState.inFlight = job;
    dynamicState.queuedActionsUrl = outcome.actionsUrl;
    saveStoredPendingJob(viewState.report, job);
    startDynamicPolling();
    const quotaText = outcome.quota
      ? ` (Quota: ${outcome.quota.userUsed}/${outcome.quota.userLimit} user, ${outcome.quota.globalUsed}/${outcome.quota.globalLimit} global today)`
      : '';
    dynamicState.statusMessage = `${outcome.message}${quotaText}`;
    dynamicState.statusCode = undefined;
    dynamicState.statusKind = 'info';
  } else if (outcome.kind === 'fallback') {
    dynamicState.highlightFallback = outcome.fallback;
    if (outcome.fallback === 'reviewer-fork') {
      dynamicState.selectedMethod = 'fork';
    } else if (outcome.fallback === 'local-cli') {
      dynamicState.selectedMethod = 'cli';
    }
    dynamicState.statusMessage = outcome.message;
    dynamicState.statusCode = outcome.code;
    dynamicState.statusKind = 'warn';
    shouldScrollStatus = true;
  } else {
    dynamicState.statusMessage = outcome.message;
    dynamicState.statusCode = outcome.code;
    dynamicState.statusKind = 'error';
    shouldScrollStatus = true;
  }
  renderApp();
  if (shouldScrollStatus) scrollDynamicStatusIntoView();
}

async function handleDispatchReviewerFork(): Promise<void> {
  if (viewState.kind !== 'result') return;
  const { report } = viewState;
  const request = activeRequestId;
  activeTab = 'kernel';
  dynamicState.busy = true;
  dynamicState.statusMessage = 'Dispatching clean-room verification on your Reviewer Fork…';
  dynamicState.statusCode = undefined;
  dynamicState.statusKind = 'info';
  renderApp();

  const res = await dispatchReviewerForkVerification({
    forkRepo: dynamicState.forkRepo,
    targetOwner: report.target.owner,
    targetRepo: report.target.repo,
    commitSha: report.target.commitSha,
    subdir: report.target.subdir,
    pat: dynamicState.forkPat || formValues.pat,
  });

  if (viewState.kind !== 'result' || request !== activeRequestId || viewState.report !== report) return;
  dynamicState.busy = false;

  dynamicState.statusMessage = res.message;
  dynamicState.statusCode = res.ok ? undefined : 'FORK_DISPATCH_FAILED';
  dynamicState.statusKind = res.ok ? 'info' : 'error';
  if (res.ok) {
    const job: InFlightDynamicJob = {
      method: 'fork',
      startedAtMs: Date.now(),
      actionsUrl: res.actionsUrl,
      forkRepo: dynamicState.forkRepo.trim() || undefined,
      recoveredFromReload: false,
    };
    dynamicState.inFlight = job;
    dynamicState.queuedActionsUrl = res.actionsUrl;
    saveStoredPendingJob(viewState.report, job);
    startDynamicPolling();
  }
  renderApp();
  if (!res.ok) scrollDynamicStatusIntoView();
}

async function handleCheckGithubAttestations(attestationRepo?: string): Promise<void> {
  if (viewState.kind !== 'result') return;
  const { report } = viewState;
  const request = activeRequestId;
  activeTab = 'kernel';
  dynamicState.busy = true;
  dynamicState.statusMessage = 'Querying GitHub Sigstore Attestations & Check Runs…';
  dynamicState.statusKind = 'info';
  renderApp();

  const res = await fetchGithubDynamicAttestation({
    owner: report.target.owner,
    repo: report.target.repo,
    commitSha: report.target.commitSha,
    attestationRepo,
    subjectSha256: dynamicState.uploadedFileSha256,
    pat: formValues.pat || dynamicState.forkPat || undefined,
  });

  if (viewState.kind !== 'result' || request !== activeRequestId || viewState.report !== report) return;
  dynamicState.busy = false;

  if (res.attestation && matchesAuditTarget(res.attestation, report.target)) {
    stopDynamicPolling();
    clearStoredPendingJob(viewState.report);
    dynamicState.inFlight = undefined;
    const merged = res.attestation;
    viewState = {
      ...viewState,
      report: applyDynamicAttestation(viewState.report, merged),
    };
    dynamicState.statusMessage = res.provenanceNote;
    dynamicState.statusKind =
      merged.source === 'github-sigstore-attestation' ? 'success' : 'info';
  } else {
    dynamicState.statusMessage = res.provenanceNote;
    dynamicState.statusKind = 'warn';
  }
  renderApp();
}

async function handleUploadDynamicJson(file: File): Promise<void> {
  if (viewState.kind !== 'result') return;
  const request = activeRequestId;
  const { report } = viewState;
  try {
    const bytes = await file.arrayBuffer();
    const sha256 = await computeFileSha256Hex(bytes);
    if (viewState.kind !== 'result' || request !== activeRequestId || viewState.report !== report) return;
    const text = new TextDecoder('utf-8').decode(bytes);
    const parsed: unknown = JSON.parse(text);
    const att = parseDynamicReportV2(parsed, 'uploaded-file');
    if (!matchesAuditTarget(att, report.target)) throw new Error('Repository, commit or package mismatch.');
    activeTab = 'kernel';
    stopDynamicPolling();
    dynamicState.inFlight = undefined;
    dynamicState.busy = false;
    dynamicState.uploadedFileSha256 = sha256;
    dynamicState.rerunOpen = false;
    dynamicState.altMethodsOpen = false;
    viewState = {
      ...viewState,
      report: applyDynamicAttestation(viewState.report, att),
    };
    dynamicState.statusMessage = sha256
      ? `Loaded ${file.name} (Self-Reported Dynamic Result · sha256:${sha256.slice(0, 12)}…). Use "Check GitHub attestations" if this artifact was signed via Sigstore.`
      : `Loaded ${file.name} (Self-Reported Dynamic Result).`;
    dynamicState.statusKind = 'info';
  } catch (err) {
    if (viewState.kind !== 'result' || request !== activeRequestId || viewState.report !== report) return;
    activeTab = 'kernel';
    dynamicState.statusMessage = `Could not parse ${file.name}: ${err instanceof Error ? err.message : String(err)}`;
    dynamicState.statusKind = 'error';
  }
  renderApp();
}

function handleClearDynamicAttestation(): void {
  if (viewState.kind !== 'result') return;
  const r = viewState.report;
  dynamicState.busy = false;
  dynamicState.uploadedFileSha256 = undefined;
  dynamicState.statusMessage = undefined;
  viewState = {
    ...viewState,
    report: {
      ...r,
      summary: {
        ...r.summary,
        verificationScope: 'static',
        badgeLabel: r.summary.incompleteScan
          ? `cLEANsheet Provisional Static ${r.summary.tier} (Incomplete Scan)`
          : `cLEANsheet Static ${r.summary.tier}`,
      },
      dynamicAttestation: undefined,
    },
  };
  renderApp();
}

function handleDismissInFlight(): void {
  if (viewState.kind !== 'result') return;
  dynamicState.busy = false;
  stopDynamicPolling();
  clearStoredPendingJob(viewState.report);
  dynamicState.inFlight = undefined;
  dynamicState.statusMessage = undefined;
  renderApp();
}

/**
 * Merged single top bar combining cLEANsheet branding, version pill, and ANRG USC attribution.
 */
function renderTopBar(): HTMLElement {
  return h(
    'header',
    { className: 'anrg-bar', role: 'banner' },
    h(
      'div',
      { className: 'anrg-bar-inner' },
      h(
        'div',
        { className: 'topbar-brand-group' },
        h(
          'button',
          {
            className: 'topbar-home-btn',
            type: 'button',
            onClick: resetToHome,
            title: 'Return to cLEANsheet home',
          },
          h('h1', { className: 'topbar-title' }, TOOL_META.name),
        ),
        h(
          'span',
          { className: 'topbar-pill' },
          `v${TOOL_META.version} · Rubric ${TOOL_META.rubricVersion}`,
        ),
        h(
          'a',
          {
            className: 'anrg-bar-sub-link',
            href: TOOL_META.anrgUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          'ANRG · USC Viterbi',
        ),
      ),
      h(
        'nav',
        { className: 'anrg-bar-nav', ariaLabel: 'ANRG and Project Links' },
        h(
          'a',
          {
            id: 'topbar-examples-link',
            className: pageView === 'examples' ? 'is-active' : undefined,
            href: '?view=examples',
            onClick: (e) => {
              e.preventDefault();
              openExamplesView(true);
            },
          },
          'Good Examples',
        ),
        h(
          'a',
          {
            href: TOOL_META.paperPdfUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            title: `${CITATION_META.authors} (${CITATION_META.year}), "${CITATION_META.title}"`,
          },
          'Read Paper (PDF)',
        ),
        h(
          'a',
          {
            id: 'topbar-glossary-link',
            href: '#paper-glossary',
            onClick: (e) => {
              e.preventDefault();
              openGlossaryPanel();
            },
          },
          'Guide & Glossary',
        ),
        h(
          'a',
          {
            id: 'topbar-limitations-link',
            href: '#scope-limitations',
            onClick: (e) => {
              e.preventDefault();
              openLimitationsPanel();
            },
          },
          'Limitations',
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

/**
 * Calm, centered landing headline shown ONLY in idle mode, clearly framing
 * the two-stage workflow (instant Static Hygiene → optional Clean-Room Kernel Verification).
 */
function renderLandingIntro(): HTMLElement {
  return h(
    'section',
    { className: 'landing-intro' },
    h('h2', { className: 'landing-heading' }, 'Static & Kernel Auditor for Lean 4 Repositories'),
    h(
      'p',
      { className: 'landing-tagline' },
      'Two-stage certification: pass ',
      h('strong', null, 'Stage 1 (Static Hygiene)'),
      ' instantaneously in your browser, then complete ',
      h('strong', null, 'Stage 2 (Clean-Room Kernel Verification)'),
      ' to earn our highest badge — ',
      h('strong', null, 'Verified Gold'),
      '. Grounded in ',
      h(
        'a',
        { href: TOOL_META.paperPdfUrl, target: '_blank', rel: 'noopener noreferrer' },
        `${CITATION_META.shortTitle} (PDF ↗)`,
      ),
      '.',
    ),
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

/**
 * Collapsed-by-default 6-category rubric disclosure on the landing page,
 * keeping idle view serene while preserving full discoverability on click.
 */
function renderIdleOverview(): HTMLElement {
  return h(
    'details',
    {
      className: 'card quiet-details',
      id: 'rubric-overview',
      ariaLabel: 'Six Deterministic Grading Categories',
    },
    h(
      'summary',
      { className: 'quiet-summary' },
      h('span', { className: 'quiet-summary-title' }, 'What gets checked? (6 deterministic categories)'),
      h('span', { className: 'quiet-toggle' }, 'Expand'),
    ),
    h(
      'div',
      { className: 'quiet-body' },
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
            ),
            h('p', { className: 'category-summary' }, cat.summary),
          ),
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
      { className: 'footer-citation' },
      `Scientific basis: ${CITATION_META.authors} (${CITATION_META.year}), "${CITATION_META.title}" — `,
      h(
        'a',
        { href: TOOL_META.paperPdfUrl, target: '_blank', rel: 'noopener noreferrer' },
        'Read Latest Paper PDF ↗',
      ),
      ' · ',
      h(
        'a',
        { href: TOOL_META.studyRepoUrl, target: '_blank', rel: 'noopener noreferrer' },
        'Dataset & Replication Repo ↗',
      ),
      ' · ',
      h(
        'a',
        {
          href: TOOL_META.proofRosettaRepoUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
          title:
            'Proof Rosetta: companion agent skill for statement-locked Lean 4 formalization, interactive Folio readers, and human statement-correspondence review',
        },
        'Companion Tool: Proof Rosetta ↗',
      ),
      ' · ',
      h(
        'a',
        {
          id: 'footer-cite-link',
          href: '#cite',
          onClick: (e) => {
            e.preventDefault();
            openHelpModal('cite');
          },
        },
        'Cite / Copy BibTeX',
      ),
      '.',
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
  const isIdle = viewState.kind === 'idle';

  const inputCard = renderInputForm(
    formValues,
    {
      busy,
      compact: !isIdle,
      workerConfigured: Boolean(WORKER_URL),
      advancedOpen,
    },
    {
      onChangeValues: (patch) => {
        Object.assign(formValues, patch);
        if ('repoInput' in patch) {
          const hadCompanionFile = Boolean(companionTexFile);
          const cleared = reconcileRepoTargetChange(formValues.repoInput);
          if (cleared) {
            if (hadCompanionFile && advancedOpen) {
              renderApp();
              return;
            }
            syncRepoScopedInputsInDom();
          }
        } else {
          syncRepoScopedInputsInDom();
        }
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
      onToggleAdvanced: () => {
        advancedOpen = !advancedOpen;
        renderApp();
      },
    },
  );

  const contentNodes: HTMLElement[] = [];

  if (pageView === 'examples') {
    contentNodes.push(
      renderExamplesFeed(examplesState, {
        onSelectRole: (role) => {
          examplesState.selectedRole = role;
          renderApp();
        },
        onOpenScorecard: (entry) => {
          openScorecardFromExample(entry);
        },
        onRetry: () => {
          void loadExamplesFeed(true);
        },
        onBackToAuditor: () => {
          pageView = 'auditor';
          if (viewState.kind === 'result') {
            syncCanonicalUrl(viewState.report);
          } else {
            window.history.replaceState(null, '', window.location.pathname);
          }
          renderApp();
        },
      }),
    );
    contentNodes.push(renderFooter());
    root.appendChild(renderTopBar());
    root.appendChild(h('main', { className: 'shell' }, ...contentNodes));
    return;
  }

  if (isIdle) {
    contentNodes.push(renderLandingIntro());
  }

  contentNodes.push(inputCard);

  if (isIdle) {
    contentNodes.push(
      h(
        'div',
        { className: 'examples-cta-row' },
        h(
          'span',
          { className: 'examples-cta-text' },
          'Looking for clean Lean 4 paper repositories to model your project after?',
        ),
        h(
          'button',
          {
            id: 'landing-examples-btn',
            className: 'btn btn-small btn-secondary',
            type: 'button',
            onClick: () => openExamplesView(true),
          },
          'Browse Good Examples to Follow →',
        ),
      ),
    );
  }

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
          advancedOpen = false;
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

    const openKernelTab = () => {
      activeTab = 'kernel';
      renderApp();
    };

    const tabContentNodes: Array<HTMLElement | null> =
      activeTab === 'static'
        ? [renderFindingsAndFixes(report, { onOpenKernelTab: openKernelTab })]
        : [
            renderDynamicPanel(report, dynamicState, {
              onChangeState: (patch, rerender) => {
                Object.assign(dynamicState, patch);
                if (rerender) renderApp();
              },
              onSwitchToStaticTab: () => {
                activeTab = 'static';
                renderApp();
              },
              onSignInGithub: () => {
                handleSignInGithub();
              },
              onSignOutGithub: () => {
                handleSignOutGithub();
              },
              onDispatchPublicPool: (mode) => {
                void handleDispatchPublicPool(mode);
              },
              onDispatchReviewerFork: () => {
                void handleDispatchReviewerFork();
              },
              onCheckGithubAttestations: (attRepo) => {
                void handleCheckGithubAttestations(attRepo);
              },
              onPollNow: () => {
                void pollInFlightDynamicJob(true);
              },
              onDismissInFlight: () => {
                handleDismissInFlight();
              },
              onUploadDynamicJson: (file) => {
                void handleUploadDynamicJson(file);
              },
              onClearDynamicAttestation: () => {
                handleClearDynamicAttestation();
              },
            }),
          ];

    // Streamlined Scorecard hierarchy:
    // Verdict Card -> Unified 2-Step Certification Stepper -> Active Step Workspace
    const scorecardStack = h(
      'div',
      { className: 'scorecard-stack' },
      renderVerdictCard(report, {
        onAuditLatestHead: (defaultBranch) => {
          formValues.ref = defaultBranch;
          void startGithubScan(false);
        },
        onOpenKernelVerification: openKernelTab,
      }),
      renderWorkspaceTabs(report, activeTab, dynamicState, (nextTab) => {
        activeTab = nextTab;
        renderApp();
      }),
      ...tabContentNodes,
    );
    contentNodes.push(scorecardStack);
  } else {
    contentNodes.push(renderIdleOverview());
  }

  contentNodes.push(renderFooter());

  root.appendChild(renderTopBar());
  root.appendChild(h('main', { className: 'shell' }, ...contentNodes));
}

// Initial mount + consume OAuth redirect hash + auto-run permalink, examples view, or cite modal
consumeOAuthRedirectHash();
const initialParams = readUrlParams();
if (initialParams.wantsExamples) {
  openExamplesView(false);
} else {
  renderApp();
  if (initialParams.hasRepo) {
    void startGithubScan(false);
  }
}
if (initialParams.wantsCite) {
  openHelpModal('cite');
}
