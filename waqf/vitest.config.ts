import { defineConfig } from 'vitest/config';
import { execFileSync } from 'node:child_process';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

export default defineConfig(async () => {
  execFileSync('node', ['scripts/local-config.mjs']); // إعداد محلي دون Workers AI (يُحاكى في الاختبارات)
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.local.jsonc' },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations, SETUP_TOKEN: 'test-setup-token' } },
      }),
    ],
    test: { include: ['test/**/*.test.ts'], setupFiles: ['./test/setup.ts'] },
  };
});
