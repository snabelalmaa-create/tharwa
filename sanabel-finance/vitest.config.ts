import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// الاختبارات تعمل على قاعدة D1 محلية معزولة لكل اختبار (Miniflare)،
// ولا تتصل إطلاقاً بقاعدة الإنتاج ولا بأي برنامج خارجي.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            APP_ENV: "test",
            TEST_MIGRATIONS: migrations,
            SETUP_CODE: "test-setup-code-0123456789",
            PIN_PEPPER: "test-pepper-not-for-production",
            TOTP_KEY: "dGVzdC10b3RwLWtleS0zMi1ieXRlcy1mb3ItYWVzLWc=",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
