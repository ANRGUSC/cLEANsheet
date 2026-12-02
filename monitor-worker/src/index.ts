import { TOOL_META } from '../../src/core';
import {
  renderOperatorDigestEmail,
  type DigestEntryItem,
} from './email/digest';
import {
  runDailyMonitorPipeline,
  type MonitorRunParams,
  type PipelineDeps,
} from './workflow';
import {
  DEFAULT_BOT_MAX_DAILY_BUILDS,
  DEFAULT_BOT_MAX_OWNED_LOC,
  parseMonitorCategories,
  parsePositiveInt,
  type FeedEntryRow,
  type MonitorEnv,
  type MonitorRunRow,
  type OperatorTriageRow,
  type SnapshotV1,
} from './types';

export * from './types';
export { runDailyMonitorPipeline, type MonitorRunParams, type PipelineRunSummary } from './workflow';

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
      bindings: {
        verifyCache: Boolean(env.VERIFY_CACHE),
        monitorDb: Boolean(env.MONITOR_DB),
        snapshotBucket: Boolean(env.SNAPSHOT_BUCKET),
        email: Boolean(env.EMAIL),
        workflow: Boolean(env.MONITOR_WORKFLOW),
      },
    });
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

      const rendered = renderOperatorDigestEmail({ run, entries: items });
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
};
