import { TOOL_META } from '../../src/core';
import {
  loadImpactChecksFromDb,
  runImpactCheckJob,
} from './audit/impact';
import {
  reauditHistoricalEntries,
  type ReauditParams,
} from './audit/reaudit';
import {
  seedHistoricalEntries,
  type SeedTargetInput,
} from './audit/seed';
import { buildCleanSheetPermalink } from './audit/static';
import {
  renderOperatorDigestEmail,
  escapeHtml,
  type DigestEntryItem,
  type DigestImpactImprovement,
} from './email/digest';
import {
  isAutoOutreachGoldEnabled,
  recordOutreachSuppressions,
  resolveUnsubscribeSecret,
  runGoldBacklogOutreach,
  verifySignedUnsubscribeToken,
  type GoldBacklogOutreachParams,
} from './email/outreach';
import { buildShortScorecardUrl, SHORT_ID_LENGTH } from './email/drafts';
import {
  runDailyMonitorPipeline,
  type MonitorRunParams,
  type PipelineDeps,
} from './workflow';
import {
  DEFAULT_BOT_MAX_DAILY_BUILDS,
  DEFAULT_BOT_MAX_OWNED_LOC,
  DEFAULT_CLEANSHEET_WEB_URL,
  parseMonitorCategories,
  parseOperatorEmails,
  parsePositiveInt,
  type DynamicMonitorStatus,
  type FeedEntryRow,
  type InboundEmailMessage,
  type MonitorEnv,
  type MonitorRunRow,
  type OperatorTriageRow,
  type Role4Way,
  type SnapshotV1,
} from './types';

export * from './types';
export {
  compareDigestCandidatePriority,
  runDailyMonitorPipeline,
  type MonitorRunParams,
  type PipelineRunSummary,
} from './workflow';
export { seedHistoricalEntries, seedHistoricalEntry, type SeedTargetInput, type SeedEntryOutcome } from './audit/seed';
export {
  reauditHistoricalEntries,
  type ReauditParams,
  type ReauditItemOutcome,
  type ReauditSummary,
} from './audit/reaudit';
export {
  computeImpactDelta,
  isMaterialImpactUpgrade,
  loadImpactChecksFromDb,
  markImpactImprovementsNotified,
  runImpactCheckJob,
  shouldNotifyImpactImprovement,
  type ImpactCheckSummary,
} from './audit/impact';

const PUBLIC_FEED_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

const VALID_DYNAMIC_STATUSES = new Set<DynamicMonitorStatus>([
  'verified_gold',
  'build_passed_static_silver',
  'build_failed',
  'axiom_failed',
  'queued',
  'skipped_pregate',
  'static_only_over_cap',
  'runner_failed',
]);

const VALID_ROLES = new Set<Role4Way>([
  'eng_algorithmic_proof',
  'operational_system_fv',
  'pure_math_or_tcs',
  'meta_formalization_system',
  'unclassified',
]);

function parseJsonStringArraySafe(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function publicJsonResponse(body: unknown, status = 200, maxAgeSec = 600): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control':
        status === 200 ? `public, max-age=${maxAgeSec}, s-maxage=${maxAgeSec}` : 'no-store',
      ...PUBLIC_FEED_CORS_HEADERS,
    },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function verifyAdminBearer(request: Request, env: MonitorEnv): Response | null {
  const configured = env.ADMIN_TOKEN?.trim();
  if (!configured) {
    return jsonResponse({ error: 'ADMIN_TOKEN secret is not configured.' }, 503);
  }
  const auth = request.headers.get('Authorization') ?? '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const supplied = match?.[1]?.trim() ?? '';
  if (!supplied || !timingSafeEqual(supplied, configured)) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }
  return null;
}

export async function handleMonitorRequest(
  request: Request,
  env: MonitorEnv = {},
  deps: PipelineDeps = {},
): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
    return jsonResponse({
      service: 'cleansheet-monitor',
      toolVersion: TOOL_META.version,
      verifierVersion: TOOL_META.verifierVersion,
      categories: parseMonitorCategories(env.ARXIV_CATEGORIES),
      botMaxOwnedLoc: parsePositiveInt(env.BOT_MAX_OWNED_LOC, DEFAULT_BOT_MAX_OWNED_LOC),
      botMaxDailyBuilds: parsePositiveInt(env.BOT_MAX_DAILY_BUILDS, DEFAULT_BOT_MAX_DAILY_BUILDS),
      autoOutreachGoldEnabled: isAutoOutreachGoldEnabled(env),
      bindings: {
        verifyCache: Boolean(env.VERIFY_CACHE),
        monitorDb: Boolean(env.MONITOR_DB),
        snapshotBucket: Boolean(env.SNAPSHOT_BUCKET),
        email: Boolean(env.EMAIL),
        workflow: Boolean(env.MONITOR_WORKFLOW),
      },
    });
  }

  if (url.pathname === '/feed.json') {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: PUBLIC_FEED_CORS_HEADERS });
    }
    if (request.method !== 'GET') {
      return publicJsonResponse({ error: 'Method not allowed' }, 405, 0);
    }
    if (!env.MONITOR_DB) {
      return publicJsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503, 0);
    }

    const statusParam = url.searchParams.get('status')?.trim();
    const roleParam = url.searchParams.get('role')?.trim();
    const categoryParam = url.searchParams.get('category')?.trim();
    const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50;

    const whereClauses: string[] = ["visibility = 'public'"];
    const bindings: unknown[] = [];

    if (statusParam && statusParam !== 'all') {
      if (!VALID_DYNAMIC_STATUSES.has(statusParam as DynamicMonitorStatus)) {
        return publicJsonResponse({ error: `Unsupported status filter: ${statusParam}` }, 400, 0);
      }
      whereClauses.push('dynamic_status = ?');
      bindings.push(statusParam);
    }
    if (roleParam && roleParam !== 'all') {
      if (!VALID_ROLES.has(roleParam as Role4Way)) {
        return publicJsonResponse({ error: `Unsupported role filter: ${roleParam}` }, 400, 0);
      }
      whereClauses.push('role_4way = ?');
      bindings.push(roleParam);
    }
    if (categoryParam && categoryParam !== 'all') {
      whereClauses.push('primary_category = ?');
      bindings.push(categoryParam);
    }

    bindings.push(limit);

    // Strictly queries public-safe `feed_entries` ONLY — never joins `operator_triage` or `outreach_suppressions`.
    const sql = `SELECT id, arxiv_id, arxiv_version, is_retroactive_addition,
                        submitted_at, updated_at, discovered_at,
                        primary_category, categories_json, title, authors_json,
                        repo_owner, repo_name, commit_sha, subdir,
                        lean_toolchain, owned_loc, owned_lean_files, paradigm,
                        static_tier, dynamic_status, dynamic_verifier_version,
                        checked_theorems, axiom_clean, attestation_url,
                        permalink_url, role_4way
                 FROM feed_entries
                 WHERE ${whereClauses.join(' AND ')}
                 ORDER BY discovered_at DESC
                 LIMIT ?`;

    const { results } = await env.MONITOR_DB.prepare(sql)
      .bind(...bindings)
      .all<
        Pick<
          FeedEntryRow,
          | 'id'
          | 'arxiv_id'
          | 'arxiv_version'
          | 'is_retroactive_addition'
          | 'submitted_at'
          | 'updated_at'
          | 'discovered_at'
          | 'primary_category'
          | 'categories_json'
          | 'title'
          | 'authors_json'
          | 'repo_owner'
          | 'repo_name'
          | 'commit_sha'
          | 'subdir'
          | 'lean_toolchain'
          | 'owned_loc'
          | 'owned_lean_files'
          | 'paradigm'
          | 'static_tier'
          | 'dynamic_status'
          | 'dynamic_verifier_version'
          | 'checked_theorems'
          | 'axiom_clean'
          | 'attestation_url'
          | 'permalink_url'
          | 'role_4way'
        >
      >();

    const publicEntries = results.map((row) => ({
      id: row.id,
      shortId: row.id.slice(0, SHORT_ID_LENGTH),
      arxivId: row.arxiv_id,
      arxivVersion: row.arxiv_version,
      arxivUrl: `https://arxiv.org/abs/${encodeURIComponent(row.arxiv_id)}`,
      isRetroactiveAddition: row.is_retroactive_addition === 1,
      submittedAt: row.submitted_at,
      updatedAt: row.updated_at,
      discoveredAt: row.discovered_at,
      primaryCategory: row.primary_category,
      categories: parseJsonStringArraySafe(row.categories_json),
      title: row.title,
      authors: parseJsonStringArraySafe(row.authors_json),
      repoOwner: row.repo_owner,
      repoName: row.repo_name,
      commitSha: row.commit_sha,
      subdir: row.subdir,
      repoUrl: `https://github.com/${encodeURIComponent(row.repo_owner)}/${encodeURIComponent(row.repo_name)}/tree/${encodeURIComponent(row.commit_sha)}${row.subdir ? `/${row.subdir.split('/').map(encodeURIComponent).join('/')}` : ''}`,
      leanToolchain: row.lean_toolchain,
      ownedLoc: row.owned_loc,
      ownedLeanFiles: row.owned_lean_files,
      paradigm: row.paradigm,
      staticTier: row.static_tier,
      dynamicStatus: row.dynamic_status,
      dynamicVerifierVersion: row.dynamic_verifier_version,
      checkedTheorems: row.checked_theorems,
      axiomClean: row.axiom_clean === null ? null : row.axiom_clean === 1,
      attestationUrl: row.attestation_url,
      permalinkUrl: row.permalink_url,
      shortPermalinkUrl: buildShortScorecardUrl(row, env.SHORT_LINK_BASE_URL),
      role4way: row.role_4way,
    }));

    return publicJsonResponse(
      {
        schemaVersion: 'cleansheet-feed.v1',
        generatedAt: new Date().toISOString(),
        count: publicEntries.length,
        entries: publicEntries,
      },
      200,
      600,
    );
  }

  if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname.startsWith('/s/')) {
    const shortId = url.pathname.slice('/s/'.length).trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(shortId)) {
      return jsonResponse({ error: 'Invalid short scorecard ID.' }, 400);
    }
    if (!env.MONITOR_DB) {
      return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
    }
    const { results } = await env.MONITOR_DB.prepare(
      `SELECT id, permalink_url
       FROM feed_entries
       WHERE visibility = 'public' AND substr(id, 1, ?) = ?
       ORDER BY discovered_at DESC
       LIMIT 2`,
    )
      .bind(shortId.length, shortId.toLowerCase())
      .all<Pick<FeedEntryRow, 'id' | 'permalink_url'>>();

    const matched =
      results.find((r) => r.id.toLowerCase() === shortId.toLowerCase()) ??
      (results.length === 1 ? results[0] : undefined);

    if (!matched) {
      if (results.length > 1) {
        return jsonResponse({ error: 'Ambiguous short scorecard ID.' }, 409);
      }
      return jsonResponse({ error: 'Scorecard short link not found.' }, 404);
    }

    let safeLocation: string | null = null;
    try {
      const parsed = new URL(matched.permalink_url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        safeLocation = parsed.toString();
      }
    } catch {
      safeLocation = null;
    }
    if (!safeLocation) {
      return jsonResponse({ error: 'Invalid target scorecard URL.' }, 500);
    }

    return new Response(null, {
      status: 302,
      headers: {
        Location: safeLocation,
        'Cache-Control': 'public, max-age=3600',
      },
    });
  }

  if (url.pathname === '/unsubscribe') {
    const secret = resolveUnsubscribeSecret(env);
    if (!secret) {
      return jsonResponse({ error: 'Unsubscribe signing secret is not configured.' }, 503);
    }

    if (request.method === 'GET') {
      const token = url.searchParams.get('token')?.trim() ?? '';
      const verified = token ? await verifySignedUnsubscribeToken(token, secret) : null;
      if (!verified) {
        return new Response(
          `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:40px auto;padding:20px;color:#0f172a;">
            <h1 style="font-size:20px;color:#990000;">Invalid or malformed opt-out link</h1>
            <p>We could not verify this opt-out link. If you would like to opt out of automated cLEANsheet emails, reply directly to the email with "unsubscribe" and we will add you immediately.</p>
          </body></html>`,
          { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
        );
      }

      const targetSummary = verified.r
        ? `repository <code>${escapeHtml(verified.r)}</code>`
        : 'your email address';
      return new Response(
        `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:40px auto;padding:20px;color:#0f172a;">
          <h1 style="font-size:20px;color:#990000;">Opt out of automated cLEANsheet emails</h1>
          <p>Click below to permanently opt out ${targetSummary} and the associated recipient address from future automated cLEANsheet verification notices.</p>
          <form method="POST" action="/unsubscribe">
            <input type="hidden" name="token" value="${escapeHtml(token)}" />
            <button type="submit" style="background:#990000;color:#ffffff;border:none;padding:10px 18px;border-radius:6px;font-size:14px;font-weight:600;cursor:pointer;">Confirm Opt-Out</button>
          </form>
        </body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
      );
    }

    if (request.method === 'POST') {
      if (!env.MONITOR_DB) {
        return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
      }
      let token = url.searchParams.get('token')?.trim() ?? '';
      const contentType = request.headers.get('Content-Type') ?? '';
      let isOneClickPost = false;
      try {
        const rawBody = await request.text();
        if (rawBody.includes('List-Unsubscribe=One-Click')) {
          isOneClickPost = true;
        }
        if (!token) {
          if (contentType.includes('application/json')) {
            const parsed = JSON.parse(rawBody) as { token?: string };
            token = parsed.token?.trim() ?? '';
          } else {
            const params = new URLSearchParams(rawBody);
            token = params.get('token')?.trim() ?? '';
          }
        }
      } catch {
        // Fall through to token verification
      }

      const verified = token ? await verifySignedUnsubscribeToken(token, secret) : null;
      if (!verified) {
        return jsonResponse({ error: 'Invalid or malformed unsubscribe token.' }, 400);
      }

      const nowIso = (deps.now ? deps.now() : new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
      await recordOutreachSuppressions(
        env.MONITOR_DB,
        verified,
        nowIso,
        isOneClickPost ? 'rfc8058_one_click_unsubscribe' : 'web_confirm_unsubscribe',
      );

      if (isOneClickPost) {
        return new Response('Unsubscribed.\n', {
          status: 200,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }

      return new Response(
        `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:40px auto;padding:20px;color:#0f172a;">
          <h1 style="font-size:20px;color:#065f46;">You are opted out</h1>
          <p>Your address${verified.r ? ` and <code>${escapeHtml(verified.r)}</code>` : ''} have been added to the permanent cLEANsheet opt-out list. You will not receive further automated cLEANsheet verification emails.</p>
        </body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
      );
    }

    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  if (url.pathname.startsWith('/admin/')) {
    const authErr = verifyAdminBearer(request, env);
    if (authErr) return authErr;

    if (request.method === 'POST' && url.pathname === '/admin/run') {
      let body: MonitorRunParams & { synchronous?: boolean } = {};
      try {
        const text = await request.text();
        if (text.trim()) {
          body = JSON.parse(text) as MonitorRunParams & { synchronous?: boolean };
        }
      } catch {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
      }

      if (env.MONITOR_WORKFLOW && !body.synchronous) {
        const instance = await env.MONITOR_WORKFLOW.create({
          params: body as Record<string, unknown>,
        });
        return jsonResponse({ status: 'workflow_started', instanceId: instance.id }, 202);
      }

      const summary = await runDailyMonitorPipeline(env, body, deps);
      return jsonResponse({
        status: 'completed',
        run: summary.run,
        auditedCount: summary.auditedEntries.length,
        reconciledIds: summary.reconciledIds,
        failedIds: summary.failedIds,
        stillPendingIds: summary.stillPendingIds,
        autoOutreachSentCount: summary.autoOutreachSentCount,
        autoOutreachOutcomes: summary.autoOutreachOutcomes,
        digestSent: summary.digest.sent,
        digestReason: summary.digest.reason ?? null,
        digestSubject: summary.digest.rendered.subject,
      });
    }

    if (request.method === 'GET' && url.pathname === '/admin/runs') {
      if (!env.MONITOR_DB) {
        return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
      }
      const { results } = await env.MONITOR_DB.prepare(
        'SELECT * FROM monitor_runs ORDER BY started_at DESC LIMIT 25',
      ).all<MonitorRunRow>();
      return jsonResponse({ runs: results });
    }

    if (request.method === 'POST' && url.pathname === '/admin/seed') {
      if (!env.MONITOR_DB) {
        return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
      }
      let body: {
        entries?: SeedTargetInput[];
        forceUpdate?: boolean;
        refreshTriageForOutreach?: boolean;
      } = {};
      try {
        const text = await request.text();
        if (text.trim()) {
          body = JSON.parse(text) as {
            entries?: SeedTargetInput[];
            forceUpdate?: boolean;
            refreshTriageForOutreach?: boolean;
          };
        }
      } catch {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
      }
      if (!Array.isArray(body.entries) || body.entries.length === 0) {
        return jsonResponse({ error: 'Expected non-empty `entries` array.' }, 400);
      }
      const results = await seedHistoricalEntries(body.entries, env, {
        fetchImpl: deps.fetchImpl,
        now: deps.now ? deps.now() : undefined,
        forceUpdate: Boolean(body.forceUpdate),
        refreshTriageForOutreach: Boolean(body.refreshTriageForOutreach),
      });
      return jsonResponse({
        status: 'completed',
        seededCount: results.filter((r) => r.status === 'seeded').length,
        updatedCount: results.filter((r) => r.status === 'updated').length,
        skippedCount: results.filter((r) => r.status === 'skipped_existing').length,
        errorCount: results.filter((r) => r.status === 'error').length,
        results,
      });
    }

    if (request.method === 'POST' && url.pathname === '/admin/reaudit') {
      if (!env.MONITOR_DB) {
        return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
      }
      let body: ReauditParams = {};
      try {
        const text = await request.text();
        if (text.trim()) {
          body = JSON.parse(text) as ReauditParams;
        }
      } catch {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
      }
      const summary = await reauditHistoricalEntries(env, body, {
        fetchImpl: deps.fetchImpl,
        now: deps.now ? deps.now() : undefined,
      });
      return jsonResponse(summary);
    }

    if (request.method === 'POST' && url.pathname === '/admin/send-gold-outreach') {
      if (!env.MONITOR_DB) {
        return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
      }
      let body: GoldBacklogOutreachParams = {};
      try {
        const text = await request.text();
        if (text.trim()) {
          body = JSON.parse(text) as GoldBacklogOutreachParams;
        }
      } catch {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
      }

      const summary = await runGoldBacklogOutreach(env, body, {
        fetchImpl: deps.fetchImpl,
        now: deps.now,
      });
      return jsonResponse(summary);
    }

    if (request.method === 'POST' && url.pathname === '/admin/check-impact') {
      if (!env.MONITOR_DB) {
        return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
      }
      let body: { limit?: number } = {};
      try {
        const text = await request.text();
        if (text.trim()) {
          body = JSON.parse(text) as { limit?: number };
        }
      } catch {
        return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
      }
      const summary = await runImpactCheckJob(env, {
        limit: body.limit,
        fetchImpl: deps.fetchImpl,
        now: deps.now ? deps.now() : undefined,
      });
      return jsonResponse({
        status: 'completed',
        checked: summary.checked,
        commitsChanged: summary.commitsChanged,
        improvedCount: summary.improvedCount,
        results: summary.results,
      });
    }

    if (request.method === 'GET' && url.pathname === '/admin/impact') {
      if (!env.MONITOR_DB) {
        return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
      }
      const onlyImproved = url.searchParams.get('onlyImproved') === 'true';
      const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '50', 10);
      const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50;
      const rows = await loadImpactChecksFromDb(env.MONITOR_DB, { onlyImproved, limit });
      return jsonResponse({
        totalChecked: rows.length,
        commitsChanged: rows.filter((r) => r.commits_changed === 1).length,
        improvedCount: rows.filter((r) => r.improved === 1).length,
        checks: rows,
      });
    }

    if (request.method === 'GET' && url.pathname === '/admin/preview-digest') {
      if (!env.MONITOR_DB) {
        return jsonResponse({ error: 'MONITOR_DB binding not configured.' }, 503);
      }
      const requestedRunId = url.searchParams.get('runId')?.trim();
      const run = requestedRunId
        ? await env.MONITOR_DB.prepare('SELECT * FROM monitor_runs WHERE run_id = ?')
            .bind(requestedRunId)
            .first<MonitorRunRow>()
        : await env.MONITOR_DB.prepare('SELECT * FROM monitor_runs ORDER BY started_at DESC LIMIT 1').first<MonitorRunRow>();

      if (!run) {
        return jsonResponse({ error: 'No monitor runs found.' }, 404);
      }

      const { results: entryRows } = await env.MONITOR_DB.prepare(
        'SELECT * FROM feed_entries ORDER BY discovered_at DESC LIMIT 25',
      ).all<FeedEntryRow>();

      const items: DigestEntryItem[] = [];
      for (const entry of entryRows) {
        const triage = await env.MONITOR_DB.prepare('SELECT * FROM operator_triage WHERE entry_id = ?')
          .bind(entry.id)
          .first<OperatorTriageRow>();
        let snapshot: SnapshotV1 | null = null;
        if (env.SNAPSHOT_BUCKET) {
          const obj = await env.SNAPSHOT_BUCKET.get(entry.snapshot_r2_key);
          if (obj) {
            try {
              snapshot = await obj.json<SnapshotV1>();
            } catch {
              snapshot = null;
            }
          }
        }
        items.push({ entry, triage, snapshot });
      }

      const impactChecks = await loadImpactChecksFromDb(env.MONITOR_DB, {
        onlyImproved: true,
        limit: 20,
      });
      const entryById = new Map(entryRows.map((e) => [e.id, e]));
      const webBaseUrl = env.CLEANSHEET_WEB_URL?.trim() || DEFAULT_CLEANSHEET_WEB_URL;
      const impactImprovements: DigestImpactImprovement[] = impactChecks.map((check) => {
        const matched = entryById.get(check.entry_id);
        return {
          check,
          arxivId: matched?.arxiv_id ?? null,
          title: matched?.title ?? null,
          permalinkUrl: buildCleanSheetPermalink(
            webBaseUrl,
            check.repo_owner,
            check.repo_name,
            check.latest_commit_sha,
            check.subdir,
            matched?.arxiv_id ?? '',
          ),
        };
      });

      const rendered = renderOperatorDigestEmail({
        run,
        entries: items,
        impactImprovements,
        shortLinkBaseUrl: env.SHORT_LINK_BASE_URL,
      });
      return new Response(rendered.html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
  }

  return jsonResponse({ error: 'Not found' }, 404);
}

export async function handleMonitorScheduled(
  env: MonitorEnv,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
  deps: PipelineDeps = {},
): Promise<void> {
  if (env.MONITOR_WORKFLOW) {
    await env.MONITOR_WORKFLOW.create({ params: {} });
    return;
  }
  const job = runDailyMonitorPipeline(env, {}, deps);
  if (ctx) {
    ctx.waitUntil(job);
  } else {
    await job;
  }
}

export async function handleInboundEmail(
  message: InboundEmailMessage,
  env: MonitorEnv,
): Promise<{ forwarded: string[]; failed: Array<{ address: string; error: string }> }> {
  const destinations = parseOperatorEmails(env.INBOUND_FORWARD_TO ?? env.OPERATOR_EMAIL);
  const forwarded: string[] = [];
  const failed: Array<{ address: string; error: string }> = [];

  for (const dest of destinations) {
    try {
      await message.forward(dest);
      forwarded.push(dest);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failed.push({ address: dest, error: msg });
      console.error(`Inbound email forward to ${dest} failed: ${msg}`);
    }
  }

  if (forwarded.length === 0 && destinations.length > 0) {
    message.setReject('Temporary forwarding error: no verified operator destination accepted delivery.');
  }

  return { forwarded, failed };
}

export default {
  async fetch(request: Request, env: MonitorEnv): Promise<Response> {
    return handleMonitorRequest(request, env);
  },
  async scheduled(
    _controller: unknown,
    env: MonitorEnv,
    ctx: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    await handleMonitorScheduled(env, ctx);
  },
  async email(message: InboundEmailMessage, env: MonitorEnv): Promise<void> {
    await handleInboundEmail(message, env);
  },
};
