import { applyD1Migrations, env } from "cloudflare:test";
import { beforeEach } from "vitest";

// كل اختبار يبدأ بقاعدة نظيفة تماماً: حذف كل الجداول ثم إعادة تطبيق الترحيلات.
beforeEach(async () => {
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all<{ name: string }>();
  if (tables.results.length) {
    await env.DB.batch([
      env.DB.prepare("PRAGMA defer_foreign_keys = on"),
      ...tables.results.map((t) => env.DB.prepare(`DROP TABLE IF EXISTS "${t.name}"`)),
    ]);
  }
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
