import { TOOL_META } from '../../src/core';
import {
  DEFAULT_BOT_MAX_DAILY_BUILDS,
  DEFAULT_BOT_MAX_OWNED_LOC,
  parseMonitorCategories,
  parsePositiveInt,
  type MonitorEnv,
} from './types';

export * from './types';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function handleMonitorRequest(
  request: Request,
  env: MonitorEnv = {},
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

  return jsonResponse({ error: 'Not found' }, 404);
}

export default {
  async fetch(request: Request, env: MonitorEnv): Promise<Response> {
    return handleMonitorRequest(request, env);
  },
};
