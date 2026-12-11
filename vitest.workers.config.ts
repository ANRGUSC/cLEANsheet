import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(rootDir, 'monitor-worker', 'migrations');
const monitorWranglerTomlPath = path.join(rootDir, 'monitor-worker', 'wrangler.toml');

export default defineConfig(async () => {
  const migrations = await readD1Migrations(migrationsDir);
  const monitorWranglerToml = fs.readFileSync(monitorWranglerTomlPath, 'utf8');

  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: {
          configPath: './monitor-worker/wrangler.toml',
        },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            TEST_MONITOR_WRANGLER_TOML: monitorWranglerToml,
            ADMIN_TOKEN: 'test-admin-secret-token',
            GITHUB_DISPATCH_TOKEN: 'test-gh-dispatch-token',
            SHORT_LINK_BASE_URL: 'https://monitor.test.local',
            OPERATOR_EMAIL: 'op1@example.org,op2@example.org',
            DIGEST_FROM: 'cLEANsheet Monitor <monitor@test.local>',
            OUTREACH_FROM: 'Scott Moeller <cleansheet@scotthmoeller.com>',
            OUTREACH_REPLY_TO: 'cleansheet@scotthmoeller.com',
            OUTREACH_BCC: 'op1@example.org,op2@example.org',
            INBOUND_FORWARD_TO: 'op1@example.org,op2@example.org',
            AUTO_OUTREACH_GOLD_ENABLED: 'true',
            AUTO_OUTREACH_MIN_ATTRIBUTION: '0.50',
            AUTO_OUTREACH_MAX_DAILY: '5',
            AUTO_OUTREACH_PACE_SECONDS: '0',
            UNSUBSCRIBE_SECRET: 'test-unsubscribe-secret',
            ARXIV_CATEGORIES: 'eess.SY,math.OC',
            BOT_MAX_OWNED_LOC: '30000',
            BOT_MAX_DAILY_BUILDS: '5',
            BOT_MAX_DAILY_FULLTEXT_FETCHES: '5',
            ROLE_TAGGER_ENABLED: 'true',
            ROLE_TAGGER_API_KEY: 'test-gemini-key',
          },
        },
      }),
    ],
    test: {
      include: ['test/workers/**/*.test.ts'],
      testTimeout: 30_000,
      hookTimeout: 30_000,
    },
  };
});
