import { analyzeSnapshot } from '../core';
import {
  extractCompanionTexUpload,
  fetchCompanionArxiv,
  fetchGithubRepoSnapshot,
  fetchWorkerDynamicStatus,
  loadLocalZipSnapshot,
  ScanError,
} from '../github';
import type {
  PendingDynamicJobInfo,
  ScanGithubRequest,
  ScanLocalZipRequest,
  WorkerRequest,
  WorkerResponse,
} from './protocol';

const activeControllers = new Map<number, AbortController>();

function post(msg: WorkerResponse): void {
  self.postMessage(msg);
}

async function handleGithubScan(req: ScanGithubRequest, controller: AbortController): Promise<void> {
  const notices: string[] = [];

  const snapshot = await fetchGithubRepoSnapshot({
    repoInput: req.repoInput,
    ref: req.ref,
    subdir: req.subdir,
    companionTexPath: req.companionTexPath,
    arxivId: req.arxivId,
    pat: req.pat,
    workerUrl: req.workerUrl,
    allowOverSoftBudget: req.allowOverSoftBudget,
    signal: controller.signal,
    onProgress: (p) => {
      post({
        type: 'progress',
        requestId: req.requestId,
        phase: p.phase,
        completed: p.completed,
        total: p.total,
        message: p.message,
      });
    },
  });

  // Optional companion .tex upload (local dropzone)
  if (req.companionTexUpload) {
    try {
      const texFiles = extractCompanionTexUpload(
        new Uint8Array(req.companionTexUpload.bytes),
        req.companionTexUpload.filename,
      );
      const count = Object.keys(texFiles).length;
      if (count > 0) {
        snapshot.externalTexFiles = { ...(snapshot.externalTexFiles ?? {}), ...texFiles };
        notices.push(`Loaded ${count} companion .tex file(s) from ${req.companionTexUpload.filename}.`);
      } else {
        notices.push(`No .tex files found inside ${req.companionTexUpload.filename}.`);
      }
    } catch (err) {
      notices.push(
        `Could not extract companion manuscript ${req.companionTexUpload.filename}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else if (req.arxivId) {
    post({
      type: 'progress',
      requestId: req.requestId,
      phase: 'arxiv',
      completed: 0,
      total: 1,
      message: `Fetching companion arXiv manuscript ${req.arxivId}…`,
    });
    try {
      const arxivRes = await fetchCompanionArxiv(req.arxivId, {
        workerUrl: req.workerUrl,
        signal: controller.signal,
      });
      if (Object.keys(arxivRes.texFiles).length > 0) {
        snapshot.externalTexFiles = {
          ...(snapshot.externalTexFiles ?? {}),
          ...arxivRes.texFiles,
        };
      }
      if (arxivRes.note) {
        notices.push(arxivRes.note);
      }
    } catch (err) {
      notices.push(
        `Companion arXiv lookup skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Auto-detect permanently cached or in-flight v2 dynamic verification from Cloudflare Worker (0 GitHub API calls)
  let pendingDynamicJob: PendingDynamicJobInfo | undefined;
  if (req.workerUrl && snapshot.sourceKind === 'github-public') {
    const dynStatus = await fetchWorkerDynamicStatus({
      workerUrl: req.workerUrl,
      owner: snapshot.owner,
      repo: snapshot.repo,
      commitSha: snapshot.commitSha,
      subdir: snapshot.subdir,
      signal: controller.signal,
    });
    if (dynStatus.status === 'cached' && dynStatus.attestation) {
      snapshot.dynamicAttestation = dynStatus.attestation;
    } else if (dynStatus.status === 'queued') {
      pendingDynamicJob = {
        source: 'worker-pool',
        queuedAt: dynStatus.queuedAt,
        actionsUrl: dynStatus.actionsUrl,
        phase: dynStatus.phase,
        phaseMessage: dynStatus.phaseMessage,
        phaseUpdatedAt: dynStatus.phaseUpdatedAt,
        buildPassed: dynStatus.buildPassed,
      };
    } else if (dynStatus.status === 'failed') {
      pendingDynamicJob = {
        source: 'worker-pool',
        queuedAt: dynStatus.queuedAt,
        actionsUrl: dynStatus.actionsUrl,
        phase: 'failed',
        phaseMessage: dynStatus.phaseMessage,
        phaseUpdatedAt: dynStatus.phaseUpdatedAt,
        failedError: dynStatus.error,
      };
    }
  }

  post({
    type: 'progress',
    requestId: req.requestId,
    phase: 'analyze',
    completed: 1,
    total: 1,
    message: 'Running deterministic 6-category Lean 4 hygiene analysis…',
  });

  const report = analyzeSnapshot(snapshot);
  post({
    type: 'result',
    requestId: req.requestId,
    report,
    notices,
    pendingDynamicJob,
  });
}

async function handleLocalZipScan(req: ScanLocalZipRequest): Promise<void> {
  const notices: string[] = [];
  post({
    type: 'progress',
    requestId: req.requestId,
    phase: 'extract',
    completed: 0,
    total: 2,
    message: `Extracting ${req.archive.filename} locally in browser…`,
  });

  const snapshot = loadLocalZipSnapshot(
    new Uint8Array(req.archive.bytes),
    req.archive.filename,
    {
      subdir: req.subdir,
      companionTexPath: req.companionTexPath,
    },
  );

  if (req.companionTexUpload) {
    try {
      const texFiles = extractCompanionTexUpload(
        new Uint8Array(req.companionTexUpload.bytes),
        req.companionTexUpload.filename,
      );
      if (Object.keys(texFiles).length > 0) {
        snapshot.externalTexFiles = texFiles;
        notices.push(
          `Loaded ${Object.keys(texFiles).length} companion .tex file(s) from ${req.companionTexUpload.filename}.`,
        );
      }
    } catch (err) {
      notices.push(
        `Could not extract companion manuscript: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  post({
    type: 'progress',
    requestId: req.requestId,
    phase: 'analyze',
    completed: 1,
    total: 2,
    message: 'Running deterministic 6-category Lean 4 hygiene analysis…',
  });

  const report = analyzeSnapshot(snapshot);
  post({
    type: 'result',
    requestId: req.requestId,
    report,
    notices,
  });
}

self.addEventListener('message', (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  if (req.type === 'cancel') {
    const existing = activeControllers.get(req.requestId);
    if (existing) {
      existing.abort();
      activeControllers.delete(req.requestId);
    }
    return;
  }

  const controller = new AbortController();
  activeControllers.set(req.requestId, controller);

  const run =
    req.type === 'scan_github' ? handleGithubScan(req, controller) : handleLocalZipScan(req);

  run
    .catch((err: unknown) => {
      if (err instanceof ScanError) {
        if (err.code === 'ABORTED') return;
        if (err.code === 'BUDGET_EXCEEDED') {
          post({
            type: 'budget_exceeded',
            requestId: req.requestId,
            message: err.message,
            ownedLeanCount: err.ownedLeanCount ?? 0,
            ownedLeanBytes: err.ownedLeanBytes ?? 0,
            candidateSubdirs: err.candidateSubdirs ?? [],
          });
          return;
        }
        post({
          type: 'error',
          requestId: req.requestId,
          code: err.code,
          message: err.message,
          rateLimitResetEpoch: err.rateLimitResetEpoch,
        });
        return;
      }

      post({
        type: 'error',
        requestId: req.requestId,
        code: 'UNKNOWN_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    })
    .finally(() => {
      activeControllers.delete(req.requestId);
    });
});
