import type { ScorecardReportV1 } from '../core/types';
import type { CandidateSubdir } from '../github/budget';
import type { DynamicJobPhase } from '../github/dynamic-bridge';

export interface UploadedFilePayload {
  filename: string;
  bytes: ArrayBuffer;
}

export interface ScanGithubRequest {
  type: 'scan_github';
  requestId: number;
  repoInput: string;
  ref?: string;
  subdir?: string;
  companionTexPath?: string;
  arxivId?: string;
  pat?: string;
  workerUrl?: string;
  allowOverSoftBudget?: boolean;
  companionTexUpload?: UploadedFilePayload;
}

export interface ScanLocalZipRequest {
  type: 'scan_local_zip';
  requestId: number;
  archive: UploadedFilePayload;
  subdir?: string;
  companionTexPath?: string;
  companionTexUpload?: UploadedFilePayload;
}

export interface CancelScanRequest {
  type: 'cancel';
  requestId: number;
}

export type WorkerRequest = ScanGithubRequest | ScanLocalZipRequest | CancelScanRequest;

export interface WorkerProgressEvent {
  type: 'progress';
  requestId: number;
  phase: string;
  completed: number;
  total: number;
  message: string;
}

export interface PendingDynamicJobInfo {
  source: 'worker-pool' | 'reviewer-fork';
  queuedAt?: string;
  actionsUrl?: string;
  forkRepo?: string;
  phase?: DynamicJobPhase;
  phaseMessage?: string;
  phaseUpdatedAt?: string;
  buildPassed?: boolean;
  failedError?: string;
}

export interface WorkerResultEvent {
  type: 'result';
  requestId: number;
  report: ScorecardReportV1;
  notices: string[];
  pendingDynamicJob?: PendingDynamicJobInfo;
}

export interface WorkerBudgetExceededEvent {
  type: 'budget_exceeded';
  requestId: number;
  message: string;
  ownedLeanCount: number;
  ownedLeanBytes: number;
  candidateSubdirs: CandidateSubdir[];
}

export interface WorkerErrorEvent {
  type: 'error';
  requestId: number;
  code: string;
  message: string;
  rateLimitResetEpoch?: number;
}

export type WorkerResponse =
  | WorkerProgressEvent
  | WorkerResultEvent
  | WorkerBudgetExceededEvent
  | WorkerErrorEvent;
