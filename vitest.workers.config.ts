import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(rootDir, 'monitor-worker', 'migrations');

export default defineConfig(async () => {
  const migrations = await readD1Migrations(migrationsDir);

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
            ADMIN_TOKEN: 'test-admin-secret-token',
            SHORT_LINK_BASE_URL: 'https://monitor.test.local',
            OPERATOR_EMAIL: 'op1@example.org,op2@example.org',
            DIGEST_FROM: 'cLEANsheet Monitor <monitor@test.local>',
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
