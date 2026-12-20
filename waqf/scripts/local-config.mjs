// يولّد wrangler.local.jsonc من wrangler.jsonc بعد حذف ربط Workers AI،
// لأن Workers AI لا يعمل إلا عبر حساب Cloudflare (لا محاكاة محلية).
// يُستخدم للتطوير المحلي والاختبارات؛ النشر يستخدم wrangler.jsonc كما هو.
import { readFileSync, writeFileSync } from 'node:fs';
const src = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
const out = src.split('\n').filter((l) => !/^\s*"ai"\s*:/.test(l)).join('\n');
if (out === src) console.warn('local-config: no "ai" binding found');
writeFileSync(new URL('../wrangler.local.jsonc', import.meta.url), '// ملف مولَّد تلقائياً من wrangler.jsonc – لا تعدّله\n' + out);
