import type { DynamicAttestationV2, ScorecardReportV1 } from '../../src/core';
import type { GitHubAppEnv } from '../../cloudflare-worker/src/github-app';
import type { WorkerKvStore } from '../../cloudflare-worker/src/verify';

export const DEFAULT_ARXIV_CATEGORIES = [
  'eess.SY',
  'eess.SP',
  'eess.IV',
  'eess.AS',
  'math.OC',
  'math.DS',
  'physics.flu-dyn',
  'cs.CE',
  'cs.IT',
  'cs.NI',
  'cs.DC',
  'cs.CR',
  'cs.RO',
  'cs.GT',
  'cs.PF',
] as const;

export const DEFAULT_BOT_MAX_OWNED_LOC = 50_000;
export const DEFAULT_BOT_MAX_DAILY_BUILDS = 15;
export const DEFAULT_BOT_MAX_DAILY_FULLTEXT_FETCHES = 15;
export const DEFAULT_CLEANSHEET_WEB_URL = 'https://anrgusc.github.io/cLEANsheet/';
export const DEFAULT_SHORT_LINK_BASE_URL =
  'https://cleansheet-monitor.northernlightssoftware.workers.dev';
export const DEFAULT_DIGEST_FROM = 'cLEANsheet Monitor <cleansheet@scotthmoeller.com>';
export const DEFAULT_OUTREACH_FROM = 'Scott Moeller <cleansheet@scotthmoeller.com>';
export const DEFAULT_OUTREACH_REPLY_TO = 'cleansheet@scotthmoeller.com';
export const DEFAULT_AUTO_OUTREACH_MIN_ATTRIBUTION = 0.5;
export const DEFAULT_AUTO_OUTREACH_MAX_DAILY = 5;
export const DEFAULT_AUTO_OUTREACH_PACE_SECONDS = 120;
export const DEFAULT_OPERATOR_EMAILS = [
  'scott.h.moeller@gmail.com',
  'bkrishna@usc.edu',
] as const;

export type Role4Way =
  | 'eng_algorithmic_proof'
  | 'operational_system_fv'
  | 'pure_math_or_tcs'
  | 'meta_formalization_system'
  | 'unclassified';

export type DynamicMonitorStatus =
  | 'verified_gold'
  | 'build_passed_static_silver'
  | 'build_failed'
  | 'axiom_failed'
  | 'queued'
  | 'skipped_pregate'
  | 'static_only_over_cap'
  | 'runner_failed';

export type DraftOutreachKind =
  | 'celebrate_verified_gold'
  | 'celebrate_build_passed_silver'
  | 'surgical_packaging_tip'
  | 'pilot_bronze_feedback'
  | 'review_manually'
  | 'skip';

export interface RepoImpactCheckRow {
  entry_id: string;
  repo_owner: string;
  repo_name: string;
  subdir: string;
  baseline_commit_sha: string;
  baseline_static_tier: string;
  baseline_dynamic_status: DynamicMonitorStatus;
  baseline_blocker_count: number;
  baseline_warning_count: number;
  latest_commit_sha: string;
  latest_static_tier: string;
  latest_dynamic_status: DynamicMonitorStatus;
  latest_blocker_count: number;
  latest_warning_count: number;
  commits_changed: number;
  improved: number;
  improvement_summary: string | null;
  last_checked_at: string;
  first_improved_at: string | null;
  last_notified_commit_sha?: string | null;
  last_notified_at?: string | null;
  last_notified_summary?: string | null;
}

export interface MonitorD1PreparedStatement {
  bind(...values: unknown[]): MonitorD1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; meta?: Record<string, unknown> }>;
}

export interface MonitorD1Database {
  prepare(query: string): MonitorD1PreparedStatement;
}

export interface MonitorR2ObjectBody {
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface MonitorR2Bucket {
  get(key: string): Promise<MonitorR2ObjectBody | null>;
  put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
}

export type AutoOutreachStatus =
  | 'unconfirmed'
  | 'record_error'
  | 'sent'
  | 'skipped_disabled'
  | 'skipped_ineligible'
  | 'skipped_low_attribution'
  | 'skipped_no_email'
  | 'skipped_suppressed'
  | 'skipped_already_contacted'
  | 'skipped_daily_cap'
  | 'failed';

export type AuthorEmailSource =
  | 'arxiv_latex'
  | 'arxiv_html'
  | 'arxiv_pdf'
  | 'github_profile'
  | 'github_commit';

export interface MonitorEmailPayload {
  from: string;
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  headers?: Record<string, string>;
}

export interface InboundEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  forward(rcptTo: string, headers?: Headers): Promise<void>;
  setReject(reason: string): void;
}

export interface MonitorEmailBinding {
  send(message: MonitorEmailPayload): Promise<unknown>;
}

export interface MonitorWorkflowBinding {
  create(options?: { id?: string; params?: Record<string, unknown> }): Promise<{ id: string }>;
}

export interface MonitorEnv extends GitHubAppEnv {
  ARXIV_CATEGORIES?: string;
  VERIFY_DISPATCH_REPO?: string;
  VERIFY_WORKFLOW_REF?: string;
  CLEANSHEET_WEB_URL?: string;
  SHORT_LINK_BASE_URL?: string;
  BOT_MAX_OWNED_LOC?: string;
  BOT_MAX_DAILY_BUILDS?: string;
  BOT_MAX_DAILY_FULLTEXT_FETCHES?: string;
  DIGEST_FROM?: string;
  OUTREACH_FROM?: string;
  OUTREACH_REPLY_TO?: string;
  OUTREACH_BCC?: string;
  INBOUND_FORWARD_TO?: string;
  AUTO_OUTREACH_GOLD_ENABLED?: string;
  AUTO_OUTREACH_MIN_ATTRIBUTION?: string;
  AUTO_OUTREACH_MAX_DAILY?: string;
  AUTO_OUTREACH_PACE_SECONDS?: string;
  UNSUBSCRIBE_SECRET?: string;
  OPERATOR_EMAIL?: string;
  ADMIN_TOKEN?: string;
  ROLE_TAGGER_ENABLED?: string;
  ROLE_TAGGER_API_KEY?: string;
  ROLE_TAGGER_MODEL?: string;
  ROLE_TAGGER_ENDPOINT?: string;
  VERIFY_CACHE?: WorkerKvStore;
  MONITOR_DB?: MonitorD1Database;
  SNAPSHOT_BUCKET?: MonitorR2Bucket;
  EMAIL?: MonitorEmailBinding;
  MONITOR_WORKFLOW?: MonitorWorkflowBinding;
}

export interface FeedEntryRow {
  id: string;
  arxiv_id: string;
  arxiv_version: number;
  is_retroactive_addition: number;
  submitted_at: string;
  updated_at: string;
  discovered_at: string;
  primary_category: string;
  categories_json: string;
  title: string;
  authors_json: string;
  repo_owner: string;
  repo_name: string;
  commit_sha: string;
  subdir: string;
  lean_toolchain: string | null;
  owned_loc: number;
  owned_lean_files: number;
  paradigm: string | null;
  static_tier: string;
  static_summary_json: string;
  dynamic_status: DynamicMonitorStatus;
  dynamic_verifier_version: string | null;
  checked_theorems: number | null;
  axiom_clean: number | null;
  attestation_url: string | null;
  permalink_url: string;
  snapshot_r2_key: string;
  role_4way: Role4Way;
  role_confidence: number | null;
  role_model: string | null;
  visibility: 'public' | 'hidden';
}

export interface OperatorTriageRow {
  entry_id: string;
  first_digest_run_id: string | null;
  digest_emailed_at: string | null;
  attribution_score: number;
  attribution_signals: string;
  draft_outreach_kind: DraftOutreachKind | null;
  draft_email_subject: string | null;
  draft_email_body: string | null;
  operator_status: 'pending' | 'approved' | 'sent' | 'dismissed';
  debug_notes: string | null;
  auto_outreach_status?: AutoOutreachStatus | null;
  auto_outreach_sent_at?: string | null;
  auto_outreach_recipients?: string | null;
  auto_outreach_email_source?: AuthorEmailSource | null;
  auto_outreach_error?: string | null;
}

export interface MonitorRunRow {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'completed' | 'partial' | 'failed';
  oai_from_date: string;
  oai_until_date: string;
  records_scanned: number;
  candidates_screened: number;
  fulltext_fetches: number;
  repos_audited: number;
  builds_dispatched: number;
  builds_reconciled: number;
  digest_sent_at: string | null;
  error_summary: string | null;
}

export interface SnapshotV1 {
  schemaVersion: 'cleansheet-snapshot.v1';
  capturedAt: string;
  arxiv: {
    id: string;
    version: number;
    title: string;
    authors: string[];
    primaryCategory: string;
    categories: string[];
    submittedAt: string;
    updatedAt: string;
    isRetroactiveAddition: boolean;
  };
  target: {
    owner: string;
    repo: string;
    commitSha: string;
    subdir: string;
  };
  role4way: {
    label: Role4Way;
    confidence: number | null;
    model: string | null;
    rationale?: string;
  };
  staticReport: ScorecardReportV1;
  dynamicAttestation: DynamicAttestationV2 | null;
}

export function parseMonitorCategories(raw?: string): string[] {
  if (!raw || !raw.trim()) return [...DEFAULT_ARXIV_CATEGORIES];
  const parsed = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [...DEFAULT_ARXIV_CATEGORIES];
}

export function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function parseOperatorEmails(raw?: string): string[] {
  if (!raw || !raw.trim()) return [...DEFAULT_OPERATOR_EMAILS];
  const list = raw
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const unique = Array.from(new Set(list));
  return unique.length > 0 ? unique : [...DEFAULT_OPERATOR_EMAILS];
}
